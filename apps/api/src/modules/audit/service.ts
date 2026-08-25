import type { DatabaseClient } from '../../database/client.js'

export type AuditInput = {
  organizationId: string
  actorId?: string
  action: string
  objectType: string
  objectId: string
  objectVersion?: number
  reason?: string
  source: string
  correlationId: string
  beforeState?: unknown
  afterState?: unknown
  ipHash?: string
}

export async function recordAudit(client: DatabaseClient, input: AuditInput): Promise<void> {
  await client.query(
    `INSERT INTO audit_events (
       organization_id, actor_id, action, object_type, object_id, object_version, reason,
       source, ip_hash, correlation_id, before_state, after_state
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb)`,
    [
      input.organizationId,
      input.actorId ?? null,
      input.action,
      input.objectType,
      input.objectId,
      input.objectVersion ?? null,
      input.reason ?? null,
      input.source,
      input.ipHash ?? null,
      input.correlationId,
      input.beforeState === undefined ? null : JSON.stringify(input.beforeState),
      input.afterState === undefined ? null : JSON.stringify(input.afterState),
    ],
  )
}

export async function addOutboxEvent(
  client: DatabaseClient,
  input: {
    organizationId: string
    aggregateType: string
    aggregateId: string
    aggregateVersion: number
    eventType: string
    payload: unknown
    correlationId: string
  },
): Promise<void> {
  await client.query(
    `INSERT INTO outbox_events (
       organization_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload, correlation_id
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [
      input.organizationId,
      input.aggregateType,
      input.aggregateId,
      input.aggregateVersion,
      input.eventType,
      JSON.stringify(input.payload),
      input.correlationId,
    ],
  )
}

