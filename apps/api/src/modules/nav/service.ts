import { createHash, randomUUID } from 'node:crypto'
import { Decimal } from 'decimal.js'
import type { DatabaseClient } from '../../database/client.js'
import { AppError, assertFound } from '../../shared/errors.js'
import { calculateNav, decimal, quantize } from '../../shared/finance.js'
import { addOutboxEvent, recordAudit } from '../audit/service.js'

type PositionValuationRow = {
  position_id: string
  instrument_id: string
  symbol: string
  quantity: string
  contract_multiplier: string
  quote_currency: string
  price: string | null
  price_observation_id: string | null
  price_quality: string | null
  fx_rate: string | null
  fx_observation_id: string | null
  fx_quality: string | null
}

type LedgerCategoryRow = {
  category: 'cash' | 'receivable' | 'liability' | 'expense' | 'fee'
  amount: string
}

export type CalculateNavInput = {
  organizationId: string
  actorId: string
  portfolioId: string
  navDate: string
  valuationAt: string
  policyVersion: string
  correlationId?: string
}

export async function calculateNavRun(client: DatabaseClient, input: CalculateNavInput) {
  const portfolioResult = await client.query<{
    id: string
    base_currency: string
    accounting_model: string
  }>('SELECT id, base_currency, accounting_model FROM portfolios WHERE id = $1 AND status = \'active\' FOR SHARE', [input.portfolioId])
  const portfolio = assertFound(portfolioResult.rows[0], 'Portfolio')
  const correlationId = input.correlationId ?? randomUUID()
  const versionResult = await client.query<{ version: number }>(
    'SELECT COALESCE(max(version), 0)::integer + 1 AS version FROM nav_runs WHERE portfolio_id = $1 AND nav_date = $2',
    [portfolio.id, input.navDate],
  )
  const version = versionResult.rows[0]!.version
  const inputVersion = createHash('sha256')
    .update(`${portfolio.id}:${input.navDate}:${input.valuationAt}:${input.policyVersion}:${version}`)
    .digest('hex')

  const runResult = await client.query<{ id: string }>(
    `INSERT INTO nav_runs (
       organization_id, portfolio_id, valuation_at, nav_date, status, input_version,
       policy_version, initiated_by, version
     ) VALUES ($1, $2, $3, $4, 'calculating', $5, $6, $7, $8) RETURNING id`,
    [input.organizationId, portfolio.id, input.valuationAt, input.navDate, inputVersion, input.policyVersion, input.actorId, version],
  )
  const runId = runResult.rows[0]!.id

  const positionResult = await client.query<PositionValuationRow>(
    `SELECT p.id AS position_id, p.instrument_id, i.symbol, p.quantity, i.contract_multiplier,
            i.quote_currency, price.value AS price, price.id AS price_observation_id,
            price.quality_status AS price_quality,
            CASE WHEN i.quote_currency = $2 THEN '1' ELSE fx.rate::text END AS fx_rate,
            fx.id AS fx_observation_id,
            CASE WHEN i.quote_currency = $2 THEN 'fresh' ELSE fx.quality_status END AS fx_quality
     FROM positions p
     JOIN instruments i ON i.id = p.instrument_id
     LEFT JOIN LATERAL (
       SELECT po.id, po.value, po.quality_status
       FROM price_observations po
       WHERE po.instrument_id = p.instrument_id AND po.as_of <= $3 AND po.approval_status = 'approved'
       ORDER BY po.as_of DESC, po.created_at DESC LIMIT 1
     ) price ON true
     LEFT JOIN LATERAL (
       SELECT fo.id, fo.rate, fo.quality_status
       FROM fx_observations fo
       WHERE fo.base_currency = i.quote_currency AND fo.quote_currency = $2 AND fo.as_of <= $3 AND fo.approval_status = 'approved'
       ORDER BY fo.as_of DESC, fo.created_at DESC LIMIT 1
     ) fx ON i.quote_currency <> $2
     WHERE p.portfolio_id = $1 AND p.quantity <> 0`,
    [portfolio.id, portfolio.base_currency, input.valuationAt],
  )

  let assets = new Decimal(0)
  let materialExceptions = 0
  let exceptionCount = 0
  const components: Array<{
    type: string
    instrumentId: string
    quantity: string
    price: string | null
    priceObservationId: string | null
    localCurrency: string
    localValue: string
    fxRate: string
    fxObservationId: string | null
    baseValue: string
    quality: string
    metadata: unknown
  }> = []

  for (const position of positionResult.rows) {
    const missingPrice = position.price === null
    const missingFx = position.quote_currency !== portfolio.base_currency && position.fx_rate === null
    const invalidQuality = ['stale', 'invalid'].includes(position.price_quality ?? '') || ['stale', 'invalid'].includes(position.fx_quality ?? '')
    if (missingPrice || missingFx || invalidQuality) {
      exceptionCount += 1
      materialExceptions += 1
    }
    const price = position.price === null ? new Decimal(0) : decimal(position.price)
    const fxRate = position.fx_rate === null ? new Decimal(0) : decimal(position.fx_rate)
    const localValue = decimal(position.quantity).times(price).times(position.contract_multiplier)
    const baseValue = localValue.times(fxRate)
    if (!missingPrice && !missingFx && !invalidQuality) assets = assets.plus(baseValue)
    components.push({
      type: 'asset',
      instrumentId: position.instrument_id,
      quantity: position.quantity,
      price: position.price,
      priceObservationId: position.price_observation_id,
      localCurrency: position.quote_currency,
      localValue: quantize(localValue, 18),
      fxRate: quantize(fxRate, 18),
      fxObservationId: position.fx_observation_id,
      baseValue: quantize(baseValue, 18),
      quality: missingPrice || missingFx ? 'missing' : invalidQuality ? 'stale' : 'fresh',
      metadata: { symbol: position.symbol, positionId: position.position_id },
    })
  }

  const ledgerResult = await client.query<LedgerCategoryRow>(
    `WITH balances AS (
       SELECT la.account_type, la.code,
              COALESCE(sum(le.debit - le.credit) FILTER (WHERE j.id IS NOT NULL), 0) AS debit_balance,
              COALESCE(sum(le.credit - le.debit) FILTER (WHERE j.id IS NOT NULL), 0) AS credit_balance
       FROM ledger_accounts la
       LEFT JOIN ledger_entries le ON le.ledger_account_id = la.id
       LEFT JOIN journals j ON j.id = le.journal_id AND j.status = 'posted' AND j.effective_at <= $2
       WHERE la.portfolio_id = $1
       GROUP BY la.id
     )
     SELECT CASE
              WHEN account_type = 'asset' AND code LIKE 'CASH%' THEN 'cash'
              WHEN account_type = 'asset' AND code LIKE 'RECEIVABLE%' THEN 'receivable'
              WHEN account_type = 'liability' AND code LIKE 'FEE_PAYABLE%' THEN 'fee'
              WHEN account_type = 'liability' AND code LIKE 'EXPENSE_PAYABLE%' THEN 'expense'
              WHEN account_type = 'liability' THEN 'liability'
            END AS category,
            CASE WHEN account_type = 'asset' THEN debit_balance ELSE credit_balance END::text AS amount
     FROM balances
     WHERE (account_type = 'asset' AND (code LIKE 'CASH%' OR code LIKE 'RECEIVABLE%')) OR account_type = 'liability'`,
    [portfolio.id, input.valuationAt],
  )
  const totals: Record<LedgerCategoryRow['category'], Decimal> = {
    cash: new Decimal(0),
    receivable: new Decimal(0),
    liability: new Decimal(0),
    expense: new Decimal(0),
    fee: new Decimal(0),
  }
  for (const row of ledgerResult.rows) totals[row.category] = totals[row.category].plus(row.amount ?? 0)

  const unitsResult = await client.query<{ units: string }>(
    'SELECT COALESCE(sum(current_units), 0)::text AS units FROM unit_lots WHERE portfolio_id = $1 AND current_units > 0',
    [portfolio.id],
  )
  const units = decimal(unitsResult.rows[0]!.units)
  const nav = calculateNav({
    cash: totals.cash.toFixed(),
    assets: assets.toFixed(),
    receivables: totals.receivable.toFixed(),
    liabilities: totals.liability.toFixed(),
    accruedExpenses: totals.expense.toFixed(),
    accruedFees: totals.fee.toFixed(),
    ...(units.gt(0) ? { unitsOutstanding: units.toFixed() } : {}),
  })

  const calculationPayload = {
    portfolioId: portfolio.id,
    navDate: input.navDate,
    valuationAt: input.valuationAt,
    inputVersion,
    totals: {
      cash: totals.cash.toFixed(),
      assets: assets.toFixed(),
      receivables: totals.receivable.toFixed(),
      liabilities: totals.liability.toFixed(),
      accruedExpenses: totals.expense.toFixed(),
      accruedFees: totals.fee.toFixed(),
      units: units.toFixed(),
    },
    components,
  }
  const calculationHash = createHash('sha256').update(JSON.stringify(calculationPayload)).digest('hex')
  const snapshotResult = await client.query<{ id: string }>(
    `INSERT INTO nav_snapshots (
       organization_id, nav_run_id, portfolio_id, nav_date, currency, cash, assets, receivables,
       liabilities, accrued_expenses, accrued_fees, nav, units_outstanding, nav_per_unit,
       calculation_hash
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     RETURNING id`,
    [
      input.organizationId,
      runId,
      portfolio.id,
      input.navDate,
      portfolio.base_currency,
      totals.cash.toFixed(),
      assets.toFixed(),
      totals.receivable.toFixed(),
      totals.liability.toFixed(),
      totals.expense.toFixed(),
      totals.fee.toFixed(),
      nav.nav,
      units.gt(0) ? units.toFixed() : null,
      nav.navPerUnit,
      calculationHash,
    ],
  )
  const snapshotId = snapshotResult.rows[0]!.id
  for (const component of components) {
    await client.query(
      `INSERT INTO valuation_components (
         organization_id, nav_snapshot_id, component_type, instrument_id, quantity, price,
         price_observation_id, local_currency, local_value, fx_rate, fx_observation_id,
         base_value, quality_status, metadata
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)`,
      [
        input.organizationId,
        snapshotId,
        component.type,
        component.instrumentId,
        component.quantity,
        component.price,
        component.priceObservationId,
        component.localCurrency,
        component.localValue,
        component.fxRate,
        component.fxObservationId,
        component.baseValue,
        component.quality,
        JSON.stringify(component.metadata),
      ],
    )
  }
  await client.query(
    `UPDATE nav_runs SET status = 'review', exception_count = $2, material_exception_count = $3,
            version = version + 1 WHERE id = $1`,
    [runId, exceptionCount, materialExceptions],
  )
  await recordAudit(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    action: 'nav.calculated',
    objectType: 'nav_run',
    objectId: runId,
    objectVersion: version + 1,
    source: 'valuation',
    correlationId,
    afterState: { snapshotId, nav: nav.nav, navPerUnit: nav.navPerUnit, exceptionCount, materialExceptions },
  })
  await addOutboxEvent(client, {
    organizationId: input.organizationId,
    aggregateType: 'nav_run',
    aggregateId: runId,
    aggregateVersion: version + 1,
    eventType: 'nav.calculated.v1',
    payload: { runId, snapshotId, portfolioId: portfolio.id, navDate: input.navDate, materialExceptions },
    correlationId,
  })
  return { runId, snapshotId, version: version + 1, status: 'review', ...nav, exceptionCount, materialExceptionCount: materialExceptions, calculationHash }
}

