import { randomUUID } from 'node:crypto'
import type { DatabaseClient } from '../../database/client.js'
import { AppError, assertFound } from '../../shared/errors.js'
import { type JournalLine, validateBalancedJournal } from '../../shared/finance.js'
import { addOutboxEvent, recordAudit } from '../audit/service.js'

export type PostJournalInput = {
  organizationId: string
  actorId: string
  reference: string
  journalType: string
  sourceModule: string
  description: string
  occurredAt: string
  effectiveAt: string
  portfolioId?: string
  externalReference?: string
  idempotencyKey?: string
  calculationVersion?: string
  reversesJournalId?: string
  lines: JournalLine[]
  reason?: string
  correlationId?: string
}

export type PostedJournal = {
  id: string
  reference: string
  status: 'posted'
  version: number
  correlationId: string
}

export async function postJournal(client: DatabaseClient, input: PostJournalInput): Promise<PostedJournal> {
  validateBalancedJournal(input.lines)
  const correlationId = input.correlationId ?? randomUUID()
  const journalResult = await client.query<{ id: string; reference: string; version: number }>(
    `INSERT INTO journals (
       organization_id, portfolio_id, reference, journal_type, source_module, description,
       occurred_at, effective_at, created_by, reverses_journal_id, external_reference,
       idempotency_key, calculation_version, correlation_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING id, reference, version`,
    [
      input.organizationId,
      input.portfolioId ?? null,
      input.reference,
      input.journalType,
      input.sourceModule,
      input.description,
      input.occurredAt,
      input.effectiveAt,
      input.actorId,
      input.reversesJournalId ?? null,
      input.externalReference ?? null,
      input.idempotencyKey ?? null,
      input.calculationVersion ?? null,
      correlationId,
    ],
  )
  const journal = journalResult.rows[0]!

  for (const [index, line] of input.lines.entries()) {
    await client.query(
      `INSERT INTO ledger_entries (
         organization_id, journal_id, line_no, ledger_account_id, investor_account_id,
         instrument_id, debit, credit, currency, base_amount, fx_observation_id, memo
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        input.organizationId,
        journal.id,
        index + 1,
        line.ledgerAccountId,
        line.investorAccountId ?? null,
        line.instrumentId ?? null,
        line.debit,
        line.credit,
        line.currency,
        line.baseAmount ?? null,
        line.fxObservationId ?? null,
        line.memo ?? null,
      ],
    )
  }

  await client.query(
    `UPDATE journals SET status = 'posted', posted_at = now(), posted_by = $2, version = version + 1
     WHERE id = $1`,
    [journal.id, input.actorId],
  )
  const postedVersion = journal.version + 1
  await recordAudit(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    action: input.reversesJournalId ? 'journal.reversed' : 'journal.posted',
    objectType: 'journal',
    objectId: journal.id,
    objectVersion: postedVersion,
    reason: input.reason,
    source: input.sourceModule,
    correlationId,
    afterState: { reference: journal.reference, lineCount: input.lines.length, status: 'posted' },
  })
  await addOutboxEvent(client, {
    organizationId: input.organizationId,
    aggregateType: 'journal',
    aggregateId: journal.id,
    aggregateVersion: postedVersion,
    eventType: input.reversesJournalId ? 'journal.reversed.v1' : 'journal.posted.v1',
    payload: { journalId: journal.id, reference: journal.reference, portfolioId: input.portfolioId ?? null },
    correlationId,
  })

  return { id: journal.id, reference: journal.reference, status: 'posted', version: postedVersion, correlationId }
}

export async function reverseJournal(
  client: DatabaseClient,
  input: { organizationId: string; actorId: string; journalId: string; reference: string; reason: string; idempotencyKey?: string },
): Promise<PostedJournal> {
  const journalResult = await client.query<{
    id: string
    portfolio_id: string | null
    reference: string
    occurred_at: Date
    effective_at: Date
    status: string
    calculation_version: string | null
  }>('SELECT id, portfolio_id, reference, occurred_at, effective_at, status, calculation_version FROM journals WHERE id = $1 FOR SHARE', [input.journalId])
  const journal = assertFound(journalResult.rows[0], 'Journal')
  if (journal.status !== 'posted') throw new AppError(409, 'INVALID_STATE', 'Only a posted journal can be reversed')
  const entries = await client.query<{
    ledger_account_id: string
    investor_account_id: string | null
    instrument_id: string | null
    debit: string
    credit: string
    currency: string
    base_amount: string | null
    fx_observation_id: string | null
    memo: string | null
  }>(
    `SELECT ledger_account_id, investor_account_id, instrument_id, debit, credit, currency,
            base_amount, fx_observation_id, memo
     FROM ledger_entries WHERE journal_id = $1 ORDER BY line_no`,
    [journal.id],
  )

  return postJournal(client, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    reference: input.reference,
    journalType: 'reversal',
    sourceModule: 'accounting',
    description: `Reversal of ${journal.reference}: ${input.reason}`,
    occurredAt: new Date().toISOString(),
    effectiveAt: journal.effective_at.toISOString(),
    ...(journal.portfolio_id ? { portfolioId: journal.portfolio_id } : {}),
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    ...(journal.calculation_version ? { calculationVersion: journal.calculation_version } : {}),
    reversesJournalId: journal.id,
    reason: input.reason,
    lines: entries.rows.map((entry) => ({
      ledgerAccountId: entry.ledger_account_id,
      ...(entry.investor_account_id ? { investorAccountId: entry.investor_account_id } : {}),
      ...(entry.instrument_id ? { instrumentId: entry.instrument_id } : {}),
      debit: entry.credit,
      credit: entry.debit,
      currency: entry.currency,
      ...(entry.base_amount ? { baseAmount: entry.base_amount } : {}),
      ...(entry.fx_observation_id ? { fxObservationId: entry.fx_observation_id } : {}),
      memo: `Reversal: ${entry.memo ?? journal.reference}`,
    })),
  })
}
