import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Database, DatabaseClient } from '../../database/client.js'
import { AppError, assertFound } from '../../shared/errors.js'
import { decimal, quantize } from '../../shared/finance.js'
import { parseBody, parseParams, parseQuery, sendData } from '../../shared/http.js'
import { addOutboxEvent, recordAudit } from '../audit/service.js'
import type { AuthService } from '../auth/service.js'
import { executeIdempotent } from '../idempotency/service.js'
import { postJournal } from '../ledger/service.js'

const uuid = z.string().uuid()
const amount = z.string().regex(/^\d+(?:\.\d+)?$/)

function requireKey(request: FastifyRequest): string {
  const value = request.headers['idempotency-key']
  if (typeof value !== 'string') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required')
  return value
}

async function createSubscription(client: DatabaseClient, input: {
  organizationId: string
  actorId: string
  investorAccountId: string
  reference: string
  requestedAmount: string
  currency: string
  effectiveAt?: string
}) {
  if (decimal(input.requestedAmount).lte(0)) throw new AppError(400, 'INVALID_AMOUNT', 'Subscription amount must be greater than zero')
  const accountResult = await client.query<{
    id: string
    portfolio_id: string
    base_currency: string
    status: string
    investor_status: string
    kyc_status: string
    screening_status: string
  }>(
    `SELECT ia.id, ia.portfolio_id, ia.base_currency, ia.status,
            i.status AS investor_status, i.kyc_status, i.screening_status
     FROM investor_accounts ia JOIN investors i ON i.id = ia.investor_id
     WHERE ia.id = $1 FOR SHARE`,
    [input.investorAccountId],
  )
  const account = assertFound(accountResult.rows[0], 'Investor account')
  if (account.status !== 'active' || account.investor_status !== 'active') throw new AppError(409, 'ACCOUNT_NOT_ACTIVE', 'The investor and account must be active')
  if (account.kyc_status !== 'verified' || account.screening_status !== 'clear') throw new AppError(422, 'COMPLIANCE_REVIEW_REQUIRED', 'Verified KYC and clear screening are required')
  if (account.base_currency !== input.currency) throw new AppError(422, 'CURRENCY_MISMATCH', 'The subscription currency must match the account currency')
  const navResult = await client.query<{ id: string; nav_per_unit: string; nav_date: string }>(
    `SELECT id, nav_per_unit::text, nav_date::text FROM nav_snapshots
     WHERE portfolio_id = $1 AND is_final = true AND nav_per_unit IS NOT NULL
     ORDER BY nav_date DESC, finalized_at DESC LIMIT 1`,
    [account.portfolio_id],
  )
  const nav = assertFound(navResult.rows[0], 'Final NAV snapshot')
  const units = quantize(decimal(input.requestedAmount).dividedBy(nav.nav_per_unit), 18)
  const result = await client.query<{ id: string; version: number }>(
    `INSERT INTO cash_movements (
       organization_id, investor_account_id, portfolio_id, reference, movement_type,
       requested_amount, currency, requested_units, applicable_nav_snapshot_id,
       applicable_nav_per_unit, net_amount, state, current_approval_stage,
       calculation_version, requested_at, effective_at, created_by, metadata
     ) VALUES ($1, $2, $3, $4, 'subscription', $5, $6, $7, $8, $9, $5,
               'pending_approval', 1, 1, now(), $10, $11, $12::jsonb)
     RETURNING id, version`,
    [input.organizationId, account.id, account.portfolio_id, input.reference, input.requestedAmount, input.currency, units, nav.id, nav.nav_per_unit, input.effectiveAt ?? null, input.actorId, JSON.stringify({ navDate: nav.nav_date })],
  )
  const subscription = result.rows[0]!
  await client.query(
    `INSERT INTO approvals (organization_id, object_type, object_id, object_version, stage, maker_id, policy_version, checklist)
     VALUES ($1, 'subscription', $2, $3, 1, $4, 'subscription-policy-v1', $5::jsonb)`,
    [input.organizationId, subscription.id, subscription.version, input.actorId, JSON.stringify([
      { code: 'kyc', status: 'passed' },
      { code: 'screening', status: 'passed' },
      { code: 'final_nav', status: 'passed' },
      { code: 'source_of_funds', status: 'pending' },
    ])],
  )
  const correlationId = randomUUID()
  await recordAudit(client, { organizationId: input.organizationId, actorId: input.actorId, action: 'subscription.created', objectType: 'cash_movement', objectId: subscription.id, objectVersion: subscription.version, source: 'cash_operations', correlationId, afterState: { reference: input.reference, requestedAmount: input.requestedAmount, units, navSnapshotId: nav.id } })
  return { id: subscription.id, reference: input.reference, state: 'pending_approval', approvalStage: 1, version: subscription.version, units, navPerUnit: nav.nav_per_unit, correlationId }
}

