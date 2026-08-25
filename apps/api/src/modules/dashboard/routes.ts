import type { FastifyInstance } from 'fastify'
import { Decimal } from 'decimal.js'
import type { Database } from '../../database/client.js'
import { sendData } from '../../shared/http.js'
import type { AuthService } from '../auth/service.js'

export async function registerDashboardRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/dashboard', { preHandler: [auth.authenticate, auth.requireCapability('dashboard.read')] }, async (request, reply) => {
    const context = request.auth!
    const dashboard = await database.withAccess(context, async (client) => {
      const metrics = await client.query<{
        portfolio_id: string
        portfolio_name: string
        strategy: string
        nav: string
        pnl_amount: string
        pnl_percent: string
        available_cash: string
        exposure_percent: string
        nav_status: string
        price_status: string
        reconciliation_status: string
        currency: string
        calculated_at: Date
      }>(
        `SELECT DISTINCT ON (p.id) p.id AS portfolio_id, p.name AS portfolio_name, p.strategy,
                m.nav::text, m.pnl_amount::text, m.pnl_percent::text, m.available_cash::text,
                m.exposure_percent::text, m.nav_status, m.price_status, m.reconciliation_status,
                m.currency, m.calculated_at
         FROM portfolios p
         JOIN portfolio_daily_metrics m ON m.portfolio_id = p.id
         WHERE p.status = 'active'
         ORDER BY p.id, m.metric_date DESC, m.calculated_at DESC`,
      )
      const allowed = context.portfolioScope.length === 0
        ? metrics.rows
        : metrics.rows.filter((row) => context.portfolioScope.includes(row.portfolio_id))
      const allowedPortfolioIds = allowed.map((row) => row.portfolio_id)
      const scopedPortfolioIds = allowedPortfolioIds.length > 0 ? allowedPortfolioIds : ['00000000-0000-0000-0000-000000000000']

      const actionCounts = await client.query<{
        pending_approvals: number
        withdrawals_funding: number
        stale_prices: number
        critical_breaks: number
      }>(
        `SELECT
           (SELECT count(*)::integer FROM approvals a JOIN cash_movements cm ON cm.id = a.object_id
            WHERE a.decision = 'pending' AND cm.portfolio_id = ANY($1::uuid[])) AS pending_approvals,
           (SELECT count(*)::integer FROM cash_movements WHERE movement_type = 'withdrawal' AND state = 'funding'
            AND portfolio_id = ANY($1::uuid[])) AS withdrawals_funding,
           (SELECT count(*)::integer FROM price_observations WHERE quality_status IN ('stale', 'invalid') AND approval_status = 'approved') AS stale_prices,
           (SELECT count(*)::integer FROM reconciliation_breaks rb JOIN reconciliations r ON r.id = rb.reconciliation_id
            WHERE rb.severity = 'critical' AND rb.status <> 'resolved' AND r.portfolio_id = ANY($1::uuid[])) AS critical_breaks`,
        [scopedPortfolioIds],
      )
      const actions = actionCounts.rows[0]!
      const settlements = await client.query(
        `SELECT e.id, p.name AS portfolio, i.symbol AS instrument,
                (sum(f.quantity * f.price))::text AS amount, e.settlement_date AS date,
                o.side
         FROM executions e
         JOIN orders o ON o.id = e.order_id
         JOIN portfolios p ON p.id = o.portfolio_id
         JOIN instruments i ON i.id = o.instrument_id
         JOIN fills f ON f.execution_id = e.id
         WHERE e.settlement_date >= current_date AND o.portfolio_id = ANY($1::uuid[])
         GROUP BY e.id, p.name, i.symbol, o.side
         ORDER BY e.settlement_date LIMIT 8`,
        [scopedPortfolioIds],
      )
      const trend = await client.query<{ metric_date: string; aum: string }>(
        `SELECT metric_date::text, sum(nav)::text AS aum
         FROM portfolio_daily_metrics
         WHERE metric_date >= current_date - 30 AND portfolio_id = ANY($1::uuid[])
         GROUP BY metric_date ORDER BY metric_date`,
        [scopedPortfolioIds],
      )

      const sum = (field: keyof Pick<(typeof allowed)[number], 'nav' | 'pnl_amount' | 'available_cash'>) =>
        allowed.reduce((total, row) => total.plus(row[field]), new Decimal(0)).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2)
      const aum = sum('nav')
      const pnl = sum('pnl_amount')
      const cash = sum('available_cash')
      return {
        asOf: allowed.reduce<Date | null>((latest, row) => !latest || row.calculated_at > latest ? row.calculated_at : latest, null)?.toISOString() ?? null,
        kpis: {
          aum,
          todayPnl: pnl,
          availableCash: cash,
          netFlow: '0.00',
          currency: allowed[0]?.currency ?? 'USD',
        },
        portfolios: allowed.map((row) => ({
          id: row.portfolio_id,
          name: row.portfolio_name,
          strategy: row.strategy,
          nav: row.nav,
          pnlAmount: row.pnl_amount,
          pnlPercent: row.pnl_percent,
          cash: row.available_cash,
          exposure: row.exposure_percent,
          navStatus: row.nav_status,
          priceStatus: row.price_status,
          reconciliationStatus: row.reconciliation_status,
          currency: row.currency,
        })),
        attribution: allowed
          .filter((row) => !new Decimal(row.pnl_amount).isZero())
          .sort((left, right) => new Decimal(right.pnl_amount).abs().comparedTo(new Decimal(left.pnl_amount).abs()))
          .slice(0, 5)
          .map((row) => ({
            id: row.portfolio_id,
            name: row.strategy,
            amount: row.pnl_amount,
            share: new Decimal(pnl).isZero()
              ? '0'
              : new Decimal(row.pnl_amount).dividedBy(new Decimal(pnl).abs()).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2),
            direction: new Decimal(row.pnl_amount).isNegative() ? 'negative' : 'positive',
          })),
        actions: [
          { id: 'approvals', type: 'pending_approvals', count: actions.pending_approvals, severity: 'information' },
          { id: 'withdrawals', type: 'withdrawals_funding', count: actions.withdrawals_funding, severity: 'warning' },
          { id: 'prices', type: 'stale_prices', count: actions.stale_prices, severity: 'warning' },
          { id: 'reconciliation', type: 'critical_breaks', count: actions.critical_breaks, severity: 'critical' },
        ],
        trend: trend.rows.map((row) => ({ date: row.metric_date, value: row.aum })),
        settlements: settlements.rows,
      }
    })
    return sendData(reply, request, dashboard)
  })
}