export async function finalizeNavRun(
  client: DatabaseClient,
  input: { organizationId: string; actorId: string; navRunId: string; expectedVersion: number; decisionNote: string },
) {
  const runResult = await client.query<{
    id: string
    portfolio_id: string
    status: string
    initiated_by: string
    material_exception_count: number
    version: number
  }>('SELECT id, portfolio_id, status, initiated_by, material_exception_count, version FROM nav_runs WHERE id = $1 FOR UPDATE', [input.navRunId])
  const run = assertFound(runResult.rows[0], 'NAV run')
  if (run.version !== input.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The NAV run changed and must be reviewed again')
  if (run.initiated_by === input.actorId) throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The NAV maker cannot finalize the same run')
  if (run.status !== 'review' && run.status !== 'pending_approval') throw new AppError(409, 'INVALID_STATE', `NAV cannot be finalized from ${run.status}`)
  if (run.material_exception_count > 0) throw new AppError(422, 'NAV_EXCEPTIONS_BLOCK_FINALIZATION', 'Material valuation exceptions must be resolved')

  const snapshotResult = await client.query<{ id: string; calculation_hash: string; nav: string }>(
    'UPDATE nav_snapshots SET is_final = true, finalized_at = now() WHERE nav_run_id = $1 AND is_final = false RETURNING id, calculation_hash, nav',
    [run.id],
  )
  const snapshot = assertFound(snapshotResult.rows[0], 'NAV snapshot')
  const nextVersion = run.version + 1
  await client.query(
    `UPDATE nav_runs SET status = 'finalized', finalized_by = $2, finalized_at = now(),
            version = $3 WHERE id = $1`,
    [run.id, input.actorId, nextVersion],
  )
  const correlationId = randomUUID()
  await recordAudit(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    action: 'nav.finalized',
    objectType: 'nav_run',
    objectId: run.id,
    objectVersion: nextVersion,
    reason: input.decisionNote,
    source: 'valuation',
    correlationId,
    afterState: { snapshotId: snapshot.id, calculationHash: snapshot.calculation_hash, status: 'finalized' },
  })
  await addOutboxEvent(client, {
    organizationId: input.organizationId,
    aggregateType: 'nav_run',
    aggregateId: run.id,
    aggregateVersion: nextVersion,
    eventType: 'nav.finalized.v1',
    payload: { runId: run.id, snapshotId: snapshot.id, portfolioId: run.portfolio_id, nav: snapshot.nav },
    correlationId,
  })
  return { runId: run.id, snapshotId: snapshot.id, status: 'finalized', version: nextVersion, calculationHash: snapshot.calculation_hash }
}
