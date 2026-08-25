import type { DatabaseClient } from '../../database/client.js'
import { AppError } from '../../shared/errors.js'
import { sha256 } from '../../shared/crypto.js'

export async function executeIdempotent<T>(
  client: DatabaseClient,
  input: {
    organizationId: string
    key: string
    command: string
    requestBody: unknown
    execute: () => Promise<{ status: number; body: T }>
  },
): Promise<{ status: number; body: T; replayed: boolean }> {
  if (input.key.length < 8 || input.key.length > 200) {
    throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must contain between 8 and 200 characters')
  }
  const requestHash = sha256(JSON.stringify(input.requestBody))
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${input.organizationId}:${input.key}`])
  const existing = await client.query<{ command: string; request_hash: string; response_status: number | null; response_body: T | null }>(
    'SELECT command, request_hash, response_status, response_body FROM idempotency_keys WHERE organization_id = $1 AND key = $2',
    [input.organizationId, input.key],
  )
  const stored = existing.rows[0]
  if (stored) {
    if (stored.command !== input.command || stored.request_hash !== requestHash) {
      throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'The idempotency key was already used for a different request')
    }
    if (stored.response_status !== null && stored.response_body !== null) {
      return { status: stored.response_status, body: stored.response_body, replayed: true }
    }
    throw new AppError(409, 'IDEMPOTENCY_IN_PROGRESS', 'A request with this idempotency key is already in progress')
  }

  await client.query(
    `INSERT INTO idempotency_keys (organization_id, key, command, request_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '24 hours')`,
    [input.organizationId, input.key, input.command, requestHash],
  )
  const result = await input.execute()
  await client.query(
    'UPDATE idempotency_keys SET response_status = $3, response_body = $4::jsonb WHERE organization_id = $1 AND key = $2',
    [input.organizationId, input.key, result.status, JSON.stringify(result.body)],
  )
  return { ...result, replayed: false }
}

