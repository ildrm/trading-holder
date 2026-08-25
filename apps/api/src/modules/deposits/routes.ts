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

async function depositAccount(client: DatabaseClient, investorAccountId: string) {
  const result = await client.query<{
    id: string
    investor_id: string
    portfolio_id: string
    accounting_model: 'pooled' | 'segregated'
    base_currency: string
    account_status: string
    investor_status: string
    kyc_status: string
    screening_status: string
  }>(
    `SELECT ia.id, ia.investor_id, ia.portfolio_id, ia.accounting_model, ia.base_currency,
            ia.status AS account_status, i.status AS investor_status, i.kyc_status, i.screening_status
     FROM investor_accounts ia
     JOIN investors i ON i.id = ia.investor_id
     WHERE ia.id = $1 FOR SHARE`,
    [investorAccountId],
  )
  const account = assertFound(result.rows[0], 'Investor account')
  if (account.account_status !== 'active' || account.investor_status !== 'active') {
    throw new AppError(409, 'ACCOUNT_NOT_ACTIVE', 'The investor and account must be active')
  }
  if (account.kyc_status !== 'verified' || account.screening_status !== 'clear') {
    throw new AppError(422, 'COMPLIANCE_REVIEW_REQUIRED', 'Verified KYC and clear screening are required')
  }
  return account
}

async function applyDeposit(client: DatabaseClient, input: {
  organizationId: string
  actorId: string
  depositId: string
  expectedVersion: number
  effectiveAt: string
  receiptEvidenceHash?: string
}) {
  const depositResult = await client.query<{
    id: string
    reference: string
    state: string
    version: number
    investor_account_id: string
    portfolio_id: string
    requested_amount: string
    currency: string
    accounting_model: 'pooled' | 'segregated'
    metadata: Record<string, unknown>
  }>(
    `SELECT cm.id, cm.reference, cm.state, cm.version, cm.investor_account_id,
            cm.portfolio_id, cm.requested_amount, cm.currency, ia.accounting_model, cm.metadata
     FROM cash_movements cm
     JOIN investor_accounts ia ON ia.id = cm.investor_account_id
     WHERE cm.id = $1 AND cm.movement_type = 'deposit' FOR UPDATE OF cm`,
    [input.depositId],
  )
  const deposit = assertFound(depositResult.rows[0], 'Deposit')
  if (deposit.version !== input.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The deposit changed and must be reviewed again')
  if (deposit.state !== 'approved') throw new AppError(409, 'INVALID_STATE', `Deposit cannot become effective from ${deposit.state}`)

  const ledgerAccounts = await client.query<{ id: string; code: string }>(
    "SELECT id, code FROM ledger_accounts WHERE portfolio_id = $1 AND code IN ('CASH', 'INVESTOR_CAPITAL')",
    [deposit.portfolio_id],
  )
  const accountMap = new Map(ledgerAccounts.rows.map((account) => [account.code, account.id]))
  const cash = accountMap.get('CASH')
  const capital = accountMap.get('INVESTOR_CAPITAL')
  if (!cash || !capital) throw new AppError(422, 'LEDGER_CONFIGURATION_MISSING', 'Deposit ledger accounts are not configured')

  let navSnapshotId: string | null = null
  let navPerUnit: string | null = null
  let units: string | null = null
  if (deposit.accounting_model === 'pooled') {
    const navResult = await client.query<{ id: string; nav_per_unit: string }>(
      `SELECT id, nav_per_unit::text FROM nav_snapshots
       WHERE portfolio_id = $1 AND is_final = true AND nav_per_unit IS NOT NULL
         AND nav_date <= ($2::timestamptz AT TIME ZONE 'UTC')::date
       ORDER BY nav_date DESC, finalized_at DESC LIMIT 1`,
      [deposit.portfolio_id, input.effectiveAt],
    )
    const nav = assertFound(navResult.rows[0], 'Final NAV snapshot')
    navSnapshotId = nav.id
    navPerUnit = nav.nav_per_unit
    units = quantize(decimal(deposit.requested_amount).dividedBy(nav.nav_per_unit), 18)
  }

  const journal = await postJournal(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    portfolioId: deposit.portfolio_id,
    reference: `DEP-${deposit.reference}`,
    journalType: 'deposit',
    sourceModule: 'cash_operations',
    description: `Verified investor deposit ${deposit.reference}`,
    occurredAt: input.effectiveAt,
    effectiveAt: input.effectiveAt,
    externalReference: String(deposit.metadata.bankReference ?? deposit.reference),
    calculationVersion: '1',
    lines: [
      { ledgerAccountId: cash, investorAccountId: deposit.investor_account_id, debit: deposit.requested_amount, credit: '0', currency: deposit.currency },
      { ledgerAccountId: capital, investorAccountId: deposit.investor_account_id, debit: '0', credit: deposit.requested_amount, currency: deposit.currency },
    ],
  })

  let unitLotId: string | null = null
  if (units && navSnapshotId && navPerUnit) {
    const lot = await client.query<{ id: string }>(
      `INSERT INTO unit_lots (
         organization_id, investor_account_id, portfolio_id, issued_at, nav_snapshot_id,
         original_units, current_units, issue_nav_per_unit, high_water_mark_per_unit
       ) VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $7) RETURNING id`,
      [input.organizationId, deposit.investor_account_id, deposit.portfolio_id, input.effectiveAt, navSnapshotId, units, navPerUnit],
    )
    unitLotId = lot.rows[0]!.id
    await client.query(
      `INSERT INTO unit_movements (
         organization_id, investor_account_id, portfolio_id, unit_lot_id, cash_movement_id,
         movement_type, units, nav_per_unit, effective_at, journal_id, created_by
       ) VALUES ($1, $2, $3, $4, $5, 'issue', $6, $7, $8, $9, $10)`,
      [input.organizationId, deposit.investor_account_id, deposit.portfolio_id, unitLotId, deposit.id, units, navPerUnit, input.effectiveAt, journal.id, input.actorId],
    )
  }

  const nextVersion = deposit.version + 1
  const metadata = {
    journalId: journal.id,
    unitLotId,
    receiptEvidenceHash: input.receiptEvidenceHash ?? null,
  }
  await client.query(
    `UPDATE cash_movements
     SET state = 'completed', effective_at = $2, settled_at = $2,
         applicable_nav_snapshot_id = $3, applicable_nav_per_unit = $4,
         requested_units = $5, net_amount = requested_amount,
         calculation_version = calculation_version + 1, version = $6,
         metadata = metadata || $7::jsonb
     WHERE id = $1`,
    [deposit.id, input.effectiveAt, navSnapshotId, navPerUnit, units, nextVersion, JSON.stringify(metadata)],
  )
  const correlationId = randomUUID()
  await recordAudit(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    action: 'deposit.completed',
    objectType: 'cash_movement',
    objectId: deposit.id,
    objectVersion: nextVersion,
    source: 'cash_operations',
    correlationId,
    beforeState: { state: deposit.state },
    afterState: { state: 'completed', journalId: journal.id, unitLotId, units, navSnapshotId },
  })
  await addOutboxEvent(client, {
    organizationId: input.organizationId,
    aggregateType: 'cash_movement',
    aggregateId: deposit.id,
    aggregateVersion: nextVersion,
    eventType: 'deposit.completed.v1',
    payload: { depositId: deposit.id, reference: deposit.reference, journalId: journal.id, unitLotId },
    correlationId,
  })
  return { id: deposit.id, reference: deposit.reference, state: 'completed', version: nextVersion, journalId: journal.id, unitLotId, units, navPerUnit, correlationId }
}