async function decideSubscription(client: DatabaseClient, input: {
  organizationId: string
  actorId: string
  subscriptionId: string
  expectedVersion: number
  decision: 'approved' | 'returned' | 'rejected'
  decisionNote: string
  acknowledged: boolean
}) {
  if (!input.acknowledged) throw new AppError(400, 'ACKNOWLEDGEMENT_REQUIRED', 'The reviewer acknowledgement is required')
  const current = await client.query<{ id: string; reference: string; state: string; current_approval_stage: number; version: number; created_by: string }>(
    "SELECT id, reference, state, current_approval_stage, version, created_by FROM cash_movements WHERE id = $1 AND movement_type = 'subscription' FOR UPDATE",
    [input.subscriptionId],
  )
  const subscription = assertFound(current.rows[0], 'Subscription')
  if (subscription.version !== input.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The subscription changed and must be reviewed again')
  if (subscription.state !== 'pending_approval') throw new AppError(409, 'INVALID_STATE', `Subscription cannot be decided from ${subscription.state}`)
  if (subscription.created_by === input.actorId) throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The subscription maker cannot approve the same request')
  const approvalResult = await client.query<{ id: string; stage: number; maker_id: string }>(
    `SELECT id, stage, maker_id FROM approvals
     WHERE object_type = 'subscription' AND object_id = $1 AND decision = 'pending'
     ORDER BY stage LIMIT 1 FOR UPDATE`,
    [subscription.id],
  )
  const approval = assertFound(approvalResult.rows[0], 'Pending approval')
  if (approval.maker_id === input.actorId) throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'Maker and checker must be different users')
  await client.query(
    `UPDATE approvals SET checker_id = $2, decision = $3, reason_code = $3,
            decision_note = $4, decided_at = now() WHERE id = $1`,
    [approval.id, input.actorId, input.decision, input.decisionNote],
  )
  let nextState: string
  let nextStage = approval.stage
  if (input.decision === 'approved' && approval.stage === 1) {
    nextState = 'pending_approval'
    nextStage = 2
    await client.query(
      `INSERT INTO approvals (organization_id, object_type, object_id, object_version, stage, maker_id, policy_version, checklist)
       VALUES ($1, 'subscription', $2, $3, 2, $4, 'subscription-policy-v1', '[{"code":"independent_second_review","status":"pending"}]'::jsonb)`,
      [input.organizationId, subscription.id, subscription.version + 1, input.actorId],
    )
  } else if (input.decision === 'approved') nextState = 'approved'
  else nextState = input.decision
  const nextVersion = subscription.version + 1
  await client.query('UPDATE cash_movements SET state = $2, current_approval_stage = $3, version = $4 WHERE id = $1', [subscription.id, nextState, nextStage, nextVersion])
  const correlationId = randomUUID()
  await recordAudit(client, { organizationId: input.organizationId, actorId: input.actorId, action: `subscription.${input.decision}`, objectType: 'cash_movement', objectId: subscription.id, objectVersion: nextVersion, reason: input.decisionNote, source: 'cash_operations', correlationId, beforeState: { state: subscription.state, stage: approval.stage }, afterState: { state: nextState, stage: nextStage } })
  await addOutboxEvent(client, { organizationId: input.organizationId, aggregateType: 'cash_movement', aggregateId: subscription.id, aggregateVersion: nextVersion, eventType: `subscription.${input.decision}.v1`, payload: { subscriptionId: subscription.id, reference: subscription.reference, state: nextState }, correlationId })
  return { id: subscription.id, reference: subscription.reference, state: nextState, completedStage: approval.stage, currentApprovalStage: nextStage, version: nextVersion, correlationId }
}

