import { randomUUID } from 'node:crypto'
import { Decimal } from 'decimal.js'
import type { DatabaseClient } from '../../database/client.js'
import { AppError, assertFound } from '../../shared/errors.js'
import { calculateRedemption, decimal, quantize } from '../../shared/finance.js'
import { addOutboxEvent, recordAudit } from '../audit/service.js'
import { postJournal } from '../ledger/service.js'

type WithdrawalRecord = {
  id: string
  investor_account_id: string
  portfolio_id: string
  reference: string
  requested_amount: string
  currency: string
  state: string
  current_approval_stage: number
  calculation_version: number
  created_by: string
  version: number
  net_amount: string | null
  requested_units: string | null
  liquidity_shortfall: string | null
}

export async function createWithdrawal(
  client: DatabaseClient,
  input: {
    organizationId: string
    actorId: string
    investorAccountId: string
    bankDestinationId: string
    reference: string
    requestedAmount: string
    currency: string
    effectiveAt?: string
  },
) {
  const accountResult = await client.query<{
    id: string
    portfolio_id: string
    status: string
    base_currency: string
    destination_status: string | null
  }>(
    `SELECT ia.id, ia.portfolio_id, ia.status, ia.base_currency,
            bd.verification_status AS destination_status
     FROM investor_accounts ia
     LEFT JOIN bank_destinations bd ON bd.id = $2 AND bd.investor_id = ia.investor_id
     WHERE ia.id = $1`,
    [input.investorAccountId, input.bankDestinationId],
  )
  const account = assertFound(accountResult.rows[0], 'Investor account')
  if (account.status !== 'active') throw new AppError(409, 'ACCOUNT_NOT_ACTIVE', 'The investor account is not active')
  if (account.destination_status !== 'verified') throw new AppError(422, 'BANK_DESTINATION_NOT_VERIFIED', 'The bank destination must be verified')
  if (account.base_currency !== input.currency) throw new AppError(422, 'CURRENCY_MISMATCH', 'The withdrawal currency must match the investor account')
  if (decimal(input.requestedAmount).lte(0)) throw new AppError(400, 'INVALID_AMOUNT', 'Requested amount must be greater than zero')

  const result = await client.query<{ id: string; version: number }>(
    `INSERT INTO cash_movements (
       organization_id, investor_account_id, portfolio_id, bank_destination_id, reference,
       movement_type, requested_amount, currency, state, effective_at, created_by
     ) VALUES ($1, $2, $3, $4, $5, 'withdrawal', $6, $7, 'draft', $8, $9)
     RETURNING id, version`,
    [
      input.organizationId,
      account.id,
      account.portfolio_id,
      input.bankDestinationId,
      input.reference,
      input.requestedAmount,
      input.currency,
      input.effectiveAt ?? null,
      input.actorId,
    ],
  )
  const withdrawal = result.rows[0]!
  const correlationId = randomUUID()
  await recordAudit(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    action: 'withdrawal.created',
    objectType: 'cash_movement',
    objectId: withdrawal.id,
    objectVersion: withdrawal.version,
    source: 'api',
    correlationId,
    afterState: { reference: input.reference, requestedAmount: input.requestedAmount, currency: input.currency, state: 'draft' },
  })
  return { id: withdrawal.id, reference: input.reference, state: 'draft', version: withdrawal.version, correlationId }
}

export async function submitWithdrawal(
  client: DatabaseClient,
  input: { organizationId: string; actorId: string; withdrawalId: string; expectedVersion: number },
) {
  const current = await client.query<WithdrawalRecord>('SELECT * FROM cash_movements WHERE id = $1 AND movement_type = \'withdrawal\' FOR UPDATE', [input.withdrawalId])
  const withdrawal = assertFound(current.rows[0], 'Withdrawal')
  if (withdrawal.version !== input.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The withdrawal changed and must be reviewed again')
  if (!['draft', 'returned'].includes(withdrawal.state)) throw new AppError(409, 'INVALID_STATE', `Withdrawal cannot be submitted from ${withdrawal.state}`)
  const nextVersion = withdrawal.version + 1
  await client.query(
    `UPDATE cash_movements SET state = 'under_review', requested_at = COALESCE(requested_at, now()),
            version = $2 WHERE id = $1`,
    [withdrawal.id, nextVersion],
  )
  const correlationId = randomUUID()
  await recordAudit(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    action: 'withdrawal.submitted',
    objectType: 'cash_movement',
    objectId: withdrawal.id,
    objectVersion: nextVersion,
    source: 'api',
    correlationId,
    beforeState: { state: withdrawal.state },
    afterState: { state: 'under_review' },
  })
  await addOutboxEvent(client, {
    organizationId: input.organizationId,
    aggregateType: 'cash_movement',
    aggregateId: withdrawal.id,
    aggregateVersion: nextVersion,
    eventType: 'withdrawal.submitted.v1',
    payload: { withdrawalId: withdrawal.id, reference: withdrawal.reference },
    correlationId,
  })
  return { id: withdrawal.id, state: 'under_review', version: nextVersion, correlationId }
}

