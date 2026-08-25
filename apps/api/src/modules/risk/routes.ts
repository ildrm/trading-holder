import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { Decimal } from 'decimal.js'
import { z } from 'zod'
import type { Database } from '../../database/client.js'
import { AppError, assertFound } from '../../shared/errors.js'
import { parseBody, parseParams, parseQuery, sendData } from '../../shared/http.js'
import { addOutboxEvent, recordAudit } from '../audit/service.js'
import type { AuthService } from '../auth/service.js'
import { executeIdempotent } from '../idempotency/service.js'

const uuid = z.string().uuid()
const metricSchema = z.enum(['exposure_percent', 'available_cash_percent', 'daily_loss_percent', 'stale_price_count', 'critical_break_count'])

function requireKey(request: FastifyRequest): string {
  const value = request.headers['idempotency-key']
  if (typeof value !== 'string') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required')
  return value
}

function breached(value: Decimal, comparison: string, threshold: Decimal): boolean {
  if (comparison === 'gt') return value.gt(threshold)
  if (comparison === 'gte') return value.gte(threshold)
  if (comparison === 'lt') return value.lt(threshold)
  return value.lte(threshold)
}

export async function registerRiskRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/risk/limits', { preHandler: [auth.authenticate, auth.requireCapability('risk.read')] }, async (request, reply) => {
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT rl.*, p.name AS portfolio_name, creator.display_name AS created_by_name,
              approver.display_name AS approved_by_name
       FROM risk_limits rl LEFT JOIN portfolios p ON p.id = rl.portfolio_id
       LEFT JOIN users creator ON creator.id = rl.created_by LEFT JOIN users approver ON approver.id = rl.approved_by
       ORDER BY rl.created_at DESC`,
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/risk/limits', { preHandler: [auth.authenticate, auth.requireCapability('risk.manage')] }, async (request, reply) => {
    const body = parseBody(z.object({ portfolioId: uuid.optional(), code: z.string().trim().min(2).max(80), name: z.string().trim().min(2).max(160), metric: metricSchema, comparison: z.enum(['gt', 'gte', 'lt', 'lte']), threshold: z.string().regex(/^-?\d+(?:\.\d+)?$/), severity: z.enum(['warning', 'critical']) }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId, key, command: 'risk.limit.create', requestBody: body,
      execute: async () => {
        const created = await client.query<{ id: string; version: number }>(
          `INSERT INTO risk_limits (organization_id, portfolio_id, code, name, metric, comparison, threshold, severity, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, version`,
          [context.organizationId, body.portfolioId ?? null, body.code, body.name, body.metric, body.comparison, body.threshold, body.severity, context.userId],
        )
        const limit = created.rows[0]!
        await client.query("INSERT INTO approvals (organization_id, object_type, object_id, object_version, stage, maker_id, policy_version) VALUES ($1, 'risk_limit', $2, $3, 1, $4, 'risk-policy-v1')", [context.organizationId, limit.id, limit.version, context.userId])
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'risk_limit.created', objectType: 'risk_limit', objectId: limit.id, objectVersion: limit.version, source: 'risk', correlationId, afterState: body })
        return { status: 201, body: { id: limit.id, status: 'draft', version: limit.version, correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/risk/limits/:id/approve', { preHandler: [auth.authenticate, auth.requireCapability('risk.approve')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive(), decisionNote: z.string().trim().min(8).max(500) }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const current = await client.query<{ version: number; status: string; created_by: string }>('SELECT version, status, created_by FROM risk_limits WHERE id = $1 FOR UPDATE', [id])
      const limit = assertFound(current.rows[0], 'Risk limit')
      if (limit.version !== body.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The risk limit changed and must be reviewed again')
      if (limit.status !== 'draft') throw new AppError(409, 'INVALID_STATE', `Risk limit cannot be approved from ${limit.status}`)
      if (limit.created_by === context.userId) throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The risk-limit maker cannot approve it')
      const approval = await client.query<{ id: string }>("SELECT id FROM approvals WHERE object_type = 'risk_limit' AND object_id = $1 AND decision = 'pending' FOR UPDATE", [id])
      const approvalId = assertFound(approval.rows[0], 'Pending approval').id
      await client.query("UPDATE approvals SET checker_id = $2, decision = 'approved', reason_code = 'policy_review', decision_note = $3, decided_at = now() WHERE id = $1", [approvalId, context.userId, body.decisionNote])
      const nextVersion = limit.version + 1
      await client.query("UPDATE risk_limits SET status = 'active', approved_by = $2, version = $3 WHERE id = $1", [id, context.userId, nextVersion])
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'risk_limit.approved', objectType: 'risk_limit', objectId: id, objectVersion: nextVersion, reason: body.decisionNote, source: 'risk', correlationId })
      return { id, status: 'active', version: nextVersion, correlationId }
    })
    return sendData(reply, request, result)
  })

  app.post('/api/v1/risk/evaluations', { preHandler: [auth.authenticate, auth.requireCapability('risk.evaluate')] }, async (request, reply) => {
    const body = parseBody(z.object({ asOf: z.string().datetime() }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId, key, command: 'risk.evaluate', requestBody: body,
      execute: async () => {
        const limits = await client.query<{ id: string; portfolio_id: string | null; metric: string; comparison: string; threshold: string; severity: 'warning' | 'critical' }>("SELECT id, portfolio_id, metric, comparison, threshold::text, severity FROM risk_limits WHERE status = 'active'")
        const created: string[] = []
        for (const limit of limits.rows) {
          let observed = new Decimal(0)
          if (['exposure_percent', 'available_cash_percent', 'daily_loss_percent'].includes(limit.metric)) {
            if (!limit.portfolio_id) throw new AppError(422, 'PORTFOLIO_SCOPE_REQUIRED', `Metric ${limit.metric} requires a portfolio`)
            const metric = await client.query<{ nav: string; pnl_percent: string; available_cash: string; exposure_percent: string }>(
              'SELECT nav::text, pnl_percent::text, available_cash::text, exposure_percent::text FROM portfolio_daily_metrics WHERE portfolio_id = $1 ORDER BY metric_date DESC LIMIT 1',
              [limit.portfolio_id],
            )
            const value = assertFound(metric.rows[0], 'Portfolio metric')
            if (limit.metric === 'exposure_percent') observed = new Decimal(value.exposure_percent)
            else if (limit.metric === 'daily_loss_percent') observed = new Decimal(value.pnl_percent)
            else observed = new Decimal(value.nav).isZero() ? new Decimal(0) : new Decimal(value.available_cash).div(value.nav).times(100)
          } else if (limit.metric === 'critical_break_count') {
            const count = await client.query<{ value: string }>("SELECT count(*)::text AS value FROM reconciliation_breaks rb JOIN reconciliations r ON r.id = rb.reconciliation_id WHERE rb.severity = 'critical' AND rb.status <> 'resolved' AND ($1::uuid IS NULL OR r.portfolio_id = $1)", [limit.portfolio_id])
            observed = new Decimal(count.rows[0]!.value)
          } else {
            const count = await client.query<{ value: string }>("SELECT count(*)::text AS value FROM price_observations WHERE quality_status IN ('stale', 'invalid') AND approval_status = 'approved'")
            observed = new Decimal(count.rows[0]!.value)
          }
          const threshold = new Decimal(limit.threshold)
          if (!breached(observed, limit.comparison, threshold)) continue
          const existing = await client.query<{ id: string }>("SELECT id FROM risk_breaches WHERE risk_limit_id = $1 AND status IN ('open', 'acknowledged') LIMIT 1", [limit.id])
          if (existing.rows[0]) continue
          const breach = await client.query<{ id: string }>(
            `INSERT INTO risk_breaches (organization_id, risk_limit_id, portfolio_id, observed_value, threshold, severity, evidence, observed_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8) RETURNING id`,
            [context.organizationId, limit.id, limit.portfolio_id, observed.toFixed(), threshold.toFixed(), limit.severity, JSON.stringify({ metric: limit.metric, comparison: limit.comparison, evaluatedAt: body.asOf }), body.asOf],
          )
          created.push(breach.rows[0]!.id)
          const correlationId = randomUUID()
          await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'risk_breach.opened', objectType: 'risk_breach', objectId: breach.rows[0]!.id, source: 'risk', correlationId, afterState: { riskLimitId: limit.id, observedValue: observed.toFixed(), threshold: threshold.toFixed() } })
          await addOutboxEvent(client, { organizationId: context.organizationId, aggregateType: 'risk_breach', aggregateId: breach.rows[0]!.id, aggregateVersion: 1, eventType: 'risk_breach.opened.v1', payload: { riskBreachId: breach.rows[0]!.id, severity: limit.severity }, correlationId })
        }
        return { status: 200, body: { evaluatedLimits: limits.rowCount, createdBreaches: created } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.get('/api/v1/risk/breaches', { preHandler: [auth.authenticate, auth.requireCapability('risk.read')] }, async (request, reply) => {
    const query = parseQuery(z.object({ status: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }), request)
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT rb.*, rl.code AS limit_code, rl.name AS limit_name, rl.metric, p.name AS portfolio_name
       FROM risk_breaches rb JOIN risk_limits rl ON rl.id = rb.risk_limit_id LEFT JOIN portfolios p ON p.id = rb.portfolio_id
       WHERE ($1::text IS NULL OR rb.status = $1) ORDER BY rb.observed_at DESC LIMIT $2`, [query.status ?? null, query.limit],
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/risk/breaches/:id/resolve', { preHandler: [auth.authenticate, auth.requireCapability('risk.resolve')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive(), resolutionNote: z.string().trim().min(12).max(1000), disposition: z.enum(['resolved', 'dismissed']) }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const current = await client.query<{ status: string; version: number }>('SELECT status, version FROM risk_breaches WHERE id = $1 FOR UPDATE', [id])
      const breach = assertFound(current.rows[0], 'Risk breach')
      if (breach.version !== body.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The breach changed and must be reviewed again')
      if (!['open', 'acknowledged'].includes(breach.status)) throw new AppError(409, 'INVALID_STATE', `Breach cannot be resolved from ${breach.status}`)
      const nextVersion = breach.version + 1
      await client.query('UPDATE risk_breaches SET status = $2, resolution_note = $3, resolved_by = $4, resolved_at = now(), version = $5 WHERE id = $1', [id, body.disposition, body.resolutionNote, context.userId, nextVersion])
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: `risk_breach.${body.disposition}`, objectType: 'risk_breach', objectId: id, objectVersion: nextVersion, reason: body.resolutionNote, source: 'risk', correlationId })
      return { id, status: body.disposition, version: nextVersion, correlationId }
    })
    return sendData(reply, request, result)
  })

  app.get('/api/v1/compliance/cases', { preHandler: [auth.authenticate, auth.requireCapability('compliance.read')] }, async (request, reply) => {
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      'SELECT cc.*, i.display_name AS investor_name FROM compliance_cases cc LEFT JOIN investors i ON i.id = cc.investor_id ORDER BY cc.created_at DESC LIMIT 200',
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/compliance/cases', { preHandler: [auth.authenticate, auth.requireCapability('compliance.manage')] }, async (request, reply) => {
    const body = parseBody(z.object({ investorId: uuid.optional(), reference: z.string().trim().min(3).max(100), caseType: z.enum(['kyc_review', 'screening_alert', 'source_of_funds', 'transaction_review', 'other']), severity: z.enum(['information', 'warning', 'critical']), summary: z.string().trim().min(12).max(2000), evidence: z.record(z.string(), z.unknown()).default({}) }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const created = await client.query<{ id: string; version: number }>('INSERT INTO compliance_cases (organization_id, investor_id, reference, case_type, severity, summary, evidence, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8) RETURNING id, version', [context.organizationId, body.investorId ?? null, body.reference, body.caseType, body.severity, body.summary, JSON.stringify(body.evidence), context.userId])
      const item = created.rows[0]!
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'compliance_case.created', objectType: 'compliance_case', objectId: item.id, objectVersion: item.version, source: 'compliance', correlationId, afterState: body })
      return { id: item.id, status: 'open', version: item.version, correlationId }
    })
    return sendData(reply, request, result, 201)
  })
}
