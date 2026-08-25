import { randomUUID } from 'node:crypto'
import { Decimal } from 'decimal.js'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Database } from '../../database/client.js'
import { AppError, assertFound } from '../../shared/errors.js'
import { decimal, quantize, type JournalLine } from '../../shared/finance.js'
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

export async function registerTradingRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/orders', { preHandler: [auth.authenticate, auth.requireCapability('trading.read')] }, async (request, reply) => {
    const query = parseQuery(z.object({ status: z.string().max(40).optional(), portfolioId: uuid.optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }), request)
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT o.*, p.name AS portfolio_name, i.symbol, i.name AS instrument_name,
              COALESCE(sum(f.quantity), 0)::text AS filled_quantity
       FROM orders o JOIN portfolios p ON p.id = o.portfolio_id JOIN instruments i ON i.id = o.instrument_id
       LEFT JOIN executions e ON e.order_id = o.id LEFT JOIN fills f ON f.execution_id = e.id
       WHERE ($1::text IS NULL OR o.status = $1) AND ($2::uuid IS NULL OR o.portfolio_id = $2)
       GROUP BY o.id, p.name, i.symbol, i.name ORDER BY o.created_at DESC LIMIT $3`,
      [query.status ?? null, query.portfolioId ?? null, query.limit],
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/orders', { preHandler: [auth.authenticate, auth.requireCapability('order.create')] }, async (request, reply) => {
    const body = parseBody(z.object({
      portfolioId: uuid,
      instrumentId: uuid,
      reference: z.string().min(3).max(100),
      side: z.enum(['buy', 'sell']),
      orderType: z.enum(['market', 'limit', 'stop', 'stop_limit']),
      quantity: decimalString,
      limitPrice: decimalString.optional(),
      currency: z.string().regex(/^[A-Z]{3}$/),
      venue: z.string().max(100).optional(),
    }).superRefine((value, context) => {
      if (['limit', 'stop_limit'].includes(value.orderType) && !value.limitPrice) context.addIssue({ code: 'custom', path: ['limitPrice'], message: 'A limit price is required' })
    }), request)
    if (decimal(body.quantity).lte(0)) throw new AppError(400, 'INVALID_QUANTITY', 'Order quantity must be greater than zero')
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'order.create',
      requestBody: body,
      execute: async () => {
        const created = await client.query<{ id: string; version: number }>(
          `INSERT INTO orders (
             organization_id, portfolio_id, instrument_id, reference, side, order_type,
             quantity, limit_price, currency, venue, placed_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, version`,
          [context.organizationId, body.portfolioId, body.instrumentId, body.reference, body.side, body.orderType, body.quantity, body.limitPrice ?? null, body.currency, body.venue ?? null, context.userId],
        )
        const order = created.rows[0]!
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'order.created', objectType: 'order', objectId: order.id, objectVersion: order.version, source: 'trading', correlationId, afterState: body })
        return { status: 201, body: { id: order.id, reference: body.reference, status: 'draft', version: order.version, correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/orders/:id/submit', { preHandler: [auth.authenticate, auth.requireCapability('order.submit')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive() }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const updated = await client.query<{ reference: string; version: number }>(
        `UPDATE orders SET status = 'submitted', version = version + 1
         WHERE id = $1 AND status = 'draft' AND version = $2 RETURNING reference, version`,
        [id, body.expectedVersion],
      )
      const order = updated.rows[0]
      if (!order) throw new AppError(409, 'VERSION_OR_STATE_CONFLICT', 'The order changed or cannot be submitted')
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'order.submitted', objectType: 'order', objectId: id, objectVersion: order.version, source: 'trading', correlationId })
      await addOutboxEvent(client, { organizationId: context.organizationId, aggregateType: 'order', aggregateId: id, aggregateVersion: order.version, eventType: 'order.submitted.v1', payload: { orderId: id, reference: order.reference }, correlationId })
      return { id, status: 'submitted', version: order.version, correlationId }
    })
    return sendData(reply, request, result)
  })

  app.post('/api/v1/orders/:id/executions', { preHandler: [auth.authenticate, auth.requireCapability('execution.record')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({
      provider: z.string().min(2).max(100),
      externalReference: z.string().min(2).max(200),
      executedAt: z.string().datetime(),
      settlementDate: z.string().date().optional(),
      rawEvidenceHash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
      fills: z.array(z.object({
        quantity: decimalString,
        price: decimalString,
        currency: z.string().regex(/^[A-Z]{3}$/),
        feeAmount: decimalString.default('0'),
        feeCurrency: z.string().regex(/^[A-Z]{3}$/).optional(),
        feeInstrumentId: uuid.optional(),
        occurredAt: z.string().datetime(),
      })).min(1).max(1_000),
    }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'execution.record',
      requestBody: { orderId: id, ...body },
      execute: async () => {
        const orderResult = await client.query<{ instrument_id: string; quantity: string; status: string; version: number }>('SELECT instrument_id, quantity, status, version FROM orders WHERE id = $1 FOR UPDATE', [id])
        const order = assertFound(orderResult.rows[0], 'Order')
        if (!['submitted', 'partially_filled'].includes(order.status)) throw new AppError(409, 'INVALID_STATE', `Execution cannot be recorded for ${order.status}`)
        const executionResult = await client.query<{ id: string }>(
          `INSERT INTO executions (organization_id, order_id, provider, external_reference, executed_at, settlement_date, raw_evidence_hash)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [context.organizationId, id, body.provider, body.externalReference, body.executedAt, body.settlementDate ?? null, body.rawEvidenceHash ?? null],
        )
        const executionId = executionResult.rows[0]!.id
        const fillIds: string[] = []
        for (const fill of body.fills) {
          if (decimal(fill.quantity).lte(0) || decimal(fill.price).lte(0)) throw new AppError(400, 'INVALID_FILL', 'Fill quantity and price must be greater than zero')
          const createdFill = await client.query<{ id: string }>(
            `INSERT INTO fills (
               organization_id, execution_id, instrument_id, quantity, price, currency,
               fee_amount, fee_currency, fee_instrument_id, occurred_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
            [context.organizationId, executionId, order.instrument_id, fill.quantity, fill.price, fill.currency, fill.feeAmount, fill.feeCurrency ?? fill.currency, fill.feeInstrumentId ?? null, fill.occurredAt],
          )
          fillIds.push(createdFill.rows[0]!.id)
        }
        const totalFilled = await client.query<{ quantity: string }>(
          `SELECT COALESCE(sum(f.quantity), 0)::text AS quantity FROM fills f JOIN executions e ON e.id = f.execution_id WHERE e.order_id = $1`,
          [id],
        )
        const nextStatus = decimal(totalFilled.rows[0]!.quantity).gte(order.quantity) ? 'filled' : 'partially_filled'
        await client.query('UPDATE orders SET status = $2, version = version + 1 WHERE id = $1', [id, nextStatus])
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'execution.recorded', objectType: 'execution', objectId: executionId, objectVersion: 1, source: body.provider, correlationId, afterState: { orderId: id, fillIds } })
        return { status: 201, body: { id: executionId, fillIds, orderStatus: nextStatus, correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/fills/:id/allocate', { preHandler: [auth.authenticate, auth.requireCapability('allocation.finalize')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({
      method: z.string().min(2).max(80),
      allocations: z.array(z.object({ investorAccountId: uuid.optional(), quantity: decimalString })).min(1).max(1_000),
    }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'fill.allocate',
      requestBody: { fillId: id, ...body },
      execute: async () => {
        const fillResult = await client.query<{
          id: string
          quantity: string
          price: string
          fee_amount: string
          currency: string
          instrument_id: string
          order_id: string
          portfolio_id: string
          side: 'buy' | 'sell'
          reference: string
          executed_at: Date
        }>(
          `SELECT f.id, f.quantity, f.price, f.fee_amount, f.currency, f.instrument_id,
                  o.id AS order_id, o.portfolio_id, o.side, o.reference, e.executed_at
           FROM fills f JOIN executions e ON e.id = f.execution_id JOIN orders o ON o.id = e.order_id
           WHERE f.id = $1 FOR UPDATE OF f`,
          [id],
        )
        const fill = assertFound(fillResult.rows[0], 'Fill')
        const existing = await client.query<{ count: number }>('SELECT count(*)::integer AS count FROM allocations WHERE fill_id = $1 AND status = \'finalized\'', [id])
        if (existing.rows[0]!.count > 0) throw new AppError(409, 'ALREADY_ALLOCATED', 'The fill is already finalized')
        const allocatedTotal = body.allocations.reduce((total, allocation) => total.plus(allocation.quantity), new Decimal(0))
        if (!allocatedTotal.eq(fill.quantity)) throw new AppError(422, 'ALLOCATION_MISMATCH', 'Allocated quantity must equal fill quantity')

        const accountRows = await client.query<{ id: string; code: string }>(
          `SELECT id, code FROM ledger_accounts
           WHERE portfolio_id = $1 AND code IN ('CASH', 'INVESTMENTS', 'TRADING_FEE_EXPENSE', 'REALIZED_GAIN_LOSS')`,
          [fill.portfolio_id],
        )
        const accountMap = new Map(accountRows.rows.map((account) => [account.code, account.id]))
        const cash = accountMap.get('CASH')
        const investments = accountMap.get('INVESTMENTS')
        const feeExpense = accountMap.get('TRADING_FEE_EXPENSE')
        const gainLoss = accountMap.get('REALIZED_GAIN_LOSS')
        if (!cash || !investments || !feeExpense || !gainLoss) throw new AppError(422, 'LEDGER_CONFIGURATION_MISSING', 'Trading ledger accounts are not configured')
        const journalLines: JournalLine[] = []
        const allocationIds: string[] = []
        for (const allocation of body.allocations) {
          const quantity = decimal(allocation.quantity)
          if (quantity.lte(0)) throw new AppError(400, 'INVALID_ALLOCATION', 'Allocation quantity must be greater than zero')
          if (allocation.investorAccountId) {
            const scoped = await client.query<{ id: string }>('SELECT id FROM investor_accounts WHERE id = $1 AND portfolio_id = $2 AND status = \'active\'', [allocation.investorAccountId, fill.portfolio_id])
            if (!scoped.rows[0]) throw new AppError(422, 'INVALID_INVESTOR_ACCOUNT', 'Allocation account is not active in the order portfolio')
          }
          const currentPosition = await client.query<{ quantity: string; average_cost: string }>(
            `SELECT quantity::text, average_cost::text FROM positions
             WHERE portfolio_id = $1 AND investor_account_id IS NOT DISTINCT FROM $2 AND instrument_id = $3 FOR UPDATE`,
            [fill.portfolio_id, allocation.investorAccountId ?? null, fill.instrument_id],
          )
          const currentQuantity = decimal(currentPosition.rows[0]?.quantity ?? '0')
          const currentCost = decimal(currentPosition.rows[0]?.average_cost ?? '0')
          let nextQuantity: Decimal
          let nextAverageCost: Decimal
          const gross = quantity.times(fill.price)
          const allocatedFee = decimal(fill.fee_amount).times(quantity).dividedBy(fill.quantity)
          if (fill.side === 'sell' && allocatedFee.gt(gross)) {
            throw new AppError(422, 'INVALID_FILL_FEE', 'Allocated fees cannot exceed gross sale proceeds')
          }
          if (fill.side === 'buy') {
            nextQuantity = currentQuantity.plus(quantity)
            nextAverageCost = nextQuantity.isZero() ? new Decimal(0) : currentQuantity.times(currentCost).plus(gross).dividedBy(nextQuantity)
            journalLines.push(
              { ledgerAccountId: investments, ...(allocation.investorAccountId ? { investorAccountId: allocation.investorAccountId } : {}), instrumentId: fill.instrument_id, debit: gross.toFixed(), credit: '0', currency: fill.currency },
              ...(allocatedFee.gt(0) ? [{ ledgerAccountId: feeExpense, ...(allocation.investorAccountId ? { investorAccountId: allocation.investorAccountId } : {}), debit: allocatedFee.toFixed(), credit: '0', currency: fill.currency }] : []),
              { ledgerAccountId: cash, ...(allocation.investorAccountId ? { investorAccountId: allocation.investorAccountId } : {}), debit: '0', credit: gross.plus(allocatedFee).toFixed(), currency: fill.currency },
            )
          } else {
            if (currentQuantity.lt(quantity)) throw new AppError(422, 'INSUFFICIENT_POSITION', 'Allocated sale exceeds the current position')
            nextQuantity = currentQuantity.minus(quantity)
            nextAverageCost = nextQuantity.isZero() ? new Decimal(0) : currentCost
            const costBasis = quantity.times(currentCost)
            const netCash = gross.minus(allocatedFee)
            journalLines.push(
              { ledgerAccountId: cash, ...(allocation.investorAccountId ? { investorAccountId: allocation.investorAccountId } : {}), debit: netCash.toFixed(), credit: '0', currency: fill.currency },
              ...(allocatedFee.gt(0) ? [{ ledgerAccountId: feeExpense, ...(allocation.investorAccountId ? { investorAccountId: allocation.investorAccountId } : {}), debit: allocatedFee.toFixed(), credit: '0', currency: fill.currency }] : []),
              { ledgerAccountId: investments, ...(allocation.investorAccountId ? { investorAccountId: allocation.investorAccountId } : {}), instrumentId: fill.instrument_id, debit: '0', credit: costBasis.toFixed(), currency: fill.currency },
            )
            const gain = gross.minus(costBasis)
            if (gain.gte(0)) journalLines.push({ ledgerAccountId: gainLoss, ...(allocation.investorAccountId ? { investorAccountId: allocation.investorAccountId } : {}), debit: '0', credit: gain.toFixed(), currency: fill.currency })
            else journalLines.push({ ledgerAccountId: gainLoss, ...(allocation.investorAccountId ? { investorAccountId: allocation.investorAccountId } : {}), debit: gain.abs().toFixed(), credit: '0', currency: fill.currency })
          }
          await client.query(
            `INSERT INTO positions (
               organization_id, portfolio_id, investor_account_id, instrument_id, quantity,
               average_cost, cost_currency, as_of, source_version
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1)
             ON CONFLICT (portfolio_id, investor_account_id, instrument_id)
             DO UPDATE SET quantity = EXCLUDED.quantity, average_cost = EXCLUDED.average_cost,
                           as_of = EXCLUDED.as_of, source_version = positions.source_version + 1`,
            [context.organizationId, fill.portfolio_id, allocation.investorAccountId ?? null, fill.instrument_id, quantize(nextQuantity, 18), quantize(nextAverageCost, 18), fill.currency, fill.executed_at],
          )
          const allocationResult = await client.query<{ id: string }>(
            `INSERT INTO allocations (
               organization_id, fill_id, investor_account_id, portfolio_id, quantity, method,
               status, created_by, finalized_by, finalized_at
             ) VALUES ($1, $2, $3, $4, $5, $6, 'finalized', $7, $7, now()) RETURNING id`,
            [context.organizationId, id, allocation.investorAccountId ?? null, fill.portfolio_id, allocation.quantity, body.method, context.userId],
          )
          allocationIds.push(allocationResult.rows[0]!.id)
        }
        const journal = await postJournal(client, {
          organizationId: context.organizationId,
          actorId: context.userId,
          portfolioId: fill.portfolio_id,
          reference: `TRADE-${fill.reference}-${id.slice(0, 8)}`,
          journalType: 'trade_allocation',
          sourceModule: 'trading',
          description: `Final allocation for fill ${id}`,
          occurredAt: fill.executed_at.toISOString(),
          effectiveAt: fill.executed_at.toISOString(),
          idempotencyKey: key,
          lines: journalLines,
        })
        await client.query('UPDATE allocations SET journal_id = $2 WHERE id = ANY($1::uuid[])', [allocationIds, journal.id])
        await addOutboxEvent(client, { organizationId: context.organizationId, aggregateType: 'fill', aggregateId: id, aggregateVersion: 1, eventType: 'allocation.finalized.v1', payload: { fillId: id, allocationIds, journalId: journal.id }, correlationId: journal.correlationId })
        return { status: 201, body: { fillId: id, allocationIds, journalId: journal.id, status: 'finalized', correlationId: journal.correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })
}