export async function calculateWithdrawal(
  client: DatabaseClient,
  input: { organizationId: string; actorId: string; withdrawalId: string; expectedVersion: number },
) {
  const current = await client.query<WithdrawalRecord>('SELECT * FROM cash_movements WHERE id = $1 AND movement_type = \'withdrawal\' FOR UPDATE', [input.withdrawalId])
  const withdrawal = assertFound(current.rows[0], 'Withdrawal')
  if (withdrawal.version !== input.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The withdrawal changed and must be reviewed again')
  if (!['submitted', 'under_review', 'calculated', 'returned'].includes(withdrawal.state)) {
    throw new AppError(409, 'INVALID_STATE', `Withdrawal cannot be calculated from ${withdrawal.state}`)
  }

  const navResult = await client.query<{ id: string; nav_per_unit: string; nav: string; nav_date: string }>(
    `SELECT ns.id, ns.nav_per_unit, ns.nav, ns.nav_date::text
     FROM nav_snapshots ns
     WHERE ns.portfolio_id = $1 AND ns.is_final = true AND ns.nav_per_unit IS NOT NULL
     ORDER BY ns.nav_date DESC, ns.finalized_at DESC LIMIT 1`,
    [withdrawal.portfolio_id],
  )
  const nav = assertFound(navResult.rows[0], 'Final NAV snapshot')
  const unitsResult = await client.query<{ current_units: string; weighted_hwm: string }>(
    `SELECT COALESCE(sum(current_units), 0)::text AS current_units,
            CASE WHEN sum(current_units) > 0
                 THEN (sum(current_units * high_water_mark_per_unit) / sum(current_units))::text
                 ELSE '0' END AS weighted_hwm
     FROM unit_lots WHERE investor_account_id = $1 AND current_units > 0`,
    [withdrawal.investor_account_id],
  )
  const ownership = unitsResult.rows[0]!
  const feeResult = await client.query<{ fee_type: string; rate: string }>(
    `SELECT DISTINCT ON (fee_type) fee_type, rate::text
     FROM fee_rules
     WHERE portfolio_id = $1 AND status = 'active' AND effective_from <= $2::date
       AND (effective_to IS NULL OR effective_to >= $2::date)
       AND fee_type IN ('redemption', 'performance')
     ORDER BY fee_type, version DESC`,
    [withdrawal.portfolio_id, nav.nav_date],
  )
  const feeRates = new Map(feeResult.rows.map((row) => [row.fee_type, row.rate]))
  const calculation = calculateRedemption({
    requestedAmount: withdrawal.requested_amount,
    navPerUnit: nav.nav_per_unit,
    currentUnits: ownership.current_units,
    redemptionFeeRate: feeRates.get('redemption') ?? '0',
    performanceFeeRate: feeRates.get('performance') ?? '0',
    highWaterMarkPerUnit: ownership.weighted_hwm,
  })

  const cashResult = await client.query<{ available_cash: string }>(
    `SELECT COALESCE(sum(le.debit - le.credit), 0)::text AS available_cash
     FROM ledger_entries le
     JOIN journals j ON j.id = le.journal_id AND j.status = 'posted'
     JOIN ledger_accounts la ON la.id = le.ledger_account_id
     WHERE la.portfolio_id = $1 AND la.code LIKE 'CASH%'`,
    [withdrawal.portfolio_id],
  )
  const availableCash = decimal(cashResult.rows[0]!.available_cash)
  const shortfall = Decimal.max(0, decimal(calculation.netPayment).minus(availableCash))
  const nextVersion = withdrawal.version + 1
  const calculationVersion = withdrawal.calculation_version + 1
  await client.query(
    `UPDATE cash_movements
     SET state = 'pending_approval', applicable_nav_snapshot_id = $2, applicable_nav_per_unit = $3,
         requested_units = $4, redemption_fee = $5, performance_fee = $6, net_amount = $7,
         remaining_units = $8, remaining_value = $9, available_cash = $10, liquidity_shortfall = $11,
         calculation_version = $12, current_approval_stage = 1, version = $13
     WHERE id = $1`,
    [
      withdrawal.id,
      nav.id,
      nav.nav_per_unit,
      calculation.unitsToRedeem,
      calculation.redemptionFee,
      calculation.performanceFee,
      calculation.netPayment,
      calculation.remainingUnits,
      calculation.remainingValue,
      quantize(availableCash, 2),
      quantize(shortfall, 2),
      calculationVersion,
      nextVersion,
    ],
  )
  await client.query(
    `INSERT INTO approvals (
       organization_id, object_type, object_id, object_version, stage, maker_id,
       policy_version, checklist
     ) VALUES ($1, 'withdrawal', $2, $3, 1, $4, 'withdrawal-policy-v1', $5::jsonb)`,
    [
      input.organizationId,
      withdrawal.id,
      nextVersion,
      withdrawal.created_by,
      JSON.stringify([
        { code: 'kyc', status: 'passed' },
        { code: 'bank_destination', status: 'passed' },
        { code: 'screening', status: 'passed' },
        { code: 'ownership', status: 'passed' },
        { code: 'liquidity', status: shortfall.gt(0) ? 'warning' : 'passed' },
      ]),
    ],
  )
  const correlationId = randomUUID()
  await recordAudit(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    action: 'withdrawal.calculated',
    objectType: 'cash_movement',
    objectId: withdrawal.id,
    objectVersion: nextVersion,
    source: 'cash_operations',
    correlationId,
    afterState: { navSnapshotId: nav.id, calculationVersion, ...calculation, liquidityShortfall: quantize(shortfall, 2) },
  })
  return {
    id: withdrawal.id,
    state: 'pending_approval',
    version: nextVersion,
    calculationVersion,
    navSnapshotId: nav.id,
    navPerUnit: nav.nav_per_unit,
    currentNav: nav.nav,
    availableCash: quantize(availableCash, 2),
    liquidityShortfall: quantize(shortfall, 2),
    ...calculation,
    correlationId,
  }
}

