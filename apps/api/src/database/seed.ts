import { randomUUID } from 'node:crypto'
import { Decimal } from 'decimal.js'
import { loadConfig } from '../config.js'
import { Database, type DatabaseClient } from './client.js'
import { encryptSecret, hashPassword } from '../shared/crypto.js'
import { postJournal } from '../modules/ledger/service.js'

const NIL_ACTOR = '00000000-0000-0000-0000-000000000000'

const ADMIN_CAPABILITIES = ['*']
const OPERATOR_CAPABILITIES = [
  'dashboard.read', 'portfolio.read', 'portfolio.create', 'investor.read', 'investor.create',
  'investor.account.create', 'investor.bank.create', 'market_data.read', 'market_data.write',
  'trading.read', 'order.create', 'order.submit', 'execution.record', 'allocation.finalize',
  'ledger.read', 'ledger.post', 'nav.read', 'nav.calculate', 'fee.read', 'fee.rule.create',
  'fee.calculate', 'withdrawal.read', 'withdrawal.request', 'withdrawal.review',
  'subscription.read', 'subscription.request', 'risk.read', 'risk.evaluate',
  'deposit.read', 'deposit.request', 'deposit.receive', 'deposit.verify', 'deposit.apply',
  'performance.read', 'notification.read',
  'compliance.read', 'compliance.manage', 'reconciliation.read', 'reconciliation.run',
  'report.read', 'report.generate', 'audit.read',
]
const CHECKER_CAPABILITIES = [
  'dashboard.read', 'portfolio.read', 'investor.read', 'investor.bank.verify', 'market_data.read',
  'price.override', 'price.override.approve', 'trading.read', 'ledger.read', 'ledger.adjust',
  'nav.read', 'nav.finalize', 'fee.read', 'fee.rule.approve', 'fee.post', 'withdrawal.read',
  'withdrawal.review', 'withdrawal.approve', 'withdrawal.settle', 'reconciliation.read',
  'subscription.read', 'subscription.approve', 'subscription.settle', 'risk.read', 'risk.approve',
  'deposit.read', 'deposit.approve', 'deposit.apply', 'performance.read', 'notification.read',
  'risk.resolve', 'compliance.read', 'compliance.manage', 'reconciliation.resolve',
  'report.read', 'report.publish', 'audit.read',
]
const INVESTOR_CAPABILITIES = ['portal.read', 'portal.deposit.request', 'portal.withdrawal.request', 'notification.read']

