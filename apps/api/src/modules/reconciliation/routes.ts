import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Database } from '../../database/client.js'
import { AppError, assertFound } from '../../shared/errors.js'
import { decimal, quantize } from '../../shared/finance.js'
import { parseBody, parseParams, parseQuery, sendData } from '../../shared/http.js'
import { addOutboxEvent, recordAudit } from '../audit/service.js'
import type { AuthService } from '../auth/service.js'
import { executeIdempotent } from '../idempotency/service.js'

const uuid = z.string().uuid()
const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/)

function requireKey(request: FastifyRequest): string {
  const value = request.headers['idempotency-key']
  if (typeof value !== 'string') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required')
  return value
}

export async function registerReconciliationRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/reconciliations', { preHandler: [auth.authenticate, auth.requireCapability('reconciliation.read')] }, async (request, reply) => {
    const query = parseQuery(z.object({ status: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }), request)
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT r.*, ea.display_name AS external_account_name, p.name AS portfolio_name,
              count(rb.id) FILTER (WHERE rb.status <> 'resolved')::integer AS open_breaks
       FROM reconciliations r JOIN external_accounts ea ON ea.id = r.external_account_id
       LEFT JOIN portfolios p ON p.id = r.portfolio_id
       LEFT JOIN reconciliation_breaks rb ON rb.reconciliation_id = r.id
       WHERE ($1::text IS NULL OR r.status = $1)
       GROUP BY r.id, ea.display_name, p.name ORDER BY r.as_of DESC LIMIT $2`,
      [query.status ?? null, query.limit],
    )).rows)
    return sendData(reply, request, rows)
  })

  app.get('/api/v1/reconciliation-breaks', { preHandler: [auth.authenticate, auth.requireCapability('reconciliation.read')] }, async (request, reply) => {
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT rb.*, r.reference AS reconciliation_reference, ea.display_name AS external_account_name
       FROM reconciliation_breaks rb JOIN reconciliations r ON r.id = rb.reconciliation_id
       JOIN external_accounts ea ON ea.id = r.external_account_id
       ORDER BY CASE rb.severity WHEN 'critical' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, rb.created_at`,
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/reconciliations', { preHandler: [auth.authenticate, auth.requireCapability('reconciliation.run')] }, async (request, reply) => {
    const body = parseBody(z.object({
      externalAccountId: uuid,
      reference: z.string().min(3).max(100),
      asOf: z.string().datetime(),
      sourceHash: z.string().regex(/^[a-f0-9]{64}$/i),
      expectedTotal: decimalString,
      externalTotal: decimalString,
      currency: z.string().regex(/^[A-Z]{3}$/),
      tolerance: decimalString.default('0.01'),
    }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'reconciliation.run',
      requestBody: body,
      execute: async () => {
        const accountResult = await client.query<{ portfolio_id: string | null }>('SELECT portfolio_id FROM external_accounts WHERE id = $1 AND status = \'active\'', [body.externalAccountId])
        const account = assertFound(accountResult.rows[0], 'External account')
        const difference = decimal(body.externalTotal).minus(body.expectedTotal)
        const matched = difference.abs().lte(decimal(body.tolerance))
        const created = await client.query<{ id: string }>(
          `INSERT INTO reconciliations (
             organization_id, external_account_id, portfolio_id, reference, as_of, status,
             source_hash, expected_total, external_total, difference, currency, initiated_by, completed_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, CASE WHEN $6 = 'resolved' THEN now() END)
           RETURNING id`,
          [context.organizationId, body.externalAccountId, account.portfolio_id, body.reference, body.asOf, matched ? 'resolved' : 'review', body.sourceHash, body.expectedTotal, body.externalTotal, difference.toFixed(), body.currency, context.userId],
        )
        const reconciliationId = created.rows[0]!.id
        let breakId: string | null = null
        if (!matched) {
          const severity = difference.abs().gte(decimal(body.expectedTotal).abs().times('0.01')) ? 'critical' : 'warning'
          const breakResult = await client.query<{ id: string }>(
            `INSERT INTO reconciliation_breaks (
               organization_id, reconciliation_id, category, severity, expected_value,
               external_value, difference, currency, status, owner_id
             ) VALUES ($1, $2, 'balance', $3, $4, $5, $6, $7, 'open', $8) RETURNING id`,
            [context.organizationId, reconciliationId, severity, body.expectedTotal, body.externalTotal, difference.toFixed(), body.currency, context.userId],
          )
          breakId = breakResult.rows[0]!.id
        }
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'reconciliation.completed', objectType: 'reconciliation', objectId: reconciliationId, objectVersion: 1, source: 'reconciliation', correlationId, afterState: { matched, difference: quantize(difference, 2), breakId } })
        await addOutboxEvent(client, { organizationId: context.organizationId, aggregateType: 'reconciliation', aggregateId: reconciliationId, aggregateVersion: 1, eventType: matched ? 'reconciliation.matched.v1' : 'reconciliation.break_opened.v1', payload: { reconciliationId, breakId, difference: difference.toFixed(), currency: body.currency }, correlationId })
        return { status: 201, body: { id: reconciliationId, status: matched ? 'resolved' : 'review', difference: quantize(difference, 2), breakId, correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/reconciliation-breaks/:id/resolve', { preHandler: [auth.authenticate, auth.requireCapability('reconciliation.resolve')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({
      expectedVersion: z.number().int().positive(),
      resolutionType: z.enum(['mapping_correction', 'timing_difference', 'provider_correction', 'duplicate_suppression', 'reversal', 'ledger_adjustment']),
      resolutionNote: z.string().trim().min(8).max(1_000),
      adjustmentJournalId: uuid.optional(),
    }).superRefine((value, context) => {
      if (['reversal', 'ledger_adjustment'].includes(value.resolutionType) && !value.adjustmentJournalId) context.addIssue({ code: 'custom', path: ['adjustmentJournalId'], message: 'A posted journal is required for this resolution' })
    }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const current = await client.query<{ version: number; status: string; reconciliation_id: string; owner_id: string | null }>('SELECT version, status, reconciliation_id, owner_id FROM reconciliation_breaks WHERE id = $1 FOR UPDATE', [id])
      const reconciliationBreak = assertFound(current.rows[0], 'Reconciliation break')
      if (reconciliationBreak.version !== body.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The break changed and must be reviewed again')
      if (reconciliationBreak.status === 'resolved') throw new AppError(409, 'INVALID_STATE', 'The break is already resolved')
      if (body.adjustmentJournalId) {
        const journal = await client.query<{ status: string }>('SELECT status FROM journals WHERE id = $1', [body.adjustmentJournalId])
        if (journal.rows[0]?.status !== 'posted') throw new AppError(422, 'POSTED_JOURNAL_REQUIRED', 'The resolution journal must be posted')
      }
      const nextVersion = reconciliationBreak.version + 1
      await client.query(
        `UPDATE reconciliation_breaks SET status = 'resolved', resolution_type = $2,
                resolution_note = $3, adjustment_journal_id = $4, resolved_by = $5,
                resolved_at = now(), version = $6 WHERE id = $1`,
        [id, body.resolutionType, body.resolutionNote, body.adjustmentJournalId ?? null, context.userId, nextVersion],
      )
      const openBreaks = await client.query<{ count: number }>('SELECT count(*)::integer AS count FROM reconciliation_breaks WHERE reconciliation_id = $1 AND status <> \'resolved\' AND id <> $2', [reconciliationBreak.reconciliation_id, id])
      if (openBreaks.rows[0]!.count === 0) await client.query("UPDATE reconciliations SET status = 'resolved', completed_at = now() WHERE id = $1", [reconciliationBreak.reconciliation_id])
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'reconciliation_break.resolved', objectType: 'reconciliation_break', objectId: id, objectVersion: nextVersion, reason: body.resolutionNote, source: 'reconciliation', correlationId, afterState: body })
      await addOutboxEvent(client, { organizationId: context.organizationId, aggregateType: 'reconciliation_break', aggregateId: id, aggregateVersion: nextVersion, eventType: 'reconciliation.break_resolved.v1', payload: { breakId: id, reconciliationId: reconciliationBreak.reconciliation_id, resolutionType: body.resolutionType }, correlationId })
      return { id, status: 'resolved', version: nextVersion, correlationId }
    })
    return sendData(reply, request, result)
  })
}
