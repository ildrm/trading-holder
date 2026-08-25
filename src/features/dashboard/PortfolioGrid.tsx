import { useState } from 'react'
import { ChevronDown, ChevronUp, Columns3, ListFilter, Rows3, Settings2 } from 'lucide-react'
import { FinancialValue } from '../../components/ui/FinancialValue'
import { StatusIndicator } from '../../components/ui/StatusIndicator'
import type { StatusKey, StatusTone } from '../../domain/types'
import { useI18n } from '../../i18n/I18nProvider'
import type { DashboardResponse } from '../../api/types'
import { formatMoney, formatPercent } from '../../lib/format'

function toneForStatus(status: StatusKey): StatusTone {
  if (status === 'status.final' || status === 'status.fresh' || status === 'status.reconciled') return 'positive'
  if (status === 'status.break') return 'critical'
  return 'warning'
}

type PortfolioGridProps = {
  portfolios: DashboardResponse['portfolios']
  totals: DashboardResponse['kpis']
}

function statusKey(value: string): StatusKey {
  return `status.${value === 'critical_break' ? 'break' : value}` as StatusKey
}

export function PortfolioGrid({ portfolios, totals }: PortfolioGridProps) {
  const { locale, t } = useI18n()
  const [expanded, setExpanded] = useState<string | null>(portfolios[0]?.id ?? null)
  const [compact, setCompact] = useState(true)

  return (
    <section className={`portfolio-grid${compact ? ' portfolio-grid--compact' : ''}`} aria-labelledby="portfolio-title">
      <header className="portfolio-grid__header">
        <h2 id="portfolio-title">{t('dashboard.portfolioStatus')}</h2>
        <div className="table-tools">
          <button className="icon-button" aria-label={t('app.filters')}><ListFilter size={16} /></button>
          <button className="icon-button" aria-label={t('dashboard.columns')}><Columns3 size={16} /></button>
          <button className={`icon-button${compact ? ' is-selected' : ''}`} aria-label={t('dashboard.density')} onClick={() => setCompact((value) => !value)}><Rows3 size={16} /></button>
          <button className="icon-button" aria-label={t('dashboard.tableSettings')}><Settings2 size={16} /></button>
        </div>
      </header>
      <div className="portfolio-grid__scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">{t('dashboard.portfolio')}</th>
              <th scope="col">{t('dashboard.nav')}</th>
              <th scope="col">{t('dashboard.todayPnl')}</th>
              <th scope="col">{t('dashboard.availableCash')}</th>
              <th scope="col">{t('dashboard.exposure')}</th>
              <th scope="col">{t('dashboard.navStatus')}</th>
              <th scope="col">{t('dashboard.priceFreshness')}</th>
              <th scope="col">{t('dashboard.reconciliation')}</th>
            </tr>
          </thead>
          <tbody>
            {portfolios.map((portfolio) => (
              <tr key={portfolio.id} tabIndex={0}>
                <td><span className="portfolio-name"><span className="portfolio-name__mark">{portfolio.name.slice(0, 1)}</span><span><bdi dir="ltr">{portfolio.name}</bdi><small><bdi dir="ltr">{portfolio.strategy}</bdi></small></span></span></td>
                <td><FinancialValue value={formatMoney(portfolio.nav, portfolio.currency, locale)} size="sm" /><small>{portfolio.currency}</small></td>
                <td><FinancialValue value={formatMoney(portfolio.pnlAmount, portfolio.currency, locale, true)} tone={Number(portfolio.pnlAmount) < 0 ? 'negative' : 'positive'} size="sm" /><small><bdi dir="ltr">{formatPercent(portfolio.pnlPercent, locale, true)}</bdi></small></td>
                <td><FinancialValue value={formatMoney(portfolio.cash, portfolio.currency, locale)} size="sm" /></td>
                <td><bdi dir="ltr">{formatPercent(portfolio.exposure, locale)}</bdi></td>
                <td><StatusIndicator label={t(statusKey(portfolio.navStatus))} tone={toneForStatus(statusKey(portfolio.navStatus))} compact /></td>
                <td><StatusIndicator label={t(statusKey(portfolio.priceStatus))} tone={toneForStatus(statusKey(portfolio.priceStatus))} compact /></td>
                <td><StatusIndicator label={t(statusKey(portfolio.reconciliationStatus))} tone={toneForStatus(statusKey(portfolio.reconciliationStatus))} compact /></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>{t('dashboard.aum')}</td>
              <td><FinancialValue value={formatMoney(totals.aum, totals.currency, locale)} size="sm" /></td>
              <td><FinancialValue value={formatMoney(totals.todayPnl, totals.currency, locale, true)} tone={Number(totals.todayPnl) < 0 ? 'negative' : 'positive'} size="sm" /></td>
              <td><FinancialValue value={formatMoney(totals.availableCash, totals.currency, locale)} size="sm" /></td>
              <td><bdi dir="ltr">—</bdi></td>
              <td colSpan={3} />
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="portfolio-ledger" aria-label={t('dashboard.portfolioStatus')}>
        {portfolios.slice(0, 3).map((portfolio) => {
          const isExpanded = expanded === portfolio.id
          return (
            <button key={portfolio.id} className={`portfolio-ledger__row${isExpanded ? ' is-expanded' : ''}`} onClick={() => setExpanded(isExpanded ? null : portfolio.id)} aria-expanded={isExpanded}>
              <span className="portfolio-ledger__main"><bdi dir="ltr">{portfolio.name}</bdi><small><StatusIndicator label={`${t(statusKey(portfolio.navStatus))} · ${t(statusKey(portfolio.reconciliationStatus))}`} tone={toneForStatus(statusKey(portfolio.reconciliationStatus))} compact /></small></span>
              <span><FinancialValue value={formatMoney(portfolio.nav, portfolio.currency, locale)} size="sm" /><small>{t('dashboard.aum')}</small></span>
              <span><FinancialValue value={formatPercent(portfolio.pnlPercent, locale, true)} tone={Number(portfolio.pnlPercent) < 0 ? 'negative' : 'positive'} size="sm" /><small>{t('dashboard.today')}</small></span>
              {isExpanded ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
              {isExpanded && <span className="portfolio-ledger__details"><span>{t('dashboard.availableCash')} <FinancialValue value={formatMoney(portfolio.cash, portfolio.currency, locale)} size="sm" /></span><span>{t('dashboard.exposure')} <bdi dir="ltr">{formatPercent(portfolio.exposure, locale)}</bdi></span></span>}
            </button>
          )
        })}
        <button className="text-action portfolio-ledger__all">{t('dashboard.viewAllPortfolios')}</button>
      </div>
    </section>
  )
}