async function upsertRole(client: DatabaseClient, organizationId: string, code: string, name: string, capabilities: string[]) {
  const roleResult = await client.query<{ id: string }>(
    `INSERT INTO roles (organization_id, code, name, is_system)
     VALUES ($1, $2, $3, true)
     ON CONFLICT (organization_id, code, version) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [organizationId, code, name],
  )
  const roleId = roleResult.rows[0]!.id
  await client.query('DELETE FROM role_capabilities WHERE role_id = $1', [roleId])
  for (const capability of capabilities) {
    await client.query('INSERT INTO role_capabilities (organization_id, role_id, capability) VALUES ($1, $2, $3)', [organizationId, roleId, capability])
  }
  return roleId
}

async function upsertUser(
  client: DatabaseClient,
  input: { organizationId: string; email: string; name: string; passwordHash: string; roleId: string },
) {
  const userResult = await client.query<{ id: string }>(
    `INSERT INTO users (organization_id, email, display_name, password_hash, status)
     VALUES ($1, $2, $3, $4, 'active')
     ON CONFLICT (organization_id, email)
     DO UPDATE SET display_name = EXCLUDED.display_name, password_hash = EXCLUDED.password_hash,
                   status = 'active', failed_login_count = 0, locked_until = NULL
     RETURNING id`,
    [input.organizationId, input.email, input.name, input.passwordHash],
  )
  const userId = userResult.rows[0]!.id
  await client.query(
    `INSERT INTO memberships (organization_id, user_id, role_id)
     VALUES ($1, $2, $3) ON CONFLICT (organization_id, user_id, role_id) DO UPDATE SET status = 'active'`,
    [input.organizationId, userId, input.roleId],
  )
  return userId
}

async function seedPortfolio(
  client: DatabaseClient,
  input: {
    organizationId: string
    actorId: string
    code: string
    name: string
    strategy: string
    nav: string
    pnl: string
    pnlPercent: string
    cash: string
    exposure: string
    navStatus: string
    priceStatus: string
    reconciliationStatus: string
  },
) {
  const portfolioResult = await client.query<{ id: string }>(
    `INSERT INTO portfolios (
       organization_id, code, name, strategy, accounting_model, base_currency, status, created_by, updated_by
     ) VALUES ($1, $2, $3, $4, 'pooled', 'USD', 'active', $5, $5)
     ON CONFLICT (organization_id, code)
     DO UPDATE SET name = EXCLUDED.name, strategy = EXCLUDED.strategy, status = 'active'
     RETURNING id`,
    [input.organizationId, input.code, input.name, input.strategy, input.actorId],
  )
  const portfolioId = portfolioResult.rows[0]!.id
  const accounts = [
    ['CASH', 'Custody Cash', 'asset'],
    ['INVESTMENTS', 'Investment Assets', 'asset'],
    ['RECEIVABLE', 'Receivables', 'asset'],
    ['INVESTOR_CAPITAL', 'Investor Capital', 'equity'],
    ['FEE_INCOME', 'Fee Income', 'income'],
    ['MANAGEMENT_FEE_EXPENSE', 'Management and Performance Fee Expense', 'expense'],
    ['TRADING_FEE_EXPENSE', 'Trading Fee Expense', 'expense'],
    ['REALIZED_GAIN_LOSS', 'Realized Gain or Loss', 'income'],
    ['FEE_PAYABLE', 'Accrued Fee Payable', 'liability'],
    ['EXPENSE_PAYABLE', 'Accrued Expense Payable', 'liability'],
    ['ROUNDING', 'Rounding and Suspense', 'suspense'],
  ] as const
  for (const [code, name, accountType] of accounts) {
    await client.query(
      `INSERT INTO ledger_accounts (organization_id, portfolio_id, code, name, account_type, currency)
       VALUES ($1, $2, $3, $4, $5, 'USD') ON CONFLICT (organization_id, portfolio_id, code) DO NOTHING`,
      [input.organizationId, portfolioId, code, `${name} — ${input.name}`, accountType],
    )
  }
  await client.query(
    `INSERT INTO portfolio_daily_metrics (
       organization_id, portfolio_id, metric_date, nav, pnl_amount, pnl_percent,
       available_cash, exposure_percent, nav_status, price_status,
       reconciliation_status, currency, calculated_at
     ) VALUES ($1, $2, current_date, $3, $4, $5, $6, $7, $8, $9, $10, 'USD', now())
     ON CONFLICT (portfolio_id, metric_date)
     DO UPDATE SET nav = EXCLUDED.nav, pnl_amount = EXCLUDED.pnl_amount,
                   pnl_percent = EXCLUDED.pnl_percent, available_cash = EXCLUDED.available_cash,
                   exposure_percent = EXCLUDED.exposure_percent, nav_status = EXCLUDED.nav_status,
                   price_status = EXCLUDED.price_status,
                   reconciliation_status = EXCLUDED.reconciliation_status,
                   calculated_at = now()`,
    [input.organizationId, portfolioId, input.nav, input.pnl, input.pnlPercent, input.cash, input.exposure, input.navStatus, input.priceStatus, input.reconciliationStatus],
  )
  const currentNav = new Decimal(input.nav)
  for (let dayOffset = 90; dayOffset >= 1; dayOffset -= 1) {
    const date = new Date()
    date.setUTCDate(date.getUTCDate() - dayOffset)
    const dateString = date.toISOString().slice(0, 10)
    const trend = new Decimal(dayOffset).times('0.00055')
    const cycle = new Decimal((dayOffset % 9) - 4).times('0.0012')
    const historicalNav = currentNav.times(new Decimal(1).minus(trend).plus(cycle))
    const historicalPnl = historicalNav.times(new Decimal((dayOffset % 11) - 5).times('0.0008'))
    const historicalCash = new Decimal(input.cash).times(new Decimal(1).plus(new Decimal((dayOffset % 7) - 3).times('0.01')))
    await client.query(
      `INSERT INTO portfolio_daily_metrics (
         organization_id, portfolio_id, metric_date, nav, pnl_amount, pnl_percent,
         available_cash, exposure_percent, nav_status, price_status,
         reconciliation_status, currency, calculated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'final', $9, $10, 'USD', now())
       ON CONFLICT (portfolio_id, metric_date)
       DO UPDATE SET nav = EXCLUDED.nav, pnl_amount = EXCLUDED.pnl_amount,
                     pnl_percent = EXCLUDED.pnl_percent, available_cash = EXCLUDED.available_cash,
                     exposure_percent = EXCLUDED.exposure_percent, nav_status = EXCLUDED.nav_status,
                     price_status = EXCLUDED.price_status,
                     reconciliation_status = EXCLUDED.reconciliation_status,
                     calculated_at = now()`,
      [
        input.organizationId,
        portfolioId,
        dateString,
        historicalNav.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2),
        historicalPnl.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2),
        historicalPnl.dividedBy(historicalNav).times(100).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toFixed(4),
        historicalCash.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2),
        input.exposure,
        dayOffset % 29 === 0 ? 'stale' : 'fresh',
        dayOffset % 37 === 0 ? 'break' : 'reconciled',
      ],
    )
  }
  return portfolioId
}

async function seed(): Promise<void> {
  const config = loadConfig()
  const required = {
    name: config.BOOTSTRAP_ORGANIZATION_NAME,
    slug: config.BOOTSTRAP_ORGANIZATION_SLUG,
    adminName: config.BOOTSTRAP_ADMIN_NAME,
    adminEmail: config.BOOTSTRAP_ADMIN_EMAIL,
    password: config.BOOTSTRAP_ADMIN_PASSWORD,
  }
  if (Object.values(required).some((value) => !value)) throw new Error('All BOOTSTRAP_* variables are required to seed development data')
  const database = new Database(config)
  try {
    const organizationResult = await database.publicQuery<{ id: string }>(
      `INSERT INTO organizations (name, slug, base_currency, timezone)
       VALUES ($1, $2, 'USD', 'Asia/Tehran')
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, status = 'active'
       RETURNING id`,
      [required.name!, required.slug!],
    )
    const organizationId = organizationResult.rows[0]!.id
    const passwordHash = await hashPassword(required.password!, config.PASSWORD_PEPPER)
    await database.withTenant(organizationId, NIL_ACTOR, async (client) => {
      const adminRole = await upsertRole(client, organizationId, 'organization.admin', 'Organization Administrator', ADMIN_CAPABILITIES)
      const operatorRole = await upsertRole(client, organizationId, 'fund.operator', 'Fund Operations', OPERATOR_CAPABILITIES)
      const checkerRole = await upsertRole(client, organizationId, 'financial.checker', 'Financial Checker', CHECKER_CAPABILITIES)
      const investorRole = await upsertRole(client, organizationId, 'investor.portal', 'Investor Portal', INVESTOR_CAPABILITIES)
      const adminId = await upsertUser(client, { organizationId, email: required.adminEmail!, name: required.adminName!, passwordHash, roleId: adminRole })
      const operatorId = await upsertUser(client, { organizationId, email: 'operator@example.test', name: 'Development Operator', passwordHash, roleId: operatorRole })
      const checkerId = await upsertUser(client, { organizationId, email: 'checker@example.test', name: 'Development Checker', passwordHash, roleId: checkerRole })
      const reviewerId = await upsertUser(client, { organizationId, email: 'reviewer@example.test', name: 'Development Second Reviewer', passwordHash, roleId: checkerRole })
      const investorUserId = await upsertUser(client, { organizationId, email: 'investor@example.test', name: 'Nazanin Farhadi', passwordHash, roleId: investorRole })

      const portfolioData = [
        ['ORION', 'Orion Global Equity', 'Global Equity', '38612340.21', '684920.00', '1.81', '302000.00', '92.3', 'final', 'fresh', 'reconciled'],
        ['ATLAS', 'Atlas Digital Assets', 'Digital Assets', '17845220.77', '593410.00', '3.44', '3602114.58', '78.6', 'pending', 'stale', 'break'],
        ['CASPIAN', 'Caspian Macro Income', 'Macro Income', '15927845.66', '214554.62', '0.77', '2498223.10', '64.1', 'final', 'fresh', 'reconciled'],
        ['MEHR', 'Mehr Gold & FX', 'Gold & FX', '11884023.54', '-5999.38', '-0.05', '1097338.80', '88.7', 'pending', 'fresh', 'reconciled'],
      ] as const
      const portfolioIds: string[] = []
      for (const row of portfolioData) {
        portfolioIds.push(await seedPortfolio(client, {
          organizationId,
          actorId: adminId,
          code: row[0],
          name: row[1],
          strategy: row[2],
          nav: row[3],
          pnl: row[4],
          pnlPercent: row[5],
          cash: row[6],
          exposure: row[7],
          navStatus: row[8],
          priceStatus: row[9],
          reconciliationStatus: row[10],
        }))
      }
      const orionId = portfolioIds[0]!
      const investorResult = await client.query<{ id: string }>(
        `INSERT INTO investors (
           organization_id, reference, display_name, legal_name, investor_type, country_code,
           email, kyc_status, screening_status, status, created_by, updated_by
         ) VALUES ($1, 'INV-10458', 'Nazanin Farhadi', 'Nazanin Farhadi', 'individual', 'IR',
                   'nazanin@example.test', 'verified', 'clear', 'active', $2, $2)
         ON CONFLICT (organization_id, reference) DO UPDATE SET status = 'active', kyc_status = 'verified', screening_status = 'clear'
         RETURNING id`,
        [organizationId, adminId],
      )
      const investorId = investorResult.rows[0]!.id
      await client.query(
        `INSERT INTO investor_user_access (organization_id, user_id, investor_id, created_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (organization_id, user_id, investor_id)
         DO UPDATE SET status = 'active', updated_at = now()`,
        [organizationId, investorUserId, investorId, adminId],
      )
      await client.query(
        'UPDATE memberships SET portfolio_scope = ARRAY[$2::uuid] WHERE organization_id = $1 AND user_id = $3 AND role_id = $4',
        [organizationId, orionId, investorUserId, investorRole],
      )
      const accountResult = await client.query<{ id: string }>(
        `INSERT INTO investor_accounts (
           organization_id, investor_id, portfolio_id, reference, accounting_model, series_code, base_currency
         ) VALUES ($1, $2, $3, 'IA-10458-ORION', 'pooled', 'Series B', 'USD')
         ON CONFLICT (organization_id, reference) DO UPDATE SET status = 'active' RETURNING id`,
        [organizationId, investorId, orionId],
      )
      const investorAccountId = accountResult.rows[0]!.id
      const destinationResult = await client.query<{ id: string }>(
        `INSERT INTO bank_destinations (
           organization_id, investor_id, label, account_holder, account_identifier_ciphertext,
           bank_name, country_code, currency, verification_status, verified_at, verified_by, created_by
         ) VALUES ($1, $2, 'Primary USD Account', 'Nazanin Farhadi', $3, 'Development Bank', 'AE', 'USD', 'verified', now(), $4, $5)
         ON CONFLICT (investor_id, label, version)
         DO UPDATE SET verification_status = 'verified', verified_at = now(), verified_by = EXCLUDED.verified_by
         RETURNING id`,
        [organizationId, investorId, encryptSecret('DEMO-ACCOUNT-0001', config.DATA_ENCRYPTION_KEY), checkerId, adminId],
      )
      let destinationId = destinationResult.rows[0]?.id
      if (!destinationId) {
        destinationId = (await client.query<{ id: string }>('SELECT id FROM bank_destinations WHERE investor_id = $1 ORDER BY created_at LIMIT 1', [investorId])).rows[0]!.id
      }
      const unitLotExists = await client.query<{ count: number }>('SELECT count(*)::integer AS count FROM unit_lots WHERE investor_account_id = $1', [investorAccountId])
      if (unitLotExists.rows[0]!.count === 0) {
        await client.query(
          `INSERT INTO unit_lots (
             organization_id, investor_account_id, portfolio_id, series_code, issued_at,
             original_units, current_units, issue_nav_per_unit, high_water_mark_per_unit
           ) VALUES ($1, $2, $3, 'Series B', now() - interval '1 year', '14518.2772', '14518.2772', '89.0390', '89.0390')`,
          [organizationId, investorAccountId, orionId],
        )
      }
      const snapshotExists = await client.query<{ count: number }>('SELECT count(*)::integer AS count FROM nav_snapshots WHERE portfolio_id = $1 AND is_final = true', [orionId])
      if (snapshotExists.rows[0]!.count === 0) {
        const navRun = await client.query<{ id: string }>(
          `INSERT INTO nav_runs (
             organization_id, portfolio_id, valuation_at, nav_date, status, input_version,
             policy_version, initiated_by, reviewed_by, finalized_by, finalized_at, version
           ) VALUES ($1, $2, now() - interval '1 day', current_date - 1, 'finalized', 'seed-input-v1',
                     'seed-policy-v1', $3, $4, $5, now() - interval '1 day', 2) RETURNING id`,
          [organizationId, orionId, adminId, checkerId, reviewerId],
        )
        await client.query(
          `INSERT INTO nav_snapshots (
             organization_id, nav_run_id, portfolio_id, nav_date, currency, cash, assets,
             receivables, liabilities, accrued_expenses, accrued_fees, nav, units_outstanding,
             nav_per_unit, is_final, calculation_hash, finalized_at
           ) VALUES ($1, $2, $3, current_date - 1, 'USD', '302000', '38310340.21', '0', '0', '0', '0',
                     '38612340.21', '300608.890430379510319813', '128.44710000', true,
                     encode(digest('seed-nav-v1', 'sha256'), 'hex'), now() - interval '1 day')`,
          [organizationId, navRun.rows[0]!.id, orionId],
        )
      }
      await client.query(
        `INSERT INTO cash_movements (
           organization_id, investor_account_id, portfolio_id, reference, movement_type,
           requested_amount, currency, requested_units, net_amount, state,
           requested_at, effective_at, settled_at, created_by, metadata
         ) VALUES (
           $1, $2, $3, 'SEED-SUB-10458', 'subscription',
           ('14518.2772'::numeric * '89.0390'::numeric), 'USD', '14518.2772',
           ('14518.2772'::numeric * '89.0390'::numeric), 'completed',
           now() - interval '1 year', now() - interval '1 year', now() - interval '1 year',
           $4, '{"source":"seed_opening_position"}'::jsonb
         )
         ON CONFLICT (organization_id, reference)
         DO UPDATE SET state = 'completed', net_amount = EXCLUDED.net_amount,
                       effective_at = EXCLUDED.effective_at, settled_at = EXCLUDED.settled_at`,
        [organizationId, investorAccountId, orionId, adminId],
      )
      const ledgerAccounts = await client.query<{ id: string; code: string }>('SELECT id, code FROM ledger_accounts WHERE portfolio_id = $1', [orionId])
      const accountByBaseCode = new Map(ledgerAccounts.rows.map((account) => [account.code, account.id]))
      const openingExists = await client.query<{ count: number }>('SELECT count(*)::integer AS count FROM journals WHERE reference = \'SEED-ORION-OPENING\'', [])
      if (openingExists.rows[0]!.count === 0) {
        await postJournal(client, {
          organizationId,
          actorId: adminId,
          portfolioId: orionId,
          reference: 'SEED-ORION-OPENING',
          journalType: 'opening_balance',
          sourceModule: 'seed',
          description: 'Development opening cash balance',
          occurredAt: new Date(Date.now() - 86_400_000).toISOString(),
          effectiveAt: new Date(Date.now() - 86_400_000).toISOString(),
          lines: [
            { ledgerAccountId: accountByBaseCode.get('CASH')!, investorAccountId, debit: '302000.00', credit: '0', currency: 'USD' },
            { ledgerAccountId: accountByBaseCode.get('INVESTOR_CAPITAL')!, investorAccountId, debit: '0', credit: '302000.00', currency: 'USD' },
          ],
        })
      }
      const redemptionRule = await client.query<{ id: string }>(
        `INSERT INTO fee_rules (
           organization_id, portfolio_id, name, fee_type, basis, rate, effective_from,
           status, version, created_by, approved_by
         ) VALUES ($1, $2, 'Series B Redemption', 'redemption', 'gross_redemption', '0.0075', current_date - 365,
                   'active', 1, $3, $4)
         ON CONFLICT (portfolio_id, name, version) DO UPDATE SET status = 'active' RETURNING id`,
        [organizationId, orionId, adminId, checkerId],
      )
      await client.query(
        `INSERT INTO fee_rules (
           organization_id, portfolio_id, name, fee_type, basis, rate, high_water_mark_enabled,
           effective_from, status, version, created_by, approved_by
         ) VALUES ($1, $2, 'Series B Performance', 'performance', 'investor_hwm', '0.10', true,
                   current_date - 365, 'active', 1, $3, $4)
         ON CONFLICT (portfolio_id, name, version) DO UPDATE SET status = 'active'`,
        [organizationId, orionId, adminId, checkerId],
      )
      void redemptionRule
      const withdrawalResult = await client.query<{ id: string }>(
        `INSERT INTO cash_movements (
           organization_id, investor_account_id, portfolio_id, bank_destination_id, reference,
           movement_type, requested_amount, currency, requested_units, applicable_nav_snapshot_id,
           applicable_nav_per_unit, redemption_fee, performance_fee, net_amount, remaining_units,
           remaining_value, available_cash, liquidity_shortfall, funding_plan, state,
           current_approval_stage, calculation_version, requested_at, created_by, version
         ) SELECT $1, $2, $3, $4, 'WD-2026-00841', 'withdrawal', '420000.00', 'USD',
                  '3269.82859091', ns.id, '128.4471', '3150.00', '12885.77', '403964.23',
                  '11248.44860909', '1444830.60', '302000.00', '101964.23',
                  '[{"symbol":"AAPL","notional":"70000.00"},{"symbol":"GLD","notional":"31964.23"}]'::jsonb,
                  'pending_approval', 2, 1, now() - interval '2 hours', $5, 3
           FROM nav_snapshots ns WHERE ns.portfolio_id = $3 AND ns.is_final = true
           ORDER BY ns.nav_date DESC LIMIT 1
         ON CONFLICT (organization_id, reference) DO UPDATE SET state = EXCLUDED.state
         RETURNING id`,
        [organizationId, investorAccountId, orionId, destinationId, adminId],
      )
      const withdrawalId = withdrawalResult.rows[0]!.id
      await client.query("DELETE FROM approvals WHERE object_type = 'withdrawal' AND object_id = $1", [withdrawalId])
      await client.query(
        `INSERT INTO approvals (
           organization_id, object_type, object_id, object_version, stage, maker_id,
           checker_id, decision, policy_version, checklist, reason_code, decision_note, decided_at
         ) VALUES ($1, 'withdrawal', $2, 2, 1, $3, $4, 'approved', 'withdrawal-policy-v1',
                   '[{"code":"kyc","status":"passed"},{"code":"bank_destination","status":"passed"}]'::jsonb,
                   'checks_complete', 'Initial controls completed for development data', now() - interval '1 hour')`,
        [organizationId, withdrawalId, adminId, checkerId],
      )
      await client.query(
        `INSERT INTO approvals (
           organization_id, object_type, object_id, object_version, stage, maker_id,
           decision, policy_version, checklist
         ) VALUES ($1, 'withdrawal', $2, 3, 2, $3, 'pending', 'withdrawal-policy-v1',
                   '[{"code":"independent_second_review","status":"pending"}]'::jsonb)`,
        [organizationId, withdrawalId, checkerId],
      )
      await client.query(
        `INSERT INTO audit_events (
           organization_id, actor_id, action, object_type, object_id, object_version,
           source, correlation_id, after_state, occurred_at
         ) SELECT $1, $2, 'withdrawal.seeded', 'cash_movement', $3::text, 3, 'seed', $4,
                  '{"state":"pending_approval","stage":2}'::jsonb, now() - interval '2 hours'
         WHERE NOT EXISTS (
           SELECT 1 FROM audit_events WHERE object_type = 'cash_movement' AND object_id = $3::text AND action = 'withdrawal.seeded'
         )`,
        [organizationId, adminId, withdrawalId, randomUUID()],
      )
      await client.query("DELETE FROM notifications WHERE event_type LIKE 'demo.%' AND user_id = ANY($1::uuid[])", [[adminId, operatorId, checkerId, reviewerId, investorUserId]])
      await client.query(
        `INSERT INTO notifications (
           organization_id, user_id, severity, event_type, title, message, object_type, object_id, correlation_id, occurred_at
         ) VALUES
           ($1, $2, 'warning', 'demo.price_stale', 'Market data requires review', 'A stale price is blocking final NAV review for Atlas Digital Assets.', 'portfolio', $7, $8, now() - interval '12 minutes'),
           ($1, $3, 'operational', 'demo.withdrawal_review', 'Withdrawal review is pending', 'A calculated withdrawal requires an independent operational review.', 'cash_movement', $9, $10, now() - interval '8 minutes'),
           ($1, $4, 'critical', 'demo.withdrawal_approval', 'Second approval is required', 'Withdrawal WD-2026-00841 is waiting for the second checker.', 'cash_movement', $9, $11, now() - interval '5 minutes'),
           ($1, $5, 'critical', 'demo.withdrawal_approval', 'Second approval is required', 'Withdrawal WD-2026-00841 is waiting for the second checker.', 'cash_movement', $9, $12, now() - interval '5 minutes'),
           ($1, $6, 'information', 'demo.statement_available', 'Portfolio statement available', 'Your latest reviewed portfolio data is available in the investor portal.', 'investor', $13, $14, now() - interval '2 days')`,
        [organizationId, adminId, operatorId, checkerId, reviewerId, investorUserId, portfolioIds[1], randomUUID(), withdrawalId, randomUUID(), randomUUID(), randomUUID(), investorId, randomUUID()],
      )
      process.stdout.write(`Seeded organization ${required.slug}\n`)
      process.stdout.write(`Admin: ${required.adminEmail}\n`)
      process.stdout.write('Operator: operator@example.test\n')
      process.stdout.write('Checker: checker@example.test\n')
      process.stdout.write('Second reviewer: reviewer@example.test\n')
      process.stdout.write('Investor portal: investor@example.test\n')
    })
  } finally {
    await database.close()
  }
}

seed().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`)
  process.exitCode = 1
})
