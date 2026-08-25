import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../../database/client.js'
import { AppError } from '../../shared/errors.js'
import { parseBody, parseParams, parseQuery, sendData } from '../../shared/http.js'
import type { AuthService } from '../auth/service.js'
import { executeIdempotent } from '../idempotency/service.js'
import { postJournal, reverseJournal } from './service.js'

const uuid = z.string().uuid()
const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/)
const journalLineSchema = z.object({
  ledgerAccountId: uuid,
  investorAccountId: uuid.optional(),
  instrumentId: uuid.optional(),
  debit: decimalString,
  credit: decimalString,
  currency: z.string().regex(/^[A-Z]{3}$/),
  baseAmount: decimalString.optional(),
  fxObservationId: uuid.optional(),
  memo: z.string().max(500).optional(),
})
const createJournalSchema = z.object({
  reference: z.string().min(3).max(100),
  journalType: z.string().min(2).max(80),
  sourceModule: z.string().min(2).max(80),
  description: z.string().min(3).max(500),
  occurredAt: z.string().datetime(),
  effectiveAt: z.string().datetime(),
  portfolioId: uuid.optional(),
  externalReference: z.string().max(200).optional(),
  calculationVersion: z.string().max(100).optional(),
  lines: z.array(journalLineSchema).min(2).max(1_000),
})
const reverseSchema = z.object({
  reference: z.string().min(3).max(100),
  reason: z.string().trim().min(8).max(500),
})

export async function registerLedgerRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/ledger/journals', { preHandler: [auth.authenticate, auth.requireCapability('ledger.read')] }, async (request, reply) => {
    const query = parseQuery(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), status: z.enum(['draft', 'pending_approval', 'posted', 'rejected']).optional() }), request)
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => {
      const result = await client.query(
        `SELECT j.id, j.reference, j.journal_type AS "journalType", j.source_module AS "sourceModule",
                j.status, j.description, j.effective_at AS "effectiveAt", j.posted_at AS "postedAt",
                j.version, j.correlation_id AS "correlationId",
                count(le.id)::integer AS "lineCount"
         FROM journals j LEFT JOIN ledger_entries le ON le.journal_id = j.id
         WHERE ($2::text IS NULL OR j.status = $2)
         GROUP BY j.id ORDER BY j.effective_at DESC, j.id DESC LIMIT $1`,
        [query.limit, query.status ?? null],
      )
      return result.rows
    })
    return sendData(reply, request, rows)
  })

  app.get('/api/v1/ledger/journals/:id', { preHandler: [auth.authenticate, auth.requireCapability('ledger.read')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const journal = await client.query('SELECT * FROM journals WHERE id = $1', [id])
      if (!journal.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Journal was not found')
      const entries = await client.query(
        `SELECT le.*, la.code AS account_code, la.name AS account_name
         FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.ledger_account_id
         WHERE le.journal_id = $1 ORDER BY le.line_no`,
        [id],
      )
      return { ...journal.rows[0], entries: entries.rows }
    })
    return sendData(reply, request, result)
  })

  app.post('/api/v1/ledger/journals', { preHandler: [auth.authenticate, auth.requireCapability('ledger.post')] }, async (request, reply) => {
    const body = parseBody(createJournalSchema, request)
    const idempotencyKey = request.headers['idempotency-key']
    if (typeof idempotencyKey !== 'string') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required')
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key: idempotencyKey,
      command: 'journal.post',
      requestBody: body,
      execute: async () => ({
        status: 201,
        body: await postJournal(client, {
          organizationId: context.organizationId,
          actorId: context.userId,
          ...body,
          idempotencyKey,
        }),
      }),
    }))
    reply.header('Idempotency-Replayed', String(result.replayed))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/ledger/journals/:id/reverse', { preHandler: [auth.authenticate, auth.requireCapability('ledger.adjust')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(reverseSchema, request)
    const idempotencyKey = request.headers['idempotency-key']
    if (typeof idempotencyKey !== 'string') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required')
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key: idempotencyKey,
      command: 'journal.reverse',
      requestBody: { id, ...body },
      execute: async () => ({
        status: 201,
        body: await reverseJournal(client, {
          organizationId: context.organizationId,
          actorId: context.userId,
          journalId: id,
          idempotencyKey,
          ...body,
        }),
      }),
    }))
    reply.header('Idempotency-Replayed', String(result.replayed))
    return sendData(reply, request, result.body, result.status)
  })
}

