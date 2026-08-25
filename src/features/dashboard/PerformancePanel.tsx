import { useMemo, useState } from 'react'
import { ArrowUpRight, CircleDollarSign, Globe2, Landmark, TrendingUp } from 'lucide-react'
import { useI18n } from '../../i18n/I18nProvider'
import { FinancialValue } from '../../components/ui/FinancialValue'
import type { DashboardResponse } from '../../api/types'
import { formatMoney, formatPercent } from '../../lib/format'

const ranges = ['1D', '1W', '1M', 'YTD'] as const

function makePath(points: number[]) {
  const width = 640
  const height = 210
  const safePoints = points.length === 0 ? [0, 0] : points.length === 1 ? [points[0]!, points[0]!] : points
  const minValue = Math.min(...safePoints)
  const maxValue = Math.max(...safePoints)
  const padding = Math.max((maxValue - minValue) * 0.15, Math.abs(maxValue) * 0.005, 1)
  const min = minValue - padding
  const max = maxValue + padding
  return safePoints
    .map((point, index) => {
      const x = (index / (safePoints.length - 1)) * width
      const y = height - ((point - min) / (max - min)) * height
      return `${index === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`
    })
    .join(' ')
}

const attributionIcons = [Globe2, CircleDollarSign, Landmark]

type PerformancePanelProps = {
  trend: DashboardResponse['trend']
  attribution: DashboardResponse['attribution']
  currency: string
}

export function PerformancePanel({ trend, attribution, currency }: PerformancePanelProps) {
  const { locale, t } = useI18n()
  const [range, setRange] = useState<(typeof ranges)[number]>('1D')
  const points = useMemo(() => {
    const sizes: Record<(typeof ranges)[number], number> = { '1D': 2, '1W': 7, '1M': 30, YTD: trend.length }
    return trend.slice(-sizes[range]).map((point) => Number(point.value))
  }, [range, trend])
  const path = useMemo(() => makePath(points), [points])
  const fillPath = `${path} L 640 210 L 0 210 Z`
  const current = trend.at(-1)?.value ?? '0'
  const values = points.length > 0 ? points : [0]
  const min = Math.min(...values)
  const max = Math.max(...values)
  const axis = [max, max - (max - min) / 3, max - 2 * (max - min) / 3, min]

  return (
    <section className="analysis-panel" aria-labelledby="performance-title">
      <div className="analysis-panel__chart">
        <header className="section-header">
          <div>
            <p className="section-header__eyeline">{t('dashboard.aum')} · {currency}</p>
            <h2 id="performance-title">{t('dashboard.aumTrend')}</h2>
          </div>
          <div className="range-control" role="group" aria-label={t('dashboard.timeRange')}>
            {ranges.map((item) => <button key={item} className={range === item ? 'is-selected' : ''} onClick={() => setRange(item)}>{item}</button>)}
          </div>
        </header>
        <div className="chart-wrap" role="img" aria-label={`${t('dashboard.aumTrend')}: ${formatMoney(current, currency, locale)}`}>
          <div className="chart-y-axis" aria-hidden="true">{axis.map((value, index) => <span key={index}>{new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value)}</span>)}</div>
          <svg viewBox="0 0 640 210" preserveAspectRatio="none" aria-hidden="true">
            {[24, 78, 132, 186].map((y) => <line key={y} x1="0" x2="640" y1={y} y2={y} className="chart-grid-line" />)}
            <line x1="0" x2="640" y1="118" y2="118" className="chart-reference-line" />
            <path d={fillPath} className="chart-area" />
            <path d={path} className="chart-line" />
          </svg>
          <div className="chart-x-axis" aria-hidden="true"><span>{trend.at(-Math.max(points.length, 1))?.date ?? '—'}</span><span>{trend.at(-1)?.date ?? '—'}</span></div>
          <span className="chart-current"><bdi dir="ltr">{formatMoney(current, currency, locale)}</bdi></span>
        </div>
      </div>
      <aside className="attribution">
        <header className="section-header">
          <div>
            <p className="section-header__eyeline">{t('dashboard.attribution')}</p>
            <h2>{t('dashboard.attribution')}</h2>
          </div>
          <TrendingUp size={19} aria-hidden="true" />
        </header>
        <div className="attribution__list">
          {attribution.map((item, index) => {
            const Icon = attributionIcons[index % attributionIcons.length]!
            return (
              <button key={item.id} className="attribution__item">
                <span className="attribution__icon"><Icon size={17} /></span>
                <span className="attribution__name"><bdi dir="ltr">{item.name}</bdi><small>{formatPercent(item.share, locale)} · {t('dashboard.today')}</small></span>
                <FinancialValue value={formatMoney(item.amount, currency, locale, true)} tone={item.direction} size="sm" />
                <ArrowUpRight size={15} aria-hidden="true" />
              </button>
            )
          })}
        </div>
      </aside>
    </section>
  )
}
