import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../../database/client.js'
import { AppError } from '../../shared/errors.js'
import { parseBody, parseParams, parseQuery, sendData } from '../../shared/http.js'
import type { AuthService } from '../auth/service.js'
import { executeIdempotent } from '../idempotency/service.js'
import { calculateWithdrawal, createWithdrawal, decideWithdrawal, settleWithdrawal, submitWithdrawal } from './service.js'

const uuid = z.string().uuid()
const amount = z.string().regex(/^\d+(?:\.\d+)?$/)

function requireIdempotencyKey(headers: Record<string, unknown>): string {
  const value = headers['idempotency-key']
  if (typeof value !== 'string') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required')
  return value
}

export async function registerWithdrawalRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/withdrawals', { preHandler: [auth.authenticate, auth.requireCapability('withdrawal.read')] }, async (request, reply) => {
    const query = parseQuery(z.object({ state: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }), request)
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => {
      const result = await client.query(
        `SELECT cm.id, cm.reference, cm.state, cm.requested_amount AS "requestedAmount", cm.net_amount AS "netAmount",
                cm.currency, cm.current_approval_stage AS "currentApprovalStage", cm.liquidity_shortfall AS "liquidityShortfall",
                cm.version, cm.requested_at AS "requestedAt", i.display_name AS "investorName", p.name AS "portfolioName"
         FROM cash_movements cm
         JOIN investor_accounts ia ON ia.id = cm.investor_account_id
         JOIN investors i ON i.id = ia.investor_id
         JOIN portfolios p ON p.id = cm.portfolio_id
         WHERE cm.movement_type = 'withdrawal' AND ($1::text IS NULL OR cm.state = $1)
         ORDER BY cm.created_at DESC LIMIT $2`,
        [query.state ?? null, query.limit],
      )
      return result.rows
    })
    return sendData(reply, request, rows)
  })

  app.get('/api/v1/withdrawals/:id', { preHandler: [auth.authenticate, auth.requireCapability('withdrawal.read')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const context = request.auth!
    const detail = await database.withAccess(context, async (client) => {
      const result = await client.query(
        `SELECT cm.*, i.reference AS investor_reference, i.display_name AS investor_name,
                i.kyc_status, i.screening_status, ia.series_code, ia.status AS account_status,
                p.name AS portfolio_name, ns.nav AS current_nav,
                units.current_units, (units.current_units * cm.applicable_nav_per_unit) AS eligible_value,
                bd.label AS bank_label, bd.bank_name, bd.verification_status AS bank_verification_status
         FROM cash_movements cm
         JOIN investor_accounts ia ON ia.id = cm.investor_account_id
         JOIN investors i ON i.id = ia.investor_id
         JOIN portfolios p ON p.id = cm.portfolio_id
         LEFT JOIN nav_snapshots ns ON ns.id = cm.applicable_nav_snapshot_id
         LEFT JOIN bank_destinations bd ON bd.id = cm.bank_destination_id
         LEFT JOIN LATERAL (
           SELECT COALESCE(sum(ul.current_units), 0) AS current_units
           FROM unit_lots ul WHERE ul.investor_account_id = ia.id AND ul.current_units > 0
         ) units ON true
         WHERE cm.id = $1 AND cm.movement_type = 'withdrawal'`,
        [id],
      )
      if (!result.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Withdrawal was not found')
      const approvals = await client.query(
        `SELECT a.*, maker.display_name AS maker_name, checker.display_name AS checker_name
         FROM approvals a JOIN users maker ON maker.id = a.maker_id
         LEFT JOIN users checker ON checker.id = a.checker_id
         WHERE a.object_type = 'withdrawal' AND a.object_id = $1 ORDER BY a.stage`,
        [id],
      )
      const audit = await client.query(
        `SELECT ae.id, ae.action, ae.object_version, ae.reason, ae.source, ae.correlation_id,
                ae.occurred_at, u.display_name AS actor_name
         FROM audit_events ae LEFT JOIN users u ON u.id = ae.actor_id
         WHERE ae.object_type = 'cash_movement' AND ae.object_id = $1
         ORDER BY ae.occurred_at`,
        [id],
      )
      return { ...result.rows[0], approvals: approvals.rows, audit: audit.rows }
    })
    return sendData(reply, request, detail)
  })

  app.post('/api/v1/withdrawals', { preHandler: [auth.authenticate, auth.requireCapability('withdrawal.request')] }, async (request, reply) => {
    const body = parseBody(z.object({
      investorAccountId: uuid,
      bankDestinationId: uuid,
      reference: z.string().min(3).max(100),
      requestedAmount: amount,
      currency: z.string().regex(/^[A-Z]{3}$/),
      effectiveAt: z.string().datetime().optional(),
    }), request)
    const key = requireIdempotencyKey(request.headers)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'withdrawal.create',
      requestBody: body,
      execute: async () => ({ status: 201, body: await createWithdrawal(client, { organizationId: context.organizationId, actorId: context.userId, ...body }) }),
    }))
    reply.header('Idempotency-Replayed', String(result.replayed))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/withdrawals/:id/submit', { preHandler: [auth.authenticate, auth.requireCapability('withdrawal.request')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive() }), request)
    const key = requireIdempotencyKey(request.headers)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'withdrawal.submit',
      requestBody: { id, ...body },
      execute: async () => ({ status: 200, body: await submitWithdrawal(client, { organizationId: context.organizationId, actorId: context.userId, withdrawalId: id, ...body }) }),
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/withdrawals/:id/calculate', { preHandler: [auth.authenticate, auth.requireCapability('withdrawal.review')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive() }), request)
    const key = requireIdempotencyKey(request.headers)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'withdrawal.calculate',
      requestBody: { id, ...body },
      execute: async () => ({ status: 200, body: await calculateWithdrawal(client, { organizationId: context.organizationId, actorId: context.userId, withdrawalId: id, ...body }) }),
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/withdrawals/:id/decision', { preHandler: [auth.authenticate, auth.requireCapability('withdrawal.approve')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({
      expectedVersion: z.number().int().positive(),
      decision: z.enum(['approved', 'returned', 'rejected']),
      reasonCode: z.string().min(2).max(80),
      decisionNote: z.string().trim().min(8).max(500),
      acknowledged: z.literal(true),
    }), request)
    const key = requireIdempotencyKey(request.headers)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'withdrawal.decision',
      requestBody: { id, ...body },
      execute: async () => ({ status: 200, body: await decideWithdrawal(client, { organizationId: context.organizationId, actorId: context.userId, withdrawalId: id, ...body }) }),
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/withdrawals/:id/settle', { preHandler: [auth.authenticate, auth.requireCapability('withdrawal.settle')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive(), paymentReference: z.string().min(3).max(200) }), request)
    const key = requireIdempotencyKey(request.headers)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'withdrawal.settle',
      requestBody: { id, ...body },
      execute: async () => ({ status: 200, body: await settleWithdrawal(client, { organizationId: context.organizationId, actorId: context.userId, withdrawalId: id, ...body }) }),
    }))
    return sendData(reply, request, result.body, result.status)
  })
}
