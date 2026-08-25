import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { AppConfig } from '../../config.js'
import type { Database } from '../../database/client.js'
import { AppError, assertFound } from '../../shared/errors.js'
import { encryptSecret, hashPassword, randomToken } from '../../shared/crypto.js'
import { parseBody, parseParams, sendData } from '../../shared/http.js'
import { recordAudit } from '../audit/service.js'
import type { AuthService } from '../auth/service.js'

const uuid = z.string().uuid()

function allowedWebhookUrl(rawUrl: string, configuredHosts: string, production: boolean): URL {
  const url = new URL(rawUrl)
  if (url.protocol !== 'https:') throw new AppError(400, 'WEBHOOK_HTTPS_REQUIRED', 'Webhook endpoints must use HTTPS')
  const hostname = url.hostname.toLowerCase()
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || /^(?:127\.|10\.|192\.168\.|169\.254\.)/.test(hostname) || hostname === '::1') {
    throw new AppError(400, 'WEBHOOK_HOST_FORBIDDEN', 'Webhook endpoints cannot target local or private hosts')
  }
  const hosts = configuredHosts.split(',').map((host) => host.trim().toLowerCase()).filter(Boolean)
  if (production && hosts.length === 0) throw new AppError(503, 'WEBHOOK_ALLOWLIST_REQUIRED', 'WEBHOOK_ALLOWED_HOSTS must be configured before creating production webhooks')
  if (hosts.length > 0 && !hosts.includes(hostname)) throw new AppError(400, 'WEBHOOK_HOST_NOT_ALLOWED', 'The webhook host is not in WEBHOOK_ALLOWED_HOSTS')
  return url
}

