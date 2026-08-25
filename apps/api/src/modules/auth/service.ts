import { randomUUID } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { AppConfig } from '../../config.js'
import { Database } from '../../database/client.js'
import { AppError } from '../../shared/errors.js'
import { createTotpSecret, decryptSecret, encryptSecret, hashPassword, randomToken, sha256, verifyPassword, verifyTotp } from '../../shared/crypto.js'
import { recordAudit } from '../audit/service.js'
import type { AuthContext } from './types.js'

const NIL_ACTOR = '00000000-0000-0000-0000-000000000000'
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const DUMMY_PASSWORD_HASH = `scrypt$AAAAAAAAAAAAAAAAAAAAAA$${'A'.repeat(86)}`

type LoginInput = {
  organizationSlug: string
  email: string
  password: string
  mfaCode?: string
}

type UserRecord = {
  id: string
  email: string
  display_name: string
  password_hash: string
  status: string
  locale: string
  mfa_enabled: boolean
  mfa_secret_ciphertext: string | null
  failed_login_count: number
  locked_until: Date | null
}

function requestFingerprint(request: FastifyRequest): { ipHash: string; userAgentHash: string } {
  const userAgent = request.headers['user-agent'] ?? 'unknown'
  return {
    ipHash: sha256(request.ip),
    userAgentHash: sha256(userAgent),
  }
}

export class AuthService {
  constructor(
    private readonly database: Database,
    private readonly config: AppConfig,
  ) {}