async function settleSubscription(client: DatabaseClient, input: {
  organizationId: string
  actorId: string
  subscriptionId: string
  expectedVersion: number
  cashReceiptReference: string
  settledAt: string
}) {
  const result = await client.query<{
    id: string
    reference: string
    state: string
    version: number
    investor_account_id: string
    portfolio_id: string
    requested_amount: string
    requested_units: string
    applicable_nav_snapshot_id: string
    applicable_nav_per_unit: string
    currency: string
  }>("SELECT * FROM cash_movements WHERE id = $1 AND movement_type = 'subscription' FOR UPDATE", [input.subscriptionId])
  const subscription = assertFound(result.rows[0], 'Subscription')
  if (subscription.version !== input.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The subscription changed and must be reviewed again')
  if (subscription.state !== 'approved') throw new AppError(409, 'INVALID_STATE', `Subscription cannot settle from ${subscription.state}`)
  const accounts = await client.query<{ id: string; code: string }>(
    "SELECT id, code FROM ledger_accounts WHERE portfolio_id = $1 AND code IN ('CASH', 'INVESTOR_CAPITAL')",
    [subscription.portfolio_id],
  )
  const accountMap = new Map(accounts.rows.map((account) => [account.code, account.id]))
  const cash = accountMap.get('CASH')
  const capital = accountMap.get('INVESTOR_CAPITAL')
  if (!cash || !capital) throw new AppError(422, 'LEDGER_CONFIGURATION_MISSING', 'Subscription ledger accounts are not configured')
  const journal = await postJournal(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    portfolioId: subscription.portfolio_id,
    reference: `SUB-${subscription.reference}`,
    journalType: 'subscription',
    sourceModule: 'cash_operations',
    description: `Cash subscription ${subscription.reference}`,
    occurredAt: input.settledAt,
    effectiveAt: input.settledAt,
    externalReference: input.cashReceiptReference,
    calculationVersion: '1',
    lines: [
      { ledgerAccountId: cash, investorAccountId: subscription.investor_account_id, debit: subscription.requested_amount, credit: '0', currency: subscription.currency },
      { ledgerAccountId: capital, investorAccountId: subscription.investor_account_id, debit: '0', credit: subscription.requested_amount, currency: subscription.currency },
    ],
  })
  const lot = await client.query<{ id: string }>(
    `INSERT INTO unit_lots (organization_id, investor_account_id, portfolio_id, issued_at, nav_snapshot_id,
       original_units, current_units, issue_nav_per_unit, high_water_mark_per_unit)
     VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $7) RETURNING id`,
    [input.organizationId, subscription.investor_account_id, subscription.portfolio_id, input.settledAt, subscription.applicable_nav_snapshot_id, subscription.requested_units, subscription.applicable_nav_per_unit],
  )
  await client.query(
    `INSERT INTO unit_movements (organization_id, investor_account_id, portfolio_id, unit_lot_id, cash_movement_id,
       movement_type, units, nav_per_unit, effective_at, journal_id, created_by)
     VALUES ($1, $2, $3, $4, $5, 'issue', $6, $7, $8, $9, $10)`,
    [input.organizationId, subscription.investor_account_id, subscription.portfolio_id, lot.rows[0]!.id, subscription.id, subscription.requested_units, subscription.applicable_nav_per_unit, input.settledAt, journal.id, input.actorId],
  )
  const nextVersion = subscription.version + 1
  await client.query("UPDATE cash_movements SET state = 'completed', settled_at = $2, version = $3, metadata = metadata || $4::jsonb WHERE id = $1", [subscription.id, input.settledAt, nextVersion, JSON.stringify({ cashReceiptReference: input.cashReceiptReference, journalId: journal.id })])
  const correlationId = randomUUID()
  await recordAudit(client, { organizationId: input.organizationId, actorId: input.actorId, action: 'subscription.settled', objectType: 'cash_movement', objectId: subscription.id, objectVersion: nextVersion, source: 'cash_operations', correlationId, afterState: { state: 'completed', journalId: journal.id, unitLotId: lot.rows[0]!.id } })
  await addOutboxEvent(client, { organizationId: input.organizationId, aggregateType: 'cash_movement', aggregateId: subscription.id, aggregateVersion: nextVersion, eventType: 'subscription.completed.v1', payload: { subscriptionId: subscription.id, reference: subscription.reference, journalId: journal.id }, correlationId })
  return { id: subscription.id, state: 'completed', version: nextVersion, journalId: journal.id, unitLotId: lot.rows[0]!.id, correlationId }
}

