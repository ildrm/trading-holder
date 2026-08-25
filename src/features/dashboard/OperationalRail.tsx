import { AlertTriangle, ArrowUpLeft, CalendarClock, CheckSquare2, Clock3, ShieldAlert, WalletCards } from 'lucide-react'
import type { DashboardResponse } from '../../api/types'
import type { StatusTone } from '../../domain/types'
import { useI18n } from '../../i18n/I18nProvider'
import { formatMoney } from '../../lib/format'

interface OperationalRailProps {
  actions: DashboardResponse['actions']
  settlements: DashboardResponse['settlements']
  currency: string
  onNavigate: (page: 'dashboard' | 'withdrawal') => void
}

const toneIcons: Record<StatusTone, typeof AlertTriangle> = {
  neutral: CheckSquare2,
  positive: CheckSquare2,
  warning: Clock3,
  critical: ShieldAlert,
  information: WalletCards,
}

const actionLabels = {
  pending_approvals: 'dashboard.pendingApprovals',
  withdrawals_funding: 'dashboard.withdrawalsFunding',
  stale_prices: 'dashboard.stalePrices',
  critical_breaks: 'dashboard.criticalBreak',
} as const

export function OperationalRail({ actions, settlements, currency, onNavigate }: OperationalRailProps) {
  const { locale, t } = useI18n()
  const actionCount = actions.reduce((total, item) => total + item.count, 0)
  return (
    <aside className="operational-rail">
      <section className="rail-section rail-section--actions">
        <header className="section-header section-header--rail">
          <h2>{t('dashboard.needsAction')}</h2>
          <span className="count-badge">{actionCount}</span>
        </header>
        <div className="action-list">
          {actions.map((item) => {
            const tone = item.severity as StatusTone
            const Icon = toneIcons[tone]
            const destination = item.type === 'pending_approvals' || item.type === 'withdrawals_funding' ? 'withdrawal' : 'dashboard'
            return (
              <button key={item.id} className={`action-row action-row--${tone}`} onClick={() => onNavigate(destination)}>
                <span className="action-row__icon"><Icon size={17} /></span>
                <span className="action-row__content"><strong>{t(actionLabels[item.type])}</strong><small><bdi dir="ltr">{item.count}</bdi> · {t('status.pending')}</small></span>
                <span className="action-row__count">{item.count}</span>
                <ArrowUpLeft className="directional-icon" size={15} />
              </button>
            )
          })}
        </div>
      </section>

      <section className="rail-section rail-section--settlements">
        <header className="section-header section-header--rail">
          <h2>{t('dashboard.upcomingSettlements')}</h2>
          <CalendarClock size={17} />
        </header>
        <div className="settlement-list">
          {settlements.map((item) => (
            <button className="settlement-row" key={item.id}>
              <time dateTime={item.date}>{item.date.slice(5, 10)}</time>
              <span><bdi dir="ltr">{item.portfolio}</bdi><small><bdi dir="ltr">{item.instrument}</bdi> · {t(item.side === 'buy' ? 'dashboard.buy' : 'dashboard.sell')}</small></span>
              <strong><bdi dir="ltr">{formatMoney(item.amount, currency, locale)}</bdi></strong>
            </button>
          ))}
        </div>
        <button className="text-action">{t('dashboard.allSettlements')}<ArrowUpLeft className="directional-icon" size={15} /></button>
      </section>
    </aside>
  )
}