export async function registerDepositRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/deposits', { preHandler: [auth.authenticate, auth.requireCapability('deposit.read')] }, async (request, reply) => {
    const query = parseQuery(z.object({ state: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }), request)
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT cm.id, cm.reference, cm.state, cm.requested_amount AS "requestedAmount",
              cm.net_amount AS "netAmount", cm.currency, cm.version,
              cm.requested_at AS "requestedAt", cm.effective_at AS "effectiveAt",
              i.display_name AS "investorName", p.name AS "portfolioName"
       FROM cash_movements cm
       JOIN investor_accounts ia ON ia.id = cm.investor_account_id
       JOIN investors i ON i.id = ia.investor_id
       JOIN portfolios p ON p.id = cm.portfolio_id
       WHERE cm.movement_type = 'deposit' AND ($1::text IS NULL OR cm.state = $1)
       ORDER BY cm.created_at DESC LIMIT $2`,
      [query.state ?? null, query.limit],
    )).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/deposits', { preHandler: [auth.authenticate, auth.requireCapability('deposit.request')] }, async (request, reply) => {
    const body = parseBody(z.object({
      investorAccountId: uuid,
      reference: z.string().min(3).max(100),
      requestedAmount: amount,
      currency: z.string().regex(/^[A-Z]{3}$/),
      expectedAt: z.string().datetime().optional(),
    }), request)
    if (decimal(body.requestedAmount).lte(0)) throw new AppError(400, 'INVALID_AMOUNT', 'Deposit amount must be greater than zero')
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'deposit.create',
      requestBody: body,
      execute: async () => {
        const account = await depositAccount(client, body.investorAccountId)
        if (account.base_currency !== body.currency) throw new AppError(422, 'CURRENCY_MISMATCH', 'The deposit currency must match the investor account currency')
        const created = await client.query<{ id: string; version: number }>(
          `INSERT INTO cash_movements (
             organization_id, investor_account_id, portfolio_id, reference, movement_type,
             requested_amount, currency, state, requested_at, effective_at, created_by, metadata
           ) VALUES ($1, $2, $3, $4, 'deposit', $5, $6, 'submitted', now(), $7, $8, '{}'::jsonb)
           RETURNING id, version`,
          [context.organizationId, account.id, account.portfolio_id, body.reference, body.requestedAmount, body.currency, body.expectedAt ?? null, context.userId],
        )
        const deposit = created.rows[0]!
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'deposit.requested', objectType: 'cash_movement', objectId: deposit.id, objectVersion: deposit.version, source: 'cash_operations', correlationId, afterState: body })
        await addOutboxEvent(client, { organizationId: context.organizationId, aggregateType: 'cash_movement', aggregateId: deposit.id, aggregateVersion: deposit.version, eventType: 'deposit.requested.v1', payload: { depositId: deposit.id, reference: body.reference }, correlationId })
        return { status: 201, body: { id: deposit.id, reference: body.reference, state: 'submitted', version: deposit.version, correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/deposits/:id/receive', { preHandler: [auth.authenticate, auth.requireCapability('deposit.receive')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({
      expectedVersion: z.number().int().positive(),
      receivedAmount: amount,
      bankReference: z.string().min(3).max(200),
      receivedAt: z.string().datetime(),
    }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'deposit.receive',
      requestBody: { id, ...body },
      execute: async () => {
        const currentResult = await client.query<{ id: string; reference: string; state: string; version: number; requested_amount: string; metadata: Record<string, unknown> }>(
          "SELECT id, reference, state, version, requested_amount, metadata FROM cash_movements WHERE id = $1 AND movement_type = 'deposit' FOR UPDATE",
          [id],
        )
        const current = assertFound(currentResult.rows[0], 'Deposit')
        if (current.version !== body.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The deposit changed and must be reviewed again')
        if (!['submitted', 'partially_processed'].includes(current.state)) throw new AppError(409, 'INVALID_STATE', `Deposit cannot be received from ${current.state}`)
        const previousAmount = decimal(String(current.metadata.receivedAmount ?? '0'))
        const newAmount = decimal(body.receivedAmount)
        if (newAmount.lte(0)) throw new AppError(400, 'INVALID_AMOUNT', 'Received amount must be greater than zero')
        const totalReceived = previousAmount.plus(newAmount)
        if (totalReceived.gt(current.requested_amount)) throw new AppError(422, 'DEPOSIT_OVERPAYMENT', 'Total receipts cannot exceed the requested deposit amount')
        const nextState = totalReceived.eq(current.requested_amount) ? 'received' : 'partially_processed'
        const nextVersion = current.version + 1
        const receipts = Array.isArray(current.metadata.receipts) ? current.metadata.receipts : []
        const receipt = { amount: body.receivedAmount, bankReference: body.bankReference, receivedAt: body.receivedAt }
        await client.query(
          `UPDATE cash_movements SET state = $2, version = $3,
             metadata = metadata || $4::jsonb WHERE id = $1`,
          [id, nextState, nextVersion, JSON.stringify({ receivedAmount: totalReceived.toFixed(), bankReference: body.bankReference, receipts: [...receipts, receipt] })],
        )
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'deposit.received', objectType: 'cash_movement', objectId: id, objectVersion: nextVersion, source: 'bank', correlationId, beforeState: { state: current.state, receivedAmount: previousAmount.toFixed() }, afterState: { state: nextState, receivedAmount: totalReceived.toFixed(), receipt } })
        await addOutboxEvent(client, { organizationId: context.organizationId, aggregateType: 'cash_movement', aggregateId: id, aggregateVersion: nextVersion, eventType: 'deposit.received.v1', payload: { depositId: id, reference: current.reference, state: nextState, receivedAmount: totalReceived.toFixed() }, correlationId })
        return { status: 200, body: { id, state: nextState, receivedAmount: totalReceived.toFixed(), version: nextVersion, correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/deposits/:id/verify', { preHandler: [auth.authenticate, auth.requireCapability('deposit.verify')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({
      expectedVersion: z.number().int().positive(),
      verificationReference: z.string().min(3).max(200),
      sourceOfFundsStatus: z.literal('clear'),
      verificationNote: z.string().trim().min(8).max(500),
    }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'deposit.verify',
      requestBody: { id, ...body },
      execute: async () => {
        const currentResult = await client.query<{ id: string; reference: string; state: string; version: number }>(
          "SELECT id, reference, state, version FROM cash_movements WHERE id = $1 AND movement_type = 'deposit' FOR UPDATE",
          [id],
        )
        const current = assertFound(currentResult.rows[0], 'Deposit')
        if (current.version !== body.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The deposit changed and must be reviewed again')
        if (current.state !== 'received') throw new AppError(409, 'INVALID_STATE', `Deposit cannot be verified from ${current.state}`)
        const nextVersion = current.version + 1
        await client.query(
          `UPDATE cash_movements SET state = 'verified', current_approval_stage = 1,
             version = $2, metadata = metadata || $3::jsonb WHERE id = $1`,
          [id, nextVersion, JSON.stringify({ verificationReference: body.verificationReference, sourceOfFundsStatus: body.sourceOfFundsStatus, verificationNote: body.verificationNote })],
        )
        await client.query(
          `INSERT INTO approvals (organization_id, object_type, object_id, object_version, stage, maker_id, policy_version, checklist)
           VALUES ($1, 'deposit', $2, $3, 1, $4, 'deposit-policy-v1', $5::jsonb)`,
          [context.organizationId, id, nextVersion, context.userId, JSON.stringify([{ code: 'bank_receipt', status: 'passed' }, { code: 'source_of_funds', status: 'passed' }, { code: 'investor_compliance', status: 'passed' }])],
        )
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'deposit.verified', objectType: 'cash_movement', objectId: id, objectVersion: nextVersion, reason: body.verificationNote, source: 'cash_operations', correlationId, beforeState: { state: current.state }, afterState: { state: 'verified', verificationReference: body.verificationReference } })
        return { status: 200, body: { id, reference: current.reference, state: 'verified', version: nextVersion, correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/deposits/:id/decision', { preHandler: [auth.authenticate, auth.requireCapability('deposit.approve')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive(), decision: z.enum(['approved', 'returned', 'rejected']), decisionNote: z.string().trim().min(8).max(500), acknowledged: z.literal(true) }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'deposit.decision',
      requestBody: { id, ...body },
      execute: async () => {
        const currentResult = await client.query<{ id: string; reference: string; state: string; version: number; created_by: string }>(
          "SELECT id, reference, state, version, created_by FROM cash_movements WHERE id = $1 AND movement_type = 'deposit' FOR UPDATE",
          [id],
        )
        const current = assertFound(currentResult.rows[0], 'Deposit')
        if (current.version !== body.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The deposit changed and must be reviewed again')
        if (current.state !== 'verified') throw new AppError(409, 'INVALID_STATE', `Deposit cannot be decided from ${current.state}`)
        if (current.created_by === context.userId) throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The deposit maker cannot approve the same request')
        const approvalResult = await client.query<{ id: string; maker_id: string }>(
          "SELECT id, maker_id FROM approvals WHERE object_type = 'deposit' AND object_id = $1 AND decision = 'pending' FOR UPDATE",
          [id],
        )
        const approval = assertFound(approvalResult.rows[0], 'Pending approval')
        if (approval.maker_id === context.userId) throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'Maker and checker must be different users')
        await client.query(
          `UPDATE approvals SET checker_id = $2, decision = $3, reason_code = $3,
                  decision_note = $4, decided_at = now() WHERE id = $1`,
          [approval.id, context.userId, body.decision, body.decisionNote],
        )
        const nextVersion = current.version + 1
        await client.query('UPDATE cash_movements SET state = $2, version = $3 WHERE id = $1', [id, body.decision, nextVersion])
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: `deposit.${body.decision}`, objectType: 'cash_movement', objectId: id, objectVersion: nextVersion, reason: body.decisionNote, source: 'cash_operations', correlationId, beforeState: { state: current.state }, afterState: { state: body.decision } })
        await addOutboxEvent(client, { organizationId: context.organizationId, aggregateType: 'cash_movement', aggregateId: id, aggregateVersion: nextVersion, eventType: `deposit.${body.decision}.v1`, payload: { depositId: id, reference: current.reference, state: body.decision }, correlationId })
        return { status: 200, body: { id, reference: current.reference, state: body.decision, version: nextVersion, correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/deposits/:id/apply', { preHandler: [auth.authenticate, auth.requireCapability('deposit.apply')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive(), effectiveAt: z.string().datetime(), receiptEvidenceHash: z.string().regex(/^[a-f0-9]{64}$/i).optional() }), request)
    const key = requireKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'deposit.apply',
      requestBody: { id, ...body },
      execute: async () => ({ status: 200, body: await applyDeposit(client, { organizationId: context.organizationId, actorId: context.userId, depositId: id, ...body }) }),
    }))
    return sendData(reply, request, result.body, result.status)
  })
}