  async login(input: LoginInput, request: FastifyRequest, reply: FastifyReply) {
    const organizationResult = await this.database.publicQuery<{ id: string; status: string }>(
      'SELECT id, status FROM organizations WHERE slug = $1',
      [input.organizationSlug],
    )
    const organization = organizationResult.rows[0]
    if (!organization || organization.status !== 'active') {
      await verifyPassword(input.password, DUMMY_PASSWORD_HASH, this.config.PASSWORD_PEPPER)
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid organization, email, or password')
    }

    const outcome = await this.database.withTenant(organization.id, NIL_ACTOR, async (client) => {
      const userResult = await client.query<UserRecord>(
        `SELECT id, email, display_name, password_hash, status, locale, mfa_enabled,
                mfa_secret_ciphertext, failed_login_count, locked_until
         FROM users WHERE email = $1`,
        [input.email],
      )
      const user = userResult.rows[0]
      const passwordValid = await verifyPassword(input.password, user?.password_hash ?? DUMMY_PASSWORD_HASH, this.config.PASSWORD_PEPPER)

      const recordFailure = async () => {
        if (!user) return
        const nextFailures = user.failed_login_count + 1
        const lockedUntil = nextFailures >= 5 ? new Date(Date.now() + 15 * 60_000) : null
        await client.query(
          'UPDATE users SET failed_login_count = $2, locked_until = COALESCE($3, locked_until), version = version + 1 WHERE id = $1',
          [user.id, nextFailures, lockedUntil],
        )
      }

      if (!user || !passwordValid || user.status !== 'active' || (user.locked_until && user.locked_until > new Date())) {
        await recordFailure()
        return { error: 'INVALID_CREDENTIALS' as const }
      }

      if (user.mfa_enabled) {
        if (!input.mfaCode || !user.mfa_secret_ciphertext) {
          return { error: 'MFA_REQUIRED' as const }
        }
        const secret = decryptSecret(user.mfa_secret_ciphertext, this.config.DATA_ENCRYPTION_KEY)
        if (!verifyTotp(input.mfaCode, secret)) {
          await recordFailure()
          return { error: 'INVALID_MFA_CODE' as const }
        }
      }

      const token = randomToken()
      const csrfToken = randomToken()
      const now = Date.now()
      const expiresAt = new Date(now + this.config.SESSION_TTL_HOURS * 60 * 60_000)
      const idleExpiresAt = new Date(now + this.config.SESSION_IDLE_MINUTES * 60_000)
      const fingerprint = requestFingerprint(request)
      const sessionResult = await client.query<{ id: string }>(
        `INSERT INTO sessions (
           organization_id, user_id, token_hash, csrf_token_hash, ip_hash, user_agent_hash, expires_at, idle_expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [organization.id, user.id, sha256(token), sha256(csrfToken), fingerprint.ipHash, fingerprint.userAgentHash, expiresAt, idleExpiresAt],
      )

      await client.query(
        'UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = now(), version = version + 1 WHERE id = $1',
        [user.id],
      )
      await recordAudit(client, {
        organizationId: organization.id,
        actorId: user.id,
        action: 'auth.login',
        objectType: 'session',
        objectId: sessionResult.rows[0]!.id,
        source: 'api',
        correlationId: randomUUID(),
        ipHash: fingerprint.ipHash,
      })

      const accessResult = await client.query<{ capability: string; portfolio_scope: string[] }>(
        `SELECT rc.capability, m.portfolio_scope
         FROM memberships m JOIN roles r ON r.id = m.role_id
         JOIN role_capabilities rc ON rc.role_id = r.id
         WHERE m.user_id = $1 AND m.status = 'active'`,
        [user.id],
      )
      return {
        token,
        data: {
          user: {
            id: user.id,
            email: user.email,
            displayName: user.display_name,
            locale: user.locale,
          },
          organizationId: organization.id,
          capabilities: [...new Set(accessResult.rows.map((row) => row.capability))],
          portfolioScope: [...new Set(accessResult.rows.flatMap((row) => row.portfolio_scope))],
          csrfToken,
          expiresAt: expiresAt.toISOString(),
        },
      }
    })
    if ('error' in outcome) {
      if (outcome.error === 'MFA_REQUIRED') throw new AppError(401, 'MFA_REQUIRED', 'A current MFA code is required')
      if (outcome.error === 'INVALID_MFA_CODE') throw new AppError(401, 'INVALID_MFA_CODE', 'The MFA code is invalid or expired')
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid organization, email, or password')
    }
    reply.setCookie(this.config.SESSION_COOKIE_NAME, `${organization.id}.${outcome.token}`, {
      path: '/',
      httpOnly: true,
      secure: this.config.NODE_ENV === 'production',
      sameSite: 'strict',
      maxAge: this.config.SESSION_TTL_HOURS * 60 * 60,
    })
    return outcome.data
  }

  authenticate = async (request: FastifyRequest): Promise<void> => {
    const cookie = request.cookies[this.config.SESSION_COOKIE_NAME]
    if (!cookie) throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required')
    const separator = cookie.indexOf('.')
    const organizationId = separator > 0 ? cookie.slice(0, separator) : ''
    const token = separator > 0 ? cookie.slice(separator + 1) : ''
    if (!UUID_PATTERN.test(organizationId) || token.length < 32) {
      throw new AppError(401, 'INVALID_SESSION', 'The session is invalid')
    }

    const context = await this.database.withTenant(organizationId, NIL_ACTOR, async (client): Promise<AuthContext> => {
      const sessionResult = await client.query<{
        session_id: string
        user_id: string
        email: string
        display_name: string
        locale: string
        csrf_token_hash: string
        expires_at: Date
        idle_expires_at: Date
        status: string
      }>(
        `SELECT s.id AS session_id, s.user_id, u.email, u.display_name, u.locale, s.csrf_token_hash,
                s.expires_at, s.idle_expires_at, u.status
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.revoked_at IS NULL
         FOR UPDATE OF s`,
        [sha256(token)],
      )
      const session = sessionResult.rows[0]
      const now = new Date()
      if (!session || session.status !== 'active' || session.expires_at <= now || session.idle_expires_at <= now) {
        throw new AppError(401, 'SESSION_EXPIRED', 'The session has expired')
      }

      if (!SAFE_METHODS.has(request.method)) {
        const csrfToken = request.headers['x-csrf-token']
        if (typeof csrfToken !== 'string' || sha256(csrfToken) !== session.csrf_token_hash) {
          throw new AppError(403, 'CSRF_VALIDATION_FAILED', 'The request could not be verified')
        }
      }

      const accessResult = await client.query<{ capability: string; portfolio_scope: string[] }>(
        `SELECT rc.capability, m.portfolio_scope
         FROM memberships m
         JOIN roles r ON r.id = m.role_id
         JOIN role_capabilities rc ON rc.role_id = r.id
         WHERE m.user_id = $1 AND m.status = 'active'`,
        [session.user_id],
      )
      await client.query(
        `UPDATE sessions
         SET last_seen_at = now(), idle_expires_at = LEAST(expires_at, now() + ($2::text || ' minutes')::interval)
         WHERE id = $1`,
        [session.session_id, this.config.SESSION_IDLE_MINUTES],
      )
      return {
        organizationId,
        userId: session.user_id,
        sessionId: session.session_id,
        email: session.email,
        displayName: session.display_name,
        locale: session.locale,
        csrfTokenHash: session.csrf_token_hash,
        capabilities: new Set(accessResult.rows.map((row) => row.capability)),
        portfolioScope: [...new Set(accessResult.rows.flatMap((row) => row.portfolio_scope))],
      }
    })
    request.auth = context
  }

  requireCapability(capability: string) {
    return async (request: FastifyRequest): Promise<void> => {
      if (!request.auth?.capabilities.has(capability) && !request.auth?.capabilities.has('*')) {
        throw new AppError(403, 'PERMISSION_DENIED', `Capability ${capability} is required`)
      }
    }
  }

  async rotateCsrf(request: FastifyRequest): Promise<string> {
    const auth = request.auth!
    const csrfToken = randomToken()
    await this.database.withTenant(auth.organizationId, auth.userId, async (client) => {
      await client.query('UPDATE sessions SET csrf_token_hash = $2 WHERE id = $1', [auth.sessionId, sha256(csrfToken)])
    })
    return csrfToken
  }

  async beginMfaEnrollment(request: FastifyRequest) {
    const auth = request.auth!
    const secret = createTotpSecret()
    await this.database.withTenant(auth.organizationId, auth.userId, async (client) => {
      await client.query(
        'UPDATE users SET mfa_secret_ciphertext = $2, mfa_enabled = false, version = version + 1 WHERE id = $1',
        [auth.userId, encryptSecret(secret.base64, this.config.DATA_ENCRYPTION_KEY)],
      )
      await recordAudit(client, {
        organizationId: auth.organizationId,
        actorId: auth.userId,
        action: 'auth.mfa_enrollment_started',
        objectType: 'user',
        objectId: auth.userId,
        source: 'api',
        correlationId: randomUUID(),
      })
    })
    const issuer = encodeURIComponent('Madar')
    const label = encodeURIComponent(`Madar:${auth.email}`)
    return { secret: secret.base32, otpauthUri: `otpauth://totp/${label}?secret=${secret.base32}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30` }
  }

  async enableMfa(request: FastifyRequest, code: string): Promise<void> {
    const auth = request.auth!
    await this.database.withTenant(auth.organizationId, auth.userId, async (client) => {
      const result = await client.query<{ mfa_secret_ciphertext: string | null }>('SELECT mfa_secret_ciphertext FROM users WHERE id = $1 FOR UPDATE', [auth.userId])
      const ciphertext = result.rows[0]?.mfa_secret_ciphertext
      if (!ciphertext) throw new AppError(409, 'MFA_SETUP_REQUIRED', 'Start MFA enrollment before verification')
      const secret = decryptSecret(ciphertext, this.config.DATA_ENCRYPTION_KEY)
      if (!verifyTotp(code, secret)) throw new AppError(400, 'INVALID_MFA_CODE', 'The MFA code is invalid or expired')
      await client.query('UPDATE users SET mfa_enabled = true, version = version + 1 WHERE id = $1', [auth.userId])
      await recordAudit(client, {
        organizationId: auth.organizationId,
        actorId: auth.userId,
        action: 'auth.mfa_enabled',
        objectType: 'user',
        objectId: auth.userId,
        source: 'api',
        correlationId: randomUUID(),
      })
    })
  }

  async changePassword(request: FastifyRequest, currentPassword: string, newPassword: string): Promise<void> {
    const auth = request.auth!
    await this.database.withTenant(auth.organizationId, auth.userId, async (client) => {
      const result = await client.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1 FOR UPDATE', [auth.userId])
      const user = result.rows[0]
      if (!user || !(await verifyPassword(currentPassword, user.password_hash, this.config.PASSWORD_PEPPER))) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'The current password is incorrect')
      }
      const passwordHash = await hashPassword(newPassword, this.config.PASSWORD_PEPPER)
      await client.query('UPDATE users SET password_hash = $2, version = version + 1 WHERE id = $1', [auth.userId, passwordHash])
      await client.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL', [auth.userId, auth.sessionId])
      await recordAudit(client, {
        organizationId: auth.organizationId,
        actorId: auth.userId,
        action: 'auth.password_changed',
        objectType: 'user',
        objectId: auth.userId,
        source: 'api',
        correlationId: randomUUID(),
      })
    })
  }

  async logout(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const auth = request.auth!
    await this.database.withTenant(auth.organizationId, auth.userId, async (client) => {
      await client.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [auth.sessionId])
      await recordAudit(client, {
        organizationId: auth.organizationId,
        actorId: auth.userId,
        action: 'auth.logout',
        objectType: 'session',
        objectId: auth.sessionId,
        source: 'api',
        correlationId: randomUUID(),
      })
    })
    reply.clearCookie(this.config.SESSION_COOKIE_NAME, { path: '/' })
  }
}
