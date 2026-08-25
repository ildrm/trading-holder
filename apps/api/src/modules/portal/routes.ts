import { randomUUID } from 'node:crypto'
import { Decimal } from 'decimal.js'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Database } from '../../database/client.js'
import { AppError, assertFound } from '../../shared/errors.js'
import { decimal, quantize } from '../../shared/finance.js'
import { parseBody, sendData } from '../../shared/http.js'
import { addOutboxEvent, recordAudit } from '../audit/service.js'
import type { AuthService } from '../auth/service.js'
import { executeIdempotent } from '../idempotency/service.js'
import { createWithdrawal, submitWithdrawal } from '../withdrawals/service.js'

const uuid = z.string().uuid()
const amount = z.string().regex(/^\d+(?:\.\d+)?$/)

function requireKey(request: FastifyRequest): string {
  const value = request.headers['idempotency-key']
  if (typeof value !== 'string') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required')
  return value
}

export async function registerPortalRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/investor-portal/summary', { preHandler: [auth.authenticate, auth.requireCapability('portal.read')] }, async (request, reply) => {
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const investor = assertFound((await client.query<{ id: string; reference: string; displayName: string; kycStatus: string; screeningStatus: string }>(
        `SELECT i.id, i.reference, i.display_name AS "displayName", i.kyc_status AS "kycStatus",
                i.screening_status AS "screeningStatus"
         FROM investor_user_access access
         JOIN investors i ON i.id = access.investor_id
         WHERE access.user_id = $1 AND access.status = 'active'
         ORDER BY access.created_at LIMIT 1`,
        [context.userId],
      )).rows[0], 'Investor portal access')
      const accounts = await client.query<{
        id: string
        reference: string
        accountingModel: string
        seriesCode: string | null
        currency: string
        portfolioId: string
        portfolioName: string
        currentUnits: string
        navPerUnit: string | null
        navDate: string | null
        currentValue: string
        totalDeposited: string
        totalWithdrawn: string
        totalFees: string
      }>(
        `SELECT ia.id, ia.reference, ia.accounting_model AS "accountingModel",
                ia.series_code AS "seriesCode", ia.base_currency AS currency,
                p.id AS "portfolioId", p.name AS "portfolioName",
                COALESCE(units.current_units, 0)::text AS "currentUnits",
                nav.nav_per_unit::text AS "navPerUnit", nav.nav_date::text AS "navDate",
                CASE WHEN ia.accounting_model = 'pooled'
                     THEN (COALESCE(units.current_units, 0) * COALESCE(nav.nav_per_unit, 0))::text
                     ELSE COALESCE(position_value.value, 0)::text END AS "currentValue",
                COALESCE(NULLIF(flows.total_deposited, 0), units.invested_capital, 0)::text AS "totalDeposited",
                COALESCE(flows.total_withdrawn, 0)::text AS "totalWithdrawn",
                COALESCE(fees.total_fees, 0)::text AS "totalFees"
         FROM investor_accounts ia
         JOIN portfolios p ON p.id = ia.portfolio_id
         LEFT JOIN LATERAL (
           SELECT sum(current_units) AS current_units,
                  sum(original_units * issue_nav_per_unit) AS invested_capital FROM unit_lots
           WHERE investor_account_id = ia.id AND current_units > 0
         ) units ON true
         LEFT JOIN LATERAL (
           SELECT nav_date, nav_per_unit FROM nav_snapshots
           WHERE portfolio_id = ia.portfolio_id AND is_final = true AND nav_per_unit IS NOT NULL
           ORDER BY nav_date DESC, finalized_at DESC LIMIT 1
         ) nav ON true
         LEFT JOIN LATERAL (
           SELECT sum(quantity * average_cost) AS value FROM positions
           WHERE investor_account_id = ia.id
         ) position_value ON true
         LEFT JOIN LATERAL (
           SELECT sum(CASE WHEN movement_type IN ('deposit', 'subscription') AND state = 'completed'
                           THEN COALESCE(net_amount, requested_amount) ELSE 0 END) AS total_deposited,
                  sum(CASE WHEN movement_type IN ('withdrawal', 'redemption') AND state = 'completed'
                           THEN COALESCE(net_amount, requested_amount) ELSE 0 END) AS total_withdrawn
           FROM cash_movements WHERE investor_account_id = ia.id
         ) flows ON true
         LEFT JOIN LATERAL (
           SELECT sum(fee_amount) AS total_fees FROM fee_accruals
           WHERE investor_account_id = ia.id AND status IN ('approved', 'posted')
         ) fees ON true
         WHERE ia.investor_id = $1 AND ia.status = 'active'
         ORDER BY p.name, ia.reference`,
        [investor.id],
      )
      const totals = new Map<string, { currentValue: Decimal; deposited: Decimal; withdrawn: Decimal; fees: Decimal }>()
      for (const account of accounts.rows) {
        const current = totals.get(account.currency) ?? { currentValue: new Decimal(0), deposited: new Decimal(0), withdrawn: new Decimal(0), fees: new Decimal(0) }
        current.currentValue = current.currentValue.plus(account.currentValue)
        current.deposited = current.deposited.plus(account.totalDeposited)
        current.withdrawn = current.withdrawn.plus(account.totalWithdrawn)
        current.fees = current.fees.plus(account.totalFees)
        totals.set(account.currency, current)
      }
      const totalsByCurrency = [...totals].map(([currency, total]) => {
        const profitLoss = total.currentValue.plus(total.withdrawn).minus(total.deposited)
        return {
          currency,
          currentValue: quantize(total.currentValue, 2),
          totalDeposited: quantize(total.deposited, 2),
          totalWithdrawn: quantize(total.withdrawn, 2),
          profitLoss: quantize(profitLoss, 2),
          netReturn: total.deposited.isZero() ? null : quantize(profitLoss.dividedBy(total.deposited), 12),
          totalFees: quantize(total.fees, 2),
        }
      })
      const bankDestinations = await client.query(
        `SELECT id, label, bank_name AS "bankName", currency, verification_status AS "verificationStatus"
         FROM bank_destinations WHERE investor_id = $1 ORDER BY created_at`,
        [investor.id],
      )
      return {
        investor,
        totalsByCurrency,
        accounts: accounts.rows,
        bankDestinations: bankDestinations.rows,
      }
    })
    return sendData(reply, request, result)
  })

  app.get('/api/v1/investor-portal/activity', { preHandler: [auth.authenticate, auth.requireCapability('portal.read')] }, async (request, reply) => {
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT cm.id, cm.reference, cm.movement_type AS "movementType", cm.state,
              cm.requested_amount AS "requestedAmount", cm.net_amount AS "netAmount",
              cm.currency, cm.requested_at AS "requestedAt", cm.effective_at AS "effectiveAt",
              p.name AS "portfolioName"
       FROM investor_user_access access
       JOIN investor_accounts ia ON ia.investor_id = access.investor_id
       JOIN cash_movements cm ON cm.investor_account_id = ia.id
       JOIN portfolios p ON p.id = ia.portfolio_id
       WHERE access.user_id = $1 AND access.status = 'active'
       ORDER BY COALESCE(cm.effective_at, cm.requested_at, cm.created_at) DESC LIMIT 200`,
      [context.userId],
    )).rows)
    return sendData(reply, request, rows)
  })

  app.get('/api/v1/investor-portal/statements', { preHandler: [auth.authenticate, auth.requireCapability('portal.read')] }, async (request, reply) => {
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT s.id, s.period_start AS "periodStart", s.period_end AS "periodEnd",
              s.locale, s.currency, s.published_at AS "publishedAt", s.version
       FROM investor_user_access access
       JOIN statements s ON s.investor_id = access.investor_id
       WHERE access.user_id = $1 AND access.status = 'active' AND s.status = 'published'
       ORDER BY s.period_end DESC, s.published_at DESC LIMIT 100`,
      [context.userId],
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/investor-portal/deposits', { preHandler: [auth.authenticate, auth.requireCapability('portal.deposit.request')] }, async (request, reply) => {
    const body = parseBody(z.object({ investorAccountId: uuid, requestedAmount: amount, currency: z.string().regex(/^[A-Z]{3}$/), expectedAt: z.string().datetime().optional() }), request)
    if (decimal(body.requestedAmount).lte(0)) throw new AppError(400, 'INVALID_AMOUNT', 'Deposit amount must be greater than zero')
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'portal.deposit.request',
      requestBody: body,
      execute: async () => {
        const account = assertFound((await client.query<{ id: string; portfolio_id: string; base_currency: string }>(
          `SELECT ia.id, ia.portfolio_id, ia.base_currency
           FROM investor_user_access access
           JOIN investor_accounts ia ON ia.investor_id = access.investor_id
           WHERE access.user_id = $1 AND access.status = 'active' AND ia.id = $2 AND ia.status = 'active'`,
          [context.userId, body.investorAccountId],
        )).rows[0], 'Investor account')
        if (account.base_currency !== body.currency) throw new AppError(422, 'CURRENCY_MISMATCH', 'The deposit currency must match the investor account currency')
        const reference = `PORTAL-DEP-${randomUUID().slice(0, 12).toUpperCase()}`
        const created = await client.query<{ id: string; version: number }>(
          `INSERT INTO cash_movements (
             organization_id, investor_account_id, portfolio_id, reference, movement_type,
             requested_amount, currency, state, requested_at, effective_at, created_by, metadata
           ) VALUES ($1, $2, $3, $4, 'deposit', $5, $6, 'submitted', now(), $7, $8, $9::jsonb)
           RETURNING id, version`,
          [context.organizationId, account.id, account.portfolio_id, reference, body.requestedAmount, body.currency, body.expectedAt ?? null, context.userId, JSON.stringify({ source: 'investor_portal' })],
        )
        const deposit = created.rows[0]!
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'deposit.requested', objectType: 'cash_movement', objectId: deposit.id, objectVersion: deposit.version, source: 'investor_portal', correlationId, afterState: { reference, ...body } })
        await addOutboxEvent(client, { organizationId: context.organizationId, aggregateType: 'cash_movement', aggregateId: deposit.id, aggregateVersion: deposit.version, eventType: 'deposit.requested.v1', payload: { depositId: deposit.id, reference, source: 'investor_portal' }, correlationId })
        return { status: 201, body: { id: deposit.id, reference, state: 'submitted', version: deposit.version, correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/investor-portal/withdrawals', { preHandler: [auth.authenticate, auth.requireCapability('portal.withdrawal.request')] }, async (request, reply) => {
    const body = parseBody(z.object({ investorAccountId: uuid, bankDestinationId: uuid, requestedAmount: amount, currency: z.string().regex(/^[A-Z]{3}$/), effectiveAt: z.string().datetime().optional() }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'portal.withdrawal.request',
      requestBody: body,
      execute: async () => {
        const access = await client.query<{ id: string }>(
          `SELECT ia.id FROM investor_user_access access
           JOIN investor_accounts ia ON ia.investor_id = access.investor_id
           JOIN bank_destinations bank ON bank.investor_id = access.investor_id
           WHERE access.user_id = $1 AND access.status = 'active'
             AND ia.id = $2 AND bank.id = $3`,
          [context.userId, body.investorAccountId, body.bankDestinationId],
        )
        assertFound(access.rows[0], 'Investor account and bank destination')
        const reference = `PORTAL-WD-${randomUUID().slice(0, 12).toUpperCase()}`
        const created = await createWithdrawal(client, { organizationId: context.organizationId, actorId: context.userId, reference, ...body })
        const submitted = await submitWithdrawal(client, { organizationId: context.organizationId, actorId: context.userId, withdrawalId: created.id, expectedVersion: created.version })
        return { status: 201, body: submitted }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })
}