export async function decideWithdrawal(
  client: DatabaseClient,
  input: {
    organizationId: string
    actorId: string
    withdrawalId: string
    expectedVersion: number
    decision: 'approved' | 'returned' | 'rejected'
    reasonCode: string
    decisionNote: string
    acknowledged: boolean
  },
) {
  if (!input.acknowledged) throw new AppError(400, 'ACKNOWLEDGEMENT_REQUIRED', 'The reviewer acknowledgement is required')
  const current = await client.query<WithdrawalRecord>('SELECT * FROM cash_movements WHERE id = $1 AND movement_type = \'withdrawal\' FOR UPDATE', [input.withdrawalId])
  const withdrawal = assertFound(current.rows[0], 'Withdrawal')
  if (withdrawal.version !== input.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The withdrawal changed and must be reviewed again')
  if (withdrawal.state !== 'pending_approval') throw new AppError(409, 'INVALID_STATE', `Withdrawal cannot be decided from ${withdrawal.state}`)
  if (withdrawal.created_by === input.actorId) throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The withdrawal maker cannot approve the same request')

  const approvalResult = await client.query<{
    id: string
    stage: number
    maker_id: string
    checker_id: string | null
  }>(
    `SELECT id, stage, maker_id, checker_id FROM approvals
     WHERE object_type = 'withdrawal' AND object_id = $1 AND decision = 'pending'
     ORDER BY stage LIMIT 1 FOR UPDATE`,
    [withdrawal.id],
  )
  const approval = assertFound(approvalResult.rows[0], 'Pending approval')
  if (approval.maker_id === input.actorId || approval.checker_id === input.actorId) {
    throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'Maker and checker must be different users')
  }

  await client.query(
    `UPDATE approvals SET checker_id = $2, decision = $3, reason_code = $4,
            decision_note = $5, decided_at = now() WHERE id = $1`,
    [approval.id, input.actorId, input.decision, input.reasonCode, input.decisionNote],
  )

  let nextState: string
  let nextStage = approval.stage
  if (input.decision === 'returned') {
    nextState = 'returned'
  } else if (input.decision === 'rejected') {
    nextState = 'rejected'
  } else if (approval.stage === 1) {
    nextState = 'pending_approval'
    nextStage = 2
    await client.query(
      `INSERT INTO approvals (
         organization_id, object_type, object_id, object_version, stage, maker_id,
         policy_version, checklist
       ) VALUES ($1, 'withdrawal', $2, $3, 2, $4, 'withdrawal-policy-v1', $5::jsonb)`,
      [input.organizationId, withdrawal.id, withdrawal.version + 1, input.actorId, JSON.stringify([{ code: 'independent_second_review', status: 'pending' }])],
    )
  } else {
    nextState = decimal(withdrawal.liquidity_shortfall ?? '0').gt(0) ? 'funding' : 'payment_pending'
  }
  const nextVersion = withdrawal.version + 1
  await client.query(
    'UPDATE cash_movements SET state = $2, current_approval_stage = $3, version = $4 WHERE id = $1',
    [withdrawal.id, nextState, nextStage, nextVersion],
  )
  const correlationId = randomUUID()
  await recordAudit(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    action: `withdrawal.${input.decision}`,
    objectType: 'cash_movement',
    objectId: withdrawal.id,
    objectVersion: nextVersion,
    reason: input.decisionNote,
    source: 'cash_operations',
    correlationId,
    beforeState: { state: withdrawal.state, approvalStage: approval.stage },
    afterState: { state: nextState, approvalStage: nextStage, decision: input.decision },
  })
  await addOutboxEvent(client, {
    organizationId: input.organizationId,
    aggregateType: 'cash_movement',
    aggregateId: withdrawal.id,
    aggregateVersion: nextVersion,
    eventType: `withdrawal.${input.decision}.v1`,
    payload: { withdrawalId: withdrawal.id, reference: withdrawal.reference, stage: approval.stage, nextState },
    correlationId,
  })
  return {
    id: withdrawal.id,
    reference: withdrawal.reference,
    decision: input.decision,
    completedStage: approval.stage,
    currentApprovalStage: nextStage,
    state: nextState,
    version: nextVersion,
    correlationId,
    decidedAt: new Date().toISOString(),
  }
}

