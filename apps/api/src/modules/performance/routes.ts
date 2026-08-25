import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../../database/client.js'
import { AppError, assertFound } from '../../shared/errors.js'
import { parseParams, parseQuery, sendData } from '../../shared/http.js'
import type { AuthService } from '../auth/service.js'
import { calculatePerformance, type PerformanceInputPoint } from './service.js'

const uuid = z.string().uuid()

export async function registerPerformanceRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/performance/portfolios/:id', { preHandler: [auth.authenticate, auth.requireCapability('performance.read')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const query = parseQuery(z.object({
      from: z.string().date().optional(),
      to: z.string().date().optional(),
      limit: z.coerce.number().int().min(2).max(3_660).default(366),
    }), request)
    if (query.from && query.to && query.from > query.to) throw new AppError(400, 'INVALID_DATE_RANGE', 'The from date must not be after the to date')
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const portfolio = assertFound((await client.query<{ id: string; name: string; base_currency: string }>(
        'SELECT id, name, base_currency FROM portfolios WHERE id = $1',
        [id],
      )).rows[0], 'Portfolio')
      const rows = await client.query<{
        date: string
        nav: string
        externalFlow: string
        pnlAmount: string
        availableCash: string
        exposurePercent: string
        navStatus: string
        priceStatus: string
      }>(
        `WITH flows AS (
           SELECT COALESCE(settled_at, effective_at, requested_at, created_at)::date AS flow_date,
                  sum(CASE
                    WHEN movement_type IN ('deposit', 'subscription') THEN COALESCE(net_amount, requested_amount)
                    WHEN movement_type IN ('withdrawal', 'redemption') THEN -COALESCE(net_amount, requested_amount)
                    ELSE 0
                  END) AS amount
           FROM cash_movements
           WHERE portfolio_id = $1 AND state = 'completed'
           GROUP BY 1
         )
         SELECT metric.metric_date::text AS date, metric.nav::text AS nav,
                COALESCE(flows.amount, 0)::text AS "externalFlow",
                metric.pnl_amount::text AS "pnlAmount",
                metric.available_cash::text AS "availableCash",
                metric.exposure_percent::text AS "exposurePercent",
                metric.nav_status AS "navStatus", metric.price_status AS "priceStatus"
         FROM portfolio_daily_metrics metric
         LEFT JOIN flows ON flows.flow_date = metric.metric_date
         WHERE metric.portfolio_id = $1
           AND ($2::date IS NULL OR metric.metric_date >= $2)
           AND ($3::date IS NULL OR metric.metric_date <= $3)
         ORDER BY metric.metric_date ASC
         LIMIT $4`,
        [id, query.from ?? null, query.to ?? null, query.limit],
      )
      return { portfolio, performance: calculatePerformance(rows.rows as PerformanceInputPoint[]) }
    })
    return sendData(reply, request, result)
  })
}
