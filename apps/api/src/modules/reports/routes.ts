import { createHash, randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { Decimal } from 'decimal.js'
import { z } from 'zod'
import type { Database } from '../../database/client.js'
import { AppError, assertFound } from '../../shared/errors.js'
import { parseBody, parseParams, sendData } from '../../shared/http.js'
import { addOutboxEvent, recordAudit } from '../audit/service.js'
import type { AuthService } from '../auth/service.js'
import { executeIdempotent } from '../idempotency/service.js'

const uuid = z.string().uuid()

function requireKey(request: FastifyRequest): string {
  const value = request.headers['idempotency-key']
  if (typeof value !== 'string') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required')
  return value
}

export async function registerReportRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/statements', { preHandler: [auth.authenticate, auth.requireCapability('report.read')] }, async (request, reply) => {
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT s.id, s.investor_id, i.display_name AS investor_name, s.investor_account_id,
              s.period_start, s.period_end, s.locale, s.currency, s.status, s.generated_at,
              s.published_at, s.version, s.created_at
       FROM statements s JOIN investors i ON i.id = s.investor_id
       ORDER BY s.period_end DESC, s.created_at DESC LIMIT 200`,
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/statements', { preHandler: [auth.authenticate, auth.requireCapability('report.generate')] }, async (request, reply) => {
    const body = parseBody(z.object({
      investorId: uuid,
      investorAccountId: uuid,
      periodStart: z.string().date(),
      periodEnd: z.string().date(),
      locale: z.enum(['en', 'fa', 'ar', 'tr', 'ru', 'zh-CN', 'fr', 'de', 'es', 'it']),
      currency: z.string().regex(/^[A-Z]{3}$/),
    }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'statement.generate',
      requestBody: body,
      execute: async () => {
        const accountResult = await client.query<{ reference: string; portfolio_id: string; investor_reference: string; investor_name: string; portfolio_name: string }>(
          `SELECT ia.reference, ia.portfolio_id, i.reference AS investor_reference,
                  i.display_name AS investor_name, p.name AS portfolio_name
           FROM investor_accounts ia JOIN investors i ON i.id = ia.investor_id JOIN portfolios p ON p.id = ia.portfolio_id
           WHERE ia.id = $1 AND ia.investor_id = $2`,
          [body.investorAccountId, body.investorId],
        )
        const account = assertFound(accountResult.rows[0], 'Investor account')
        const navResult = await client.query<{ nav_date: string; nav_per_unit: string; calculation_hash: string }>(
          `SELECT nav_date::text, nav_per_unit::text, calculation_hash FROM nav_snapshots
           WHERE portfolio_id = $1 AND is_final = true AND nav_date <= $2 AND nav_per_unit IS NOT NULL
           ORDER BY nav_date DESC LIMIT 1`,
          [account.portfolio_id, body.periodEnd],
        )
        const closingNav = assertFound(navResult.rows[0], 'Final closing NAV')
        const units = await client.query<{ units: string }>(
          `SELECT COALESCE(sum(units), 0)::text AS units FROM unit_movements
           WHERE investor_account_id = $1 AND effective_at <= ($2::date + interval '1 day')`,
          [body.investorAccountId, body.periodEnd],
        )
        const movements = await client.query(
          `SELECT reference, movement_type, requested_amount, net_amount, currency, state,
                  requested_at, effective_at, settled_at
           FROM cash_movements WHERE investor_account_id = $1
             AND COALESCE(effective_at, requested_at, created_at) >= $2::date
             AND COALESCE(effective_at, requested_at, created_at) < ($3::date + interval '1 day')
           ORDER BY COALESCE(effective_at, requested_at, created_at), id`,
          [body.investorAccountId, body.periodStart, body.periodEnd],
        )
        const fees = await client.query(
          `SELECT fr.name, fr.fee_type, fa.fee_amount, fa.currency, fa.period_start, fa.period_end, fa.status
           FROM fee_accruals fa JOIN fee_rules fr ON fr.id = fa.fee_rule_id
           WHERE (fa.investor_account_id = $1 OR (fa.investor_account_id IS NULL AND fa.portfolio_id = $2))
             AND fa.period_end >= $3 AND fa.period_start <= $4 ORDER BY fa.period_end`,
          [body.investorAccountId, account.portfolio_id, body.periodStart, body.periodEnd],
        )
        const statementSnapshot = {
          schemaVersion: 'statement.v1',
          generatedAt: new Date().toISOString(),
          period: { start: body.periodStart, end: body.periodEnd },
          investor: { id: body.investorId, reference: account.investor_reference, name: account.investor_name },
          account: { id: body.investorAccountId, reference: account.reference, portfolioId: account.portfolio_id, portfolioName: account.portfolio_name },
          closing: {
            navDate: closingNav.nav_date,
            navPerUnit: closingNav.nav_per_unit,
            units: units.rows[0]!.units,
            value: new Decimal(units.rows[0]!.units).times(closingNav.nav_per_unit).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2),
            currency: body.currency,
            navCalculationHash: closingNav.calculation_hash,
          },
          cashMovements: movements.rows,
          fees: fees.rows,
        }
        const snapshotHash = createHash('sha256').update(JSON.stringify(statementSnapshot)).digest('hex')
        const created = await client.query<{ id: string; version: number }>(
          `INSERT INTO statements (
             organization_id, investor_id, investor_account_id, period_start, period_end,
             locale, currency, status, snapshot, generated_at, created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'review', $8::jsonb, now(), $9)
           RETURNING id, version`,
          [context.organizationId, body.investorId, body.investorAccountId, body.periodStart, body.periodEnd, body.locale, body.currency, JSON.stringify({ ...statementSnapshot, snapshotHash }), context.userId],
        )
        const statement = created.rows[0]!
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'statement.generated', objectType: 'statement', objectId: statement.id, objectVersion: statement.version, source: 'reporting', correlationId, afterState: { snapshotHash, period: statementSnapshot.period } })
        return { status: 201, body: { id: statement.id, status: 'review', version: statement.version, snapshotHash, correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/statements/:id/publish', { preHandler: [auth.authenticate, auth.requireCapability('report.publish')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive(), decisionNote: z.string().trim().min(8).max(500) }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const current = await client.query<{ status: string; version: number; created_by: string }>('SELECT status, version, created_by FROM statements WHERE id = $1 FOR UPDATE', [id])
      const statement = assertFound(current.rows[0], 'Statement')
      if (statement.version !== body.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The statement changed and must be reviewed again')
      if (statement.status !== 'review') throw new AppError(409, 'INVALID_STATE', `Statement cannot be published from ${statement.status}`)
      if (statement.created_by === context.userId) throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The statement generator cannot publish the same version')
      const nextVersion = statement.version + 1
      await client.query("UPDATE statements SET status = 'published', published_at = now(), published_by = $2, version = $3 WHERE id = $1", [id, context.userId, nextVersion])
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'statement.published', objectType: 'statement', objectId: id, objectVersion: nextVersion, reason: body.decisionNote, source: 'reporting', correlationId })
      await addOutboxEvent(client, { organizationId: context.organizationId, aggregateType: 'statement', aggregateId: id, aggregateVersion: nextVersion, eventType: 'statement.published.v1', payload: { statementId: id }, correlationId })
      return { id, status: 'published', version: nextVersion, correlationId }
    })
    return sendData(reply, request, result)
  })

  app.get('/api/v1/statements/:id/download', { preHandler: [auth.authenticate, auth.requireCapability('report.read')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const context = request.auth!
    const statement = await database.withAccess(context, async (client) => {
      const result = await client.query<{ status: string; snapshot: unknown; period_start: string; period_end: string }>('SELECT status, snapshot, period_start::text, period_end::text FROM statements WHERE id = $1', [id])
      return assertFound(result.rows[0], 'Statement')
    })
    if (statement.status !== 'published') throw new AppError(409, 'STATEMENT_NOT_PUBLISHED', 'Only a published statement can be downloaded')
    reply.header('Content-Type', 'application/json; charset=utf-8')
    reply.header('Content-Disposition', `attachment; filename="statement-${statement.period_start}-${statement.period_end}.json"`)
    return reply.send(JSON.stringify(statement.snapshot, null, 2))
  })
}