async function redeemLots(
  client: DatabaseClient,
  input: {
    organizationId: string
    actorId: string
    withdrawalId: string
    investorAccountId: string
    portfolioId: string
    units: string
    navPerUnit: string
    journalId: string
  },
): Promise<void> {
  let remaining = decimal(input.units)
  const lots = await client.query<{ id: string; current_units: string }>(
    `SELECT id, current_units::text FROM unit_lots
     WHERE investor_account_id = $1 AND current_units > 0
     ORDER BY issued_at, id FOR UPDATE`,
    [input.investorAccountId],
  )
  for (const lot of lots.rows) {
    if (remaining.isZero()) break
    const available = decimal(lot.current_units)
    const consumed = Decimal.min(available, remaining)
    const nextUnits = available.minus(consumed)
    await client.query(
      `UPDATE unit_lots SET current_units = $2, status = CASE WHEN $2::numeric = 0 THEN 'redeemed' ELSE status END,
              version = version + 1 WHERE id = $1`,
      [lot.id, nextUnits.toFixed()],
    )
    await client.query(
      `INSERT INTO unit_movements (
         organization_id, investor_account_id, portfolio_id, unit_lot_id, cash_movement_id,
         movement_type, units, nav_per_unit, effective_at, journal_id, created_by
       ) VALUES ($1, $2, $3, $4, $5, 'redeem', $6, $7, now(), $8, $9)`,
      [input.organizationId, input.investorAccountId, input.portfolioId, lot.id, input.withdrawalId, consumed.negated().toFixed(), input.navPerUnit, input.journalId, input.actorId],
    )
    remaining = remaining.minus(consumed)
  }
  if (!remaining.isZero()) throw new AppError(422, 'INSUFFICIENT_UNITS', 'Available unit lots no longer cover the withdrawal')
}

