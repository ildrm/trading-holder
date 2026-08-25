import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../../database/client.js'
import { AppError } from '../../shared/errors.js'
import { parseBody, parseParams, parseQuery, sendData } from '../../shared/http.js'
import type { AuthService } from '../auth/service.js'
import { executeIdempotent } from '../idempotency/service.js'
import { calculateNavRun, finalizeNavRun } from './service.js'

const uuid = z.string().uuid()

export async function registerNavRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/nav-runs', { preHandler: [auth.authenticate, auth.requireCapability('nav.read')] }, async (request, reply) => {
    const query = parseQuery(z.object({ portfolioId: uuid.optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }), request)
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => {
      const result = await client.query(
        `SELECT nr.id, nr.portfolio_id AS "portfolioId", p.name AS "portfolioName", nr.nav_date AS "navDate",
                nr.valuation_at AS "valuationAt", nr.status, nr.exception_count AS "exceptionCount",
                nr.material_exception_count AS "materialExceptionCount", nr.version,
                ns.id AS "snapshotId", ns.nav, ns.currency, ns.nav_per_unit AS "navPerUnit", ns.calculation_hash AS "calculationHash"
         FROM nav_runs nr JOIN portfolios p ON p.id = nr.portfolio_id
         LEFT JOIN nav_snapshots ns ON ns.nav_run_id = nr.id
         WHERE ($1::uuid IS NULL OR nr.portfolio_id = $1)
         ORDER BY nr.nav_date DESC, nr.created_at DESC LIMIT $2`,
        [query.portfolioId ?? null, query.limit],
      )
      return result.rows
    })
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/nav-runs/calculate', { preHandler: [auth.authenticate, auth.requireCapability('nav.calculate')] }, async (request, reply) => {
    const body = parseBody(z.object({
      portfolioId: uuid,
      navDate: z.string().date(),
      valuationAt: z.string().datetime(),
      policyVersion: z.string().min(1).max(100),
    }), request)
    const key = request.headers['idempotency-key']
    if (typeof key !== 'string') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required')
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'nav.calculate',
      requestBody: body,
      execute: async () => ({ status: 201, body: await calculateNavRun(client, { organizationId: context.organizationId, actorId: context.userId, ...body }) }),
    }))
    reply.header('Idempotency-Replayed', String(result.replayed))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/nav-runs/:id/finalize', { preHandler: [auth.authenticate, auth.requireCapability('nav.finalize')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive(), decisionNote: z.string().trim().min(8).max(500) }), request)
    const key = request.headers['idempotency-key']
    if (typeof key !== 'string') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required')
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'nav.finalize',
      requestBody: { id, ...body },
      execute: async () => ({ status: 200, body: await finalizeNavRun(client, { organizationId: context.organizationId, actorId: context.userId, navRunId: id, ...body }) }),
    }))
    reply.header('Idempotency-Replayed', String(result.replayed))
    return sendData(reply, request, result.body, result.status)
  })
}

