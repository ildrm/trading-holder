import { ArrowDownLeft, ArrowUpRight, CircleDollarSign, Landmark } from 'lucide-react'
import { FinancialValue } from '../../components/ui/FinancialValue'
import { useI18n } from '../../i18n/I18nProvider'
import { formatMoney, formatPercent } from '../../lib/format'

type KpiBandProps = {
  values: {
    aum: string
    todayPnl: string
    availableCash: string
    netFlow: string
    currency: string
  }
}

export function KpiBand({ values }: KpiBandProps) {
  const { locale, t } = useI18n()
  const aum = Number(values.aum)
  const cashShare = aum === 0 ? '0' : String(Number(values.availableCash) / aum * 100)
  const kpis = [
    { key: 'dashboard.aum', value: formatMoney(values.aum, values.currency, locale), delta: formatPercent('0', locale, true), subKey: 'dashboard.today', tone: 'neutral', icon: CircleDollarSign },
    { key: 'dashboard.todayPnl', value: formatMoney(values.todayPnl, values.currency, locale, true), delta: formatPercent('0', locale, true), subKey: 'dashboard.sinceYesterday', tone: Number(values.todayPnl) < 0 ? 'negative' : 'positive', icon: ArrowUpRight },
    { key: 'dashboard.availableCash', value: formatMoney(values.availableCash, values.currency, locale), delta: formatPercent(cashShare, locale), subKey: 'dashboard.aum', tone: 'neutral', icon: Landmark },
    { key: 'dashboard.netFlow', value: formatMoney(values.netFlow, values.currency, locale, true), delta: '7D', subKey: 'dashboard.last7Days', tone: Number(values.netFlow) < 0 ? 'negative' : 'neutral', icon: ArrowDownLeft },
  ] as const
  return (
    <section className="kpi-band" aria-label={t('dashboard.keyIndicators')}>
      {kpis.map((kpi, index) => {
        const Icon = kpi.icon
        return (
          <button key={kpi.key} className={`kpi kpi--${kpi.tone}${index === 0 ? ' kpi--primary' : ''}`}>
            <span className="kpi__label"><Icon size={16} strokeWidth={1.8} />{t(kpi.key)}</span>
            <FinancialValue value={kpi.value} label={t(kpi.key)} tone={kpi.tone} size={index === 0 ? 'lg' : 'md'} />
            <span className="kpi__comparison"><bdi dir="ltr">{kpi.delta}</bdi> · {t(kpi.subKey)}</span>
          </button>
        )
      })}
    </section>
  )
}
