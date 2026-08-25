import pg from 'pg'
import { loadConfig } from '../config.js'

const { Client } = pg

type Invariant = {
  name: string
  query: string
}

const invariants: Invariant[] = [
  {
    name: 'posted journals have at least two lines and balance by currency',
    query: `
      SELECT count(*)::integer AS failures
      FROM (
        SELECT journal.id, entry.currency
        FROM journals journal
        LEFT JOIN ledger_entries entry ON entry.journal_id = journal.id
        WHERE journal.status = 'posted'
        GROUP BY journal.id, entry.currency
        HAVING count(entry.id) < 2 OR sum(entry.debit) <> sum(entry.credit)
      ) invalid
    `,
  },
  {
    name: 'ledger entries share the organization of their journal and account',
    query: `
      SELECT count(*)::integer AS failures
      FROM ledger_entries entry
      JOIN journals journal ON journal.id = entry.journal_id
      JOIN ledger_accounts account ON account.id = entry.ledger_account_id
      WHERE entry.organization_id <> journal.organization_id
         OR entry.organization_id <> account.organization_id
    `,
  },
  {
    name: 'NAV snapshots satisfy the canonical valuation formula',
    query: `
      SELECT count(*)::integer AS failures
      FROM nav_snapshots
      WHERE nav <> cash + assets + receivables - liabilities - accrued_expenses - accrued_fees
         OR (units_outstanding IS NOT NULL AND nav_per_unit <> round(nav / units_outstanding, 8))
    `,
  },
  {
    name: 'final NAV snapshots belong to finalized runs and include finalization evidence',
    query: `
      SELECT count(*)::integer AS failures
      FROM nav_snapshots snapshot
      JOIN nav_runs run ON run.id = snapshot.nav_run_id
      WHERE snapshot.is_final
        AND (snapshot.finalized_at IS NULL OR run.status <> 'finalized' OR run.finalized_at IS NULL OR run.finalized_by IS NULL)
    `,
  },
  {
    name: 'unit lots never carry a negative balance',
    query: 'SELECT count(*)::integer AS failures FROM unit_lots WHERE current_units < 0',
  },
  {
    name: 'cash movements and investor accounts share portfolio and organization boundaries',
    query: `
      SELECT count(*)::integer AS failures
      FROM cash_movements movement
      JOIN investor_accounts account ON account.id = movement.investor_account_id
      WHERE movement.organization_id <> account.organization_id
         OR movement.portfolio_id <> account.portfolio_id
    `,
  },
]

async function checkInvariants(): Promise<void> {
  const config = loadConfig()
  const connectionString = config.DATABASE_ADMIN_URL ?? config.DATABASE_URL
  const client = new Client({
    connectionString,
    ssl: config.DATABASE_SSL ? { rejectUnauthorized: true } : undefined,
    application_name: 'madar-invariant-checker',
  })
  await client.connect()

  try {
    const failures: string[] = []
    for (const invariant of invariants) {
      const result = await client.query<{ failures: number }>(invariant.query)
      const count = result.rows[0]?.failures ?? 0
      process.stdout.write(`${count === 0 ? 'PASS' : 'FAIL'}: ${invariant.name}${count === 0 ? '' : ` (${count})`}\n`)
      if (count > 0) failures.push(`${invariant.name}: ${count}`)
    }
    if (failures.length > 0) throw new Error(`Accounting invariant violations:\n${failures.join('\n')}`)
  } finally {
    await client.end()
  }
}

checkInvariants().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`)
  process.exitCode = 1
})
