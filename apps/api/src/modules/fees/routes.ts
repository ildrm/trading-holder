import { randomUUID } from 'node:crypto'
import { Decimal } from 'decimal.js'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Database } from '../../database/client.js'
import { AppError, assertFound } from '../../shared/errors.js'
import { calculateManagementFee, decimal, quantize } from '../../shared/finance.js'
import { parseBody, parseParams, parseQuery, sendData } from '../../shared/http.js'
import { addOutboxEvent, recordAudit } from '../audit/service.js'
import type { AuthService } from '../auth/service.js'
import { executeIdempotent } from '../idempotency/service.js'
import { postJournal } from '../ledger/service.js'

const uuid = z.string().uuid()
const decimalString = z.string().regex(/^\d+(?:\.\d+)?$/)

function requireKey(request: FastifyRequest): string {
  const value = request.headers['idempotency-key']
  if (typeof value !== 'string') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required')
  return value
}

export async function registerFeeRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/fee-rules', { preHandler: [auth.authenticate, auth.requireCapability('fee.read')] }, async (request, reply) => {
    const query = parseQuery(z.object({ portfolioId: uuid.optional() }), request)
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT fr.*, p.name AS portfolio_name FROM fee_rules fr JOIN portfolios p ON p.id = fr.portfolio_id
       WHERE ($1::uuid IS NULL OR fr.portfolio_id = $1) ORDER BY fr.effective_from DESC, fr.version DESC`,
      [query.portfolioId ?? null],
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/fee-rules', { preHandler: [auth.authenticate, auth.requireCapability('fee.rule.create')] }, async (request, reply) => {
    const body = parseBody(z.object({
      portfolioId: uuid,
      name: z.string().trim().min(2).max(160),
      feeType: z.enum(['management', 'performance', 'subscription', 'redemption', 'custody', 'administration', 'fixed']),
      basis: z.string().min(2).max(80),
      rate: decimalString,
      hurdleRate: decimalString.optional(),
      highWaterMarkEnabled: z.boolean().default(false),
      crystallizationFrequency: z.string().max(40).optional(),
      minimumAmount: decimalString.optional(),
      maximumAmount: decimalString.optional(),
      effectiveFrom: z.string().date(),
      effectiveTo: z.string().date().optional(),
      configuration: z.record(z.string(), z.unknown()).default({}),
    }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'fee_rule.create',
      requestBody: body,
      execute: async () => {
        const versionResult = await client.query<{ version: number }>('SELECT COALESCE(max(version), 0)::integer + 1 AS version FROM fee_rules WHERE portfolio_id = $1 AND name = $2', [body.portfolioId, body.name])
        const version = versionResult.rows[0]!.version
        const created = await client.query<{ id: string }>(
          `INSERT INTO fee_rules (
             organization_id, portfolio_id, name, fee_type, basis, rate, hurdle_rate,
             high_water_mark_enabled, crystallization_frequency, minimum_amount, maximum_amount,
             effective_from, effective_to, configuration, status, version, created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, 'draft', $15, $16)
           RETURNING id`,
          [context.organizationId, body.portfolioId, body.name, body.feeType, body.basis, body.rate, body.hurdleRate ?? null, body.highWaterMarkEnabled, body.crystallizationFrequency ?? null, body.minimumAmount ?? null, body.maximumAmount ?? null, body.effectiveFrom, body.effectiveTo ?? null, JSON.stringify(body.configuration), version, context.userId],
        )
        const ruleId = created.rows[0]!.id
        await client.query(
          `INSERT INTO approvals (organization_id, object_type, object_id, object_version, stage, maker_id, policy_version, checklist)
           VALUES ($1, 'fee_rule', $2, $3, 1, $4, 'fee-rule-policy-v1', $5::jsonb)`,
          [context.organizationId, ruleId, version, context.userId, JSON.stringify([{ code: 'effective_dates', status: 'pending' }, { code: 'rate_and_basis', status: 'pending' }])],
        )
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'fee_rule.created', objectType: 'fee_rule', objectId: ruleId, objectVersion: version, source: 'fees', correlationId, afterState: body })
        return { status: 201, body: { id: ruleId, status: 'draft', version, correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/fee-rules/:id/approve', { preHandler: [auth.authenticate, auth.requireCapability('fee.rule.approve')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ decisionNote: z.string().trim().min(8).max(500) }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const current = await client.query<{ version: number; created_by: string; portfolio_id: string; name: string }>('SELECT version, created_by, portfolio_id, name FROM fee_rules WHERE id = $1 FOR UPDATE', [id])
      const rule = assertFound(current.rows[0], 'Fee rule')
      if (rule.created_by === context.userId) throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The rule creator cannot approve the same version')
      await client.query("UPDATE fee_rules SET status = 'superseded' WHERE portfolio_id = $1 AND name = $2 AND status = 'active'", [rule.portfolio_id, rule.name])
      await client.query("UPDATE fee_rules SET status = 'active', approved_by = $2 WHERE id = $1", [id, context.userId])
      await client.query("UPDATE approvals SET checker_id = $2, decision = 'approved', decision_note = $3, decided_at = now() WHERE object_type = 'fee_rule' AND object_id = $1 AND decision = 'pending'", [id, context.userId, body.decisionNote])
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'fee_rule.approved', objectType: 'fee_rule', objectId: id, objectVersion: rule.version, reason: body.decisionNote, source: 'fees', correlationId })
      return { id, status: 'active', version: rule.version, correlationId }
    })
    return sendData(reply, request, result)
  })

  app.get('/api/v1/fee-accruals', { preHandler: [auth.authenticate, auth.requireCapability('fee.read')] }, async (request, reply) => {
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT fa.*, fr.name AS rule_name, fr.fee_type, p.name AS portfolio_name
       FROM fee_accruals fa JOIN fee_rules fr ON fr.id = fa.fee_rule_id JOIN portfolios p ON p.id = fa.portfolio_id
       ORDER BY fa.period_end DESC, fa.created_at DESC LIMIT 200`,
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/fee-rules/:id/accrue', { preHandler: [auth.authenticate, auth.requireCapability('fee.calculate')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ periodStart: z.string().date(), periodEnd: z.string().date() }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'fee.accrue',
      requestBody: { id, ...body },
      execute: async () => {
        const ruleResult = await client.query<{
          id: string
          portfolio_id: string
          fee_type: string
          rate: string
          hurdle_rate: string | null
          high_water_mark_enabled: boolean
          minimum_amount: string | null
          maximum_amount: string | null
          configuration: Record<string, unknown>
          created_by: string
        }>('SELECT * FROM fee_rules WHERE id = $1 AND status = \'active\' FOR SHARE', [id])
        const rule = assertFound(ruleResult.rows[0], 'Active fee rule')
        const snapshotResult = await client.query<{ id: string; nav: string; currency: string; nav_date: string }>(
          `SELECT id, nav::text, currency, nav_date::text FROM nav_snapshots
           WHERE portfolio_id = $1 AND is_final = true AND nav_date <= $2
           ORDER BY nav_date DESC LIMIT 1`,
          [rule.portfolio_id, body.periodEnd],
        )
        const snapshot = assertFound(snapshotResult.rows[0], 'Final NAV snapshot')
        const start = new Date(`${body.periodStart}T00:00:00Z`)
        const end = new Date(`${body.periodEnd}T00:00:00Z`)
        const days = Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1
        if (days <= 0) throw new AppError(400, 'INVALID_PERIOD', 'Period end must be on or after period start')
        let feeAmount: string
        let calculation: Record<string, unknown>
        if (rule.fee_type === 'management' || rule.fee_type === 'custody' || rule.fee_type === 'administration') {
          const configuredBasis = Number(rule.configuration.dayCountBasis ?? 365)
          const dayCountBasis = configuredBasis === 360 || configuredBasis === 366 ? configuredBasis : 365
          feeAmount = calculateManagementFee({
            basisAmount: snapshot.nav,
            annualRate: rule.rate,
            days,
            dayCountBasis,
            ...(rule.minimum_amount ? { minimumAmount: rule.minimum_amount } : {}),
            ...(rule.maximum_amount ? { maximumAmount: rule.maximum_amount } : {}),
          })
          calculation = { method: 'annual_rate_day_count', navSnapshotId: snapshot.id, basisAmount: snapshot.nav, annualRate: rule.rate, days, dayCountBasis, feeAmount }
        } else if (rule.fee_type === 'performance') {
          const hwmResult = await client.query<{ value: string }>(
            `SELECT value::text FROM high_water_marks WHERE portfolio_id = $1 AND investor_account_id IS NULL
             ORDER BY effective_date DESC, version DESC LIMIT 1`,
            [rule.portfolio_id],
          )
          const hwm = decimal(hwmResult.rows[0]?.value ?? '0')
          const hurdle = decimal(rule.hurdle_rate ?? '0')
          const eligibleGain = Decimal.max(0, decimal(snapshot.nav).minus(hwm).minus(hwm.times(hurdle)))
          feeAmount = quantize(eligibleGain.times(rule.rate), 2)
          calculation = { method: 'portfolio_hwm', navSnapshotId: snapshot.id, basisAmount: snapshot.nav, highWaterMark: hwm.toFixed(), hurdleRate: hurdle.toFixed(), eligibleGain: eligibleGain.toFixed(), rate: rule.rate, feeAmount }
        } else {
          throw new AppError(422, 'UNSUPPORTED_ACCRUAL_TYPE', `${rule.fee_type} is charged through its transaction workflow`)
        }
        const accrualResult = await client.query<{ id: string }>(
          `INSERT INTO fee_accruals (
             organization_id, fee_rule_id, portfolio_id, period_start, period_end, basis_amount,
             fee_amount, currency, status, calculation, created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'calculated', $9::jsonb, $10) RETURNING id`,
          [context.organizationId, rule.id, rule.portfolio_id, body.periodStart, body.periodEnd, snapshot.nav, feeAmount, snapshot.currency, JSON.stringify(calculation), context.userId],
        )
        const accrualId = accrualResult.rows[0]!.id
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'fee.calculated', objectType: 'fee_accrual', objectId: accrualId, objectVersion: 1, source: 'fees', correlationId, afterState: calculation })
        return { status: 201, body: { id: accrualId, status: 'calculated', currency: snapshot.currency, basisAmount: snapshot.nav, feeAmount, calculation, correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/fee-accruals/:id/post', { preHandler: [auth.authenticate, auth.requireCapability('fee.post')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ decisionNote: z.string().trim().min(8).max(500) }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'fee.post',
      requestBody: { id, ...body },
      execute: async () => {
        const accrualResult = await client.query<{
          id: string
          portfolio_id: string
          fee_amount: string
          currency: string
          status: string
          created_by: string
          period_end: string
          fee_rule_id: string
        }>('SELECT * FROM fee_accruals WHERE id = $1 FOR UPDATE', [id])
        const accrual = assertFound(accrualResult.rows[0], 'Fee accrual')
        if (accrual.status !== 'calculated') throw new AppError(409, 'INVALID_STATE', `Fee cannot be posted from ${accrual.status}`)
        if (accrual.created_by === context.userId) throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The fee calculator cannot post the same accrual')
        const accounts = await client.query<{ id: string; code: string }>("SELECT id, code FROM ledger_accounts WHERE portfolio_id = $1 AND code IN ('MANAGEMENT_FEE_EXPENSE', 'FEE_PAYABLE')", [accrual.portfolio_id])
        const byCode = new Map(accounts.rows.map((account) => [account.code, account.id]))
        const expense = byCode.get('MANAGEMENT_FEE_EXPENSE')
        const payable = byCode.get('FEE_PAYABLE')
        if (!expense || !payable) throw new AppError(422, 'LEDGER_CONFIGURATION_MISSING', 'Required fee ledger accounts are not configured')
        const journal = await postJournal(client, {
          organizationId: context.organizationId,
          actorId: context.userId,
          portfolioId: accrual.portfolio_id,
          reference: `FEE-${id.slice(0, 8)}-${accrual.period_end}`,
          journalType: 'fee_accrual',
          sourceModule: 'fees',
          description: `Fee accrual through ${accrual.period_end}`,
          occurredAt: new Date().toISOString(),
          effectiveAt: `${accrual.period_end}T23:59:59.999Z`,
          idempotencyKey: key,
          calculationVersion: accrual.fee_rule_id,
          reason: body.decisionNote,
          lines: [
            { ledgerAccountId: expense, debit: accrual.fee_amount, credit: '0', currency: accrual.currency },
            { ledgerAccountId: payable, debit: '0', credit: accrual.fee_amount, currency: accrual.currency },
          ],
        })
        await client.query("UPDATE fee_accruals SET status = 'posted', journal_id = $2, approved_by = $3 WHERE id = $1", [id, journal.id, context.userId])
        await addOutboxEvent(client, { organizationId: context.organizationId, aggregateType: 'fee_accrual', aggregateId: id, aggregateVersion: 2, eventType: 'fee.posted.v1', payload: { feeAccrualId: id, journalId: journal.id }, correlationId: journal.correlationId })
        return { status: 200, body: { id, status: 'posted', journalId: journal.id, correlationId: journal.correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })
}