export async function registerAdminRoutes(app: FastifyInstance, database: Database, auth: AuthService, config: AppConfig): Promise<void> {
  app.get('/api/v1/admin/users', { preHandler: [auth.authenticate, auth.requireCapability('admin.users.read')] }, async (request, reply) => {
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT u.id, u.email, u.display_name, u.status, u.locale, u.timezone, u.mfa_enabled,
              u.last_login_at, u.version, u.created_at,
              COALESCE(jsonb_agg(jsonb_build_object('id', r.id, 'code', r.code, 'name', r.name)) FILTER (WHERE r.id IS NOT NULL), '[]'::jsonb) AS roles
       FROM users u LEFT JOIN memberships m ON m.user_id = u.id AND m.status = 'active'
       LEFT JOIN roles r ON r.id = m.role_id GROUP BY u.id ORDER BY u.created_at`,
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/admin/users', { preHandler: [auth.authenticate, auth.requireCapability('admin.users.manage')] }, async (request, reply) => {
    const body = parseBody(z.object({ email: z.string().trim().email().max(320), displayName: z.string().trim().min(2).max(160), initialPassword: z.string().min(14).max(1024).regex(/[a-z]/).regex(/[A-Z]/).regex(/\d/), locale: z.string().min(2).max(10).default('en'), timezone: z.string().min(1).max(100).default('UTC'), roleIds: z.array(uuid).min(1).max(20), portfolioScope: z.array(uuid).max(500).default([]) }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const roles = await client.query<{ id: string }>('SELECT id FROM roles WHERE id = ANY($1::uuid[])', [body.roleIds])
      if (roles.rowCount !== new Set(body.roleIds).size) throw new AppError(422, 'INVALID_ROLE', 'One or more roles do not exist in this organization')
      const passwordHash = await hashPassword(body.initialPassword, config.PASSWORD_PEPPER)
      const created = await client.query<{ id: string; version: number }>(
        `INSERT INTO users (organization_id, email, display_name, password_hash, status, locale, timezone)
         VALUES ($1, $2, $3, $4, 'active', $5, $6) RETURNING id, version`,
        [context.organizationId, body.email, body.displayName, passwordHash, body.locale, body.timezone],
      )
      const user = created.rows[0]!
      for (const roleId of body.roleIds) await client.query('INSERT INTO memberships (organization_id, user_id, role_id, portfolio_scope) VALUES ($1, $2, $3, $4)', [context.organizationId, user.id, roleId, body.portfolioScope])
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'user.created', objectType: 'user', objectId: user.id, objectVersion: user.version, source: 'administration', correlationId, afterState: { email: body.email, displayName: body.displayName, locale: body.locale, timezone: body.timezone, roleIds: body.roleIds, portfolioScope: body.portfolioScope } })
      return { id: user.id, status: 'active', version: user.version, correlationId }
    })
    return sendData(reply, request, result, 201)
  })

  app.patch('/api/v1/admin/users/:id/status', { preHandler: [auth.authenticate, auth.requireCapability('admin.users.manage')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive(), status: z.enum(['active', 'locked', 'disabled']), reason: z.string().trim().min(8).max(500) }), request)
    const context = request.auth!
    if (id === context.userId && body.status !== 'active') throw new AppError(409, 'SELF_DISABLE_FORBIDDEN', 'Administrators cannot disable their current session user')
    const result = await database.withAccess(context, async (client) => {
      const updated = await client.query<{ id: string; version: number }>(
        `UPDATE users SET status = $3, version = version + 1
         WHERE id = $1 AND version = $2 RETURNING id, version`, [id, body.expectedVersion, body.status],
      )
      const user = assertFound(updated.rows[0], 'User or matching version')
      if (body.status !== 'active') await client.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id])
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'user.status_changed', objectType: 'user', objectId: id, objectVersion: user.version, reason: body.reason, source: 'administration', correlationId, afterState: { status: body.status } })
      return { id, status: body.status, version: user.version, correlationId }
    })
    return sendData(reply, request, result)
  })

  app.get('/api/v1/admin/roles', { preHandler: [auth.authenticate, auth.requireCapability('admin.roles.read')] }, async (request, reply) => {
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT r.id, r.code, r.name, r.is_system, r.version, r.created_at,
              COALESCE(array_agg(rc.capability ORDER BY rc.capability) FILTER (WHERE rc.capability IS NOT NULL), '{}') AS capabilities
       FROM roles r LEFT JOIN role_capabilities rc ON rc.role_id = r.id GROUP BY r.id ORDER BY r.code, r.version DESC`,
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/admin/roles', { preHandler: [auth.authenticate, auth.requireCapability('admin.roles.manage')] }, async (request, reply) => {
    const body = parseBody(z.object({ code: z.string().trim().regex(/^[a-z][a-z0-9._-]{1,79}$/), name: z.string().trim().min(2).max(160), capabilities: z.array(z.string().trim().regex(/^[a-z*][a-z0-9.*_-]{0,99}$/)).min(1).max(200) }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const created = await client.query<{ id: string; version: number }>('INSERT INTO roles (organization_id, code, name) VALUES ($1, $2, $3) RETURNING id, version', [context.organizationId, body.code, body.name])
      const role = created.rows[0]!
      for (const capability of new Set(body.capabilities)) await client.query('INSERT INTO role_capabilities (organization_id, role_id, capability) VALUES ($1, $2, $3)', [context.organizationId, role.id, capability])
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'role.created', objectType: 'role', objectId: role.id, objectVersion: role.version, source: 'administration', correlationId, afterState: { code: body.code, name: body.name, capabilities: body.capabilities } })
      return { id: role.id, version: role.version, correlationId }
    })
    return sendData(reply, request, result, 201)
  })

  app.get('/api/v1/admin/integrations', { preHandler: [auth.authenticate, auth.requireCapability('admin.integrations.read')] }, async (request, reply) => {
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      'SELECT id, provider, integration_type, display_name, scopes, status, cursor, last_success_at, last_failure_at, version, created_at, updated_at FROM integration_connections ORDER BY created_at DESC',
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/admin/integrations', { preHandler: [auth.authenticate, auth.requireCapability('admin.integrations.manage')] }, async (request, reply) => {
    const body = parseBody(z.object({ provider: z.string().trim().min(2).max(100), integrationType: z.enum(['market_data', 'broker', 'exchange', 'bank', 'custody', 'wallet', 'kyc', 'notification']), displayName: z.string().trim().min(2).max(160), credentials: z.record(z.string(), z.unknown()), scopes: z.array(z.string().max(100)).max(100).default([]) }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const created = await client.query<{ id: string; version: number }>(
        `INSERT INTO integration_connections (organization_id, provider, integration_type, display_name, credential_ciphertext, scopes, status, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $7) RETURNING id, version`,
        [context.organizationId, body.provider, body.integrationType, body.displayName, encryptSecret(JSON.stringify(body.credentials), config.DATA_ENCRYPTION_KEY), body.scopes, context.userId],
      )
      const integration = created.rows[0]!
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'integration.created', objectType: 'integration_connection', objectId: integration.id, objectVersion: integration.version, source: 'administration', correlationId, afterState: { provider: body.provider, integrationType: body.integrationType, displayName: body.displayName, scopes: body.scopes } })
      return { id: integration.id, status: 'active', version: integration.version, correlationId }
    })
    return sendData(reply, request, result, 201)
  })

  app.post('/api/v1/admin/external-accounts', { preHandler: [auth.authenticate, auth.requireCapability('admin.integrations.manage')] }, async (request, reply) => {
    const body = parseBody(z.object({ portfolioId: uuid.optional(), accountType: z.enum(['bank', 'broker', 'custody', 'exchange', 'wallet']), provider: z.string().trim().min(2).max(100), externalReference: z.string().trim().min(2).max(200), displayName: z.string().trim().min(2).max(160), currency: z.string().regex(/^[A-Z]{3}$/).optional() }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const created = await client.query<{ id: string }>('INSERT INTO external_accounts (organization_id, portfolio_id, account_type, provider, external_reference, display_name, currency) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id', [context.organizationId, body.portfolioId ?? null, body.accountType, body.provider, body.externalReference, body.displayName, body.currency ?? null])
      const id = created.rows[0]!.id
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'external_account.created', objectType: 'external_account', objectId: id, source: 'administration', correlationId, afterState: body })
      return { id, status: 'active', correlationId }
    })
    return sendData(reply, request, result, 201)
  })

  app.get('/api/v1/admin/webhooks', { preHandler: [auth.authenticate, auth.requireCapability('admin.integrations.read')] }, async (request, reply) => {
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query('SELECT id, name, url, event_types, status, version, created_at, updated_at FROM webhook_endpoints ORDER BY created_at DESC')).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/admin/webhooks', { preHandler: [auth.authenticate, auth.requireCapability('admin.integrations.manage')] }, async (request, reply) => {
    const body = parseBody(z.object({ name: z.string().trim().min(2).max(100), url: z.string().url().max(2048), eventTypes: z.array(z.string().trim().min(3).max(120)).min(1).max(100), secret: z.string().min(24).max(1024).optional() }), request)
    const context = request.auth!
    const url = allowedWebhookUrl(body.url, config.WEBHOOK_ALLOWED_HOSTS, config.NODE_ENV === 'production')
    const secret = body.secret ?? randomToken(32)
    const result = await database.withAccess(context, async (client) => {
      const created = await client.query<{ id: string; version: number }>('INSERT INTO webhook_endpoints (organization_id, name, url, secret_ciphertext, event_types, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, version', [context.organizationId, body.name, url.toString(), encryptSecret(secret, config.DATA_ENCRYPTION_KEY), body.eventTypes, context.userId])
      const webhook = created.rows[0]!
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'webhook.created', objectType: 'webhook_endpoint', objectId: webhook.id, objectVersion: webhook.version, source: 'administration', correlationId, afterState: { name: body.name, url: url.toString(), eventTypes: body.eventTypes } })
      return { id: webhook.id, status: 'active', version: webhook.version, generatedSecret: body.secret ? undefined : secret, correlationId }
    })
    return sendData(reply, request, result, 201)
  })
}