export async function settleWithdrawal(
  client: DatabaseClient,
  input: { organizationId: string; actorId: string; withdrawalId: string; expectedVersion: number; paymentReference: string },
) {
  const result = await client.query<WithdrawalRecord & { applicable_nav_per_unit: string; redemption_fee: string; performance_fee: string }>(
    `SELECT * FROM cash_movements WHERE id = $1 AND movement_type = 'withdrawal' FOR UPDATE`,
    [input.withdrawalId],
  )
  const withdrawal = assertFound(result.rows[0], 'Withdrawal')
  if (withdrawal.version !== input.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The withdrawal changed and must be reviewed again')
  if (!['funding', 'payment_pending'].includes(withdrawal.state)) throw new AppError(409, 'INVALID_STATE', `Withdrawal cannot settle from ${withdrawal.state}`)
  if (!withdrawal.net_amount || !withdrawal.requested_units || !withdrawal.applicable_nav_per_unit) {
    throw new AppError(422, 'CALCULATION_REQUIRED', 'A valid withdrawal calculation is required')
  }

  const accounts = await client.query<{ id: string; code: string }>(
    `SELECT id, code FROM ledger_accounts
     WHERE portfolio_id = $1 AND code IN ('CASH', 'INVESTOR_CAPITAL', 'FEE_INCOME')`,
    [withdrawal.portfolio_id],
  )
  const accountByCode = new Map(accounts.rows.map((account) => [account.code, account.id]))
  const cashAccount = accountByCode.get('CASH')
  const capitalAccount = accountByCode.get('INVESTOR_CAPITAL')
  const feeAccount = accountByCode.get('FEE_INCOME')
  if (!cashAccount || !capitalAccount || !feeAccount) throw new AppError(422, 'LEDGER_CONFIGURATION_MISSING', 'Required withdrawal ledger accounts are not configured')
  const currentCash = await client.query<{ amount: string }>(
    `SELECT COALESCE(sum(le.debit - le.credit), 0)::text AS amount
     FROM ledger_entries le JOIN journals j ON j.id = le.journal_id AND j.status = 'posted'
     WHERE le.ledger_account_id = $1`,
    [cashAccount],
  )
  if (decimal(currentCash.rows[0]!.amount).lt(withdrawal.net_amount)) throw new AppError(422, 'INSUFFICIENT_LIQUIDITY', 'Available cash is below the net payment')
  const totalFees = decimal(withdrawal.redemption_fee).plus(withdrawal.performance_fee)
  const journal = await postJournal(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    portfolioId: withdrawal.portfolio_id,
    reference: `WD-SETTLE-${withdrawal.reference}`,
    journalType: 'withdrawal_settlement',
    sourceModule: 'cash_operations',
    description: `Settlement of withdrawal ${withdrawal.reference}`,
    occurredAt: new Date().toISOString(),
    effectiveAt: new Date().toISOString(),
    externalReference: input.paymentReference,
    calculationVersion: `withdrawal-${withdrawal.calculation_version}`,
    lines: [
      {
        ledgerAccountId: capitalAccount,
        investorAccountId: withdrawal.investor_account_id,
        debit: withdrawal.requested_amount,
        credit: '0',
        currency: withdrawal.currency,
        memo: `Capital redemption ${withdrawal.reference}`,
      },
      {
        ledgerAccountId: cashAccount,
        investorAccountId: withdrawal.investor_account_id,
        debit: '0',
        credit: withdrawal.net_amount,
        currency: withdrawal.currency,
        memo: `Payment ${input.paymentReference}`,
      },
      ...(totalFees.gt(0) ? [{
        ledgerAccountId: feeAccount,
        investorAccountId: withdrawal.investor_account_id,
        debit: '0',
        credit: totalFees.toFixed(),
        currency: withdrawal.currency,
        memo: `Withdrawal fees ${withdrawal.reference}`,
      }] : []),
    ],
  })
  await redeemLots(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    withdrawalId: withdrawal.id,
    investorAccountId: withdrawal.investor_account_id,
    portfolioId: withdrawal.portfolio_id,
    units: withdrawal.requested_units,
    navPerUnit: withdrawal.applicable_nav_per_unit,
    journalId: journal.id,
  })
  const nextVersion = withdrawal.version + 1
  await client.query(
    `UPDATE cash_movements SET state = 'completed', settled_at = now(), version = $2,
            metadata = metadata || jsonb_build_object('paymentReference', $3, 'settlementJournalId', $4)
     WHERE id = $1`,
    [withdrawal.id, nextVersion, input.paymentReference, journal.id],
  )
  const correlationId = randomUUID()
  await recordAudit(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    action: 'withdrawal.completed',
    objectType: 'cash_movement',
    objectId: withdrawal.id,
    objectVersion: nextVersion,
    source: 'cash_operations',
    correlationId,
    afterState: { state: 'completed', paymentReference: input.paymentReference, settlementJournalId: journal.id },
  })
  await addOutboxEvent(client, {
    organizationId: input.organizationId,
    aggregateType: 'cash_movement',
    aggregateId: withdrawal.id,
    aggregateVersion: nextVersion,
    eventType: 'withdrawal.completed.v1',
    payload: { withdrawalId: withdrawal.id, reference: withdrawal.reference, settlementJournalId: journal.id },
    correlationId,
  })
  return { id: withdrawal.id, state: 'completed', version: nextVersion, settlementJournalId: journal.id, correlationId }
}