export async function registerSubscriptionRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/subscriptions', { preHandler: [auth.authenticate, auth.requireCapability('subscription.read')] }, async (request, reply) => {
    const query = parseQuery(z.object({ state: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }), request)
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT cm.id, cm.reference, cm.state, cm.requested_amount, cm.requested_units, cm.currency,
              cm.current_approval_stage, cm.version, cm.requested_at, i.display_name AS investor_name,
              p.name AS portfolio_name
       FROM cash_movements cm JOIN investor_accounts ia ON ia.id = cm.investor_account_id
       JOIN investors i ON i.id = ia.investor_id JOIN portfolios p ON p.id = cm.portfolio_id
       WHERE cm.movement_type = 'subscription' AND ($1::text IS NULL OR cm.state = $1)
       ORDER BY cm.created_at DESC LIMIT $2`,
      [query.state ?? null, query.limit],
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/subscriptions', { preHandler: [auth.authenticate, auth.requireCapability('subscription.request')] }, async (request, reply) => {
    const body = parseBody(z.object({ investorAccountId: uuid, reference: z.string().min(3).max(100), requestedAmount: amount, currency: z.string().regex(/^[A-Z]{3}$/), effectiveAt: z.string().datetime().optional() }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, { organizationId: context.organizationId, key, command: 'subscription.create', requestBody: body, execute: async () => ({ status: 201, body: await createSubscription(client, { organizationId: context.organizationId, actorId: context.userId, ...body }) }) }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/subscriptions/:id/decision', { preHandler: [auth.authenticate, auth.requireCapability('subscription.approve')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive(), decision: z.enum(['approved', 'returned', 'rejected']), decisionNote: z.string().trim().min(8).max(500), acknowledged: z.literal(true) }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, { organizationId: context.organizationId, key, command: 'subscription.decision', requestBody: { id, ...body }, execute: async () => ({ status: 200, body: await decideSubscription(client, { organizationId: context.organizationId, actorId: context.userId, subscriptionId: id, ...body }) }) }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/subscriptions/:id/settle', { preHandler: [auth.authenticate, auth.requireCapability('subscription.settle')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive(), cashReceiptReference: z.string().min(3).max(200), settledAt: z.string().datetime() }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, { organizationId: context.organizationId, key, command: 'subscription.settle', requestBody: { id, ...body }, execute: async () => ({ status: 200, body: await settleSubscription(client, { organizationId: context.organizationId, actorId: context.userId, subscriptionId: id, ...body }) }) }))
    return sendData(reply, request, result.body, result.status)
  })
}
