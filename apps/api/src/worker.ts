import { createHmac } from 'node:crypto'
import { loadConfig } from './config.js'
import { Database } from './database/client.js'
import { decryptSecret } from './shared/crypto.js'

const NIL_ACTOR = '00000000-0000-0000-0000-000000000000'

type OutboxEvent = {
  id: string
  organization_id: string
  aggregate_type: string
  aggregate_id: string
  aggregate_version: number
  event_type: string
  payload: unknown
  correlation_id: string
  occurred_at: Date
  attempt_count: number
}

type Endpoint = { id: string; url: string; secret_ciphertext: string }

async function deliver(url: string, secret: string, event: OutboxEvent): Promise<{ status: number; body: string }> {
  const body = JSON.stringify({
    id: event.id,
    type: event.event_type,
    occurredAt: event.occurred_at.toISOString(),
    organizationId: event.organization_id,
    aggregate: { type: event.aggregate_type, id: event.aggregate_id, version: event.aggregate_version },
    correlationId: event.correlation_id,
    data: event.payload,
  })
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Madar-Webhook/1.0',
      'X-Madar-Event-Id': event.id,
      'X-Madar-Timestamp': timestamp,
      'X-Madar-Signature': `v1=${signature}`,
    },
    body,
    signal: AbortSignal.timeout(10_000),
  })
  const responseBody = (await response.text()).slice(0, 4_096)
  if (!response.ok) throw new Error(`Webhook responded with HTTP ${response.status}: ${responseBody}`)
  return { status: response.status, body: responseBody }
}

async function claimEvents(database: Database, organizationId: string, batchSize: number): Promise<OutboxEvent[]> {
  return database.withTenant(organizationId, NIL_ACTOR, async (client) => {
    const result = await client.query<OutboxEvent>(
      `WITH candidates AS (
         SELECT id FROM outbox_events
         WHERE published_at IS NULL AND available_at <= now()
           AND (claimed_at IS NULL OR claimed_at < now() - interval '15 minutes')
         ORDER BY occurred_at FOR UPDATE SKIP LOCKED LIMIT $1
       )
       UPDATE outbox_events event
       SET claimed_at = now(), attempt_count = event.attempt_count + 1
       FROM candidates WHERE event.id = candidates.id
       RETURNING event.*`,
      [batchSize],
    )
    return result.rows
  })
}

async function processEvent(database: Database, event: OutboxEvent, encryptionKey: string): Promise<void> {
  const endpoints = await database.withTenant(event.organization_id, NIL_ACTOR, async (client) => (await client.query<Endpoint>(
    `SELECT id, url, secret_ciphertext FROM webhook_endpoints
     WHERE status = 'active' AND ($1 = ANY(event_types) OR '*' = ANY(event_types))`,
    [event.event_type],
  )).rows)
  let allSucceeded = true
  let lastError: string | null = null
  for (const endpoint of endpoints) {
    const prior = await database.withTenant(event.organization_id, NIL_ACTOR, async (client) => (await client.query<{ attempts: number; succeeded: boolean }>(
      `SELECT count(*)::integer AS attempts, COALESCE(bool_or(status = 'succeeded'), false) AS succeeded
       FROM webhook_deliveries WHERE outbox_event_id = $1 AND webhook_endpoint_id = $2`,
      [event.id, endpoint.id],
    )).rows[0]!)
    if (prior.succeeded) continue
    const attempt = prior.attempts + 1
    try {
      const delivered = await deliver(endpoint.url, decryptSecret(endpoint.secret_ciphertext, encryptionKey), event)
      await database.withTenant(event.organization_id, NIL_ACTOR, async (client) => {
        await client.query(
          `INSERT INTO webhook_deliveries (organization_id, outbox_event_id, webhook_endpoint_id, attempt, status, response_status, response_body)
           VALUES ($1, $2, $3, $4, 'succeeded', $5, $6)`,
          [event.organization_id, event.id, endpoint.id, attempt, delivered.status, delivered.body],
        )
      })
    } catch (error) {
      allSucceeded = false
      lastError = error instanceof Error ? error.message.slice(0, 2_000) : String(error).slice(0, 2_000)
      const retrySeconds = Math.min(3_600, 2 ** Math.min(attempt, 10) * 5)
      await database.withTenant(event.organization_id, NIL_ACTOR, async (client) => {
        await client.query(
          `INSERT INTO webhook_deliveries (organization_id, outbox_event_id, webhook_endpoint_id, attempt, status, error_message, next_attempt_at)
           VALUES ($1, $2, $3, $4, 'failed', $5, now() + ($6::text || ' seconds')::interval)`,
          [event.organization_id, event.id, endpoint.id, attempt, lastError, retrySeconds],
        )
      })
    }
  }
  await database.withTenant(event.organization_id, NIL_ACTOR, async (client) => {
    if (allSucceeded) await client.query('UPDATE outbox_events SET published_at = now(), claimed_at = NULL, last_error = NULL WHERE id = $1', [event.id])
    else {
      const retrySeconds = Math.min(3_600, 2 ** Math.min(event.attempt_count, 10) * 5)
      await client.query("UPDATE outbox_events SET claimed_at = NULL, last_error = $2, available_at = now() + ($3::text || ' seconds')::interval WHERE id = $1", [event.id, lastError, retrySeconds])
    }
  })
}

async function main(): Promise<void> {
  const config = loadConfig()
  const database = new Database(config)
  let stopping = false
  const stop = () => { stopping = true }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  try {
    while (!stopping) {
      const organizations = await database.publicQuery<{ id: string }>("SELECT id FROM organizations WHERE status = 'active' ORDER BY id")
      let processed = 0
      for (const organization of organizations.rows) {
        const events = await claimEvents(database, organization.id, config.OUTBOX_BATCH_SIZE)
        for (const event of events) {
          await processEvent(database, event, config.DATA_ENCRYPTION_KEY)
          processed += 1
        }
      }
      if (processed === 0) await new Promise((resolve) => setTimeout(resolve, config.OUTBOX_POLL_INTERVAL_MS))
    }
  } finally {
    await database.close()
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`)
  process.exitCode = 1
})
