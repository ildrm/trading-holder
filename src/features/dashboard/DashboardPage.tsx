import { Bookmark, ChevronDown, Filter, RefreshCw, Zap } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { apiRequest } from '../../api/client'
import type { DashboardResponse } from '../../api/types'
import { useI18n } from '../../i18n/I18nProvider'
import { KpiBand } from './KpiBand'
import { OperationalRail } from './OperationalRail'
import { PerformancePanel } from './PerformancePanel'
import { PortfolioGrid } from './PortfolioGrid'
import type { WorkspacePage } from '../../domain/navigation'

interface DashboardPageProps {
  onNavigate: (page: WorkspacePage) => void
  onOpenCommands: () => void
}

export function DashboardPage({ onNavigate, onOpenCommands }: DashboardPageProps) {
  const { t } = useI18n()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setRefreshing(true)
    setError(null)
    try {
      setDashboard(await apiRequest<DashboardResponse>('/api/v1/dashboard'))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('workspace.loadError'))
    } finally {
      setRefreshing(false)
    }
  }, [t])

  useEffect(() => { void refresh() }, [refresh])

  if (!dashboard && refreshing) return <div className="page-state"><RefreshCw className="is-spinning" size={22} /><span>{t('workspace.loading')}</span></div>
  if (!dashboard) return <div className="page-state page-state--error"><span>{error ?? t('workspace.loadError')}</span><button className="button button--primary" onClick={() => void refresh()}>{t('workspace.refresh')}</button></div>

  return (
    <div className="dashboard-page">
      <div className="mobile-alert-strip">
        <span>1 · {t('dashboard.criticalBreak')}</span>
        <span>2 · {t('dashboard.stalePrices')}</span>
      </div>
      <header className="page-header">
        <div>
          <div className="page-header__title-line"><h1>{t('app.operationCenter')}</h1><button className="icon-button" aria-label={t('app.savedView')}><Bookmark size={18} /></button></div>
          <p><RefreshCw size={13} className={refreshing ? 'is-spinning' : ''} />{t('app.lastUpdated')} · <bdi dir="ltr">{dashboard.asOf ? new Date(dashboard.asOf).toISOString() : '—'}</bdi></p>
        </div>
        <div className="page-header__actions">
          <button className="button button--secondary" onClick={() => setFiltersOpen((value) => !value)}><Filter size={16} />{t('app.filters')}</button>
          <button className="button button--secondary"><Bookmark size={16} />{t('app.savedView')}</button>
          <button className="button button--primary" onClick={onOpenCommands}><Zap size={16} />{t('app.quickAction')}<ChevronDown size={15} /></button>
          <button className="icon-button" onClick={() => void refresh()} aria-label={t('workspace.refresh')}><RefreshCw size={16} className={refreshing ? 'is-spinning' : ''} /></button>
        </div>
      </header>

      {filtersOpen && (
        <section className="filter-bar" aria-label={t('app.filters')}>
          <button>{t('filter.strategy')} · {t('filter.all')} <ChevronDown size={14} /></button>
          <button>{t('filter.currency')} · USD <ChevronDown size={14} /></button>
          <button>NAV · {t('filter.allStates')} <ChevronDown size={14} /></button>
          <button>Price · {t('filter.needsReview')} <ChevronDown size={14} /></button>
          <span>{t('filter.portfoliosInScope')}</span>
        </section>
      )}

      {error && <div className="inline-warning" role="alert">{error}</div>}
      <KpiBand values={dashboard.kpis} />
      <div className="dashboard-layout">
        <PerformancePanel trend={dashboard.trend} attribution={dashboard.attribution} currency={dashboard.kpis.currency} />
        <OperationalRail actions={dashboard.actions} settlements={dashboard.settlements} currency={dashboard.kpis.currency} onNavigate={onNavigate} />
        <PortfolioGrid portfolios={dashboard.portfolios} totals={dashboard.kpis} />
      </div>
    </div>
  )
}
