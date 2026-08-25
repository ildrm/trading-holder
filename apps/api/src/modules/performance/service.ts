import { Decimal } from 'decimal.js'
import { decimal, quantize } from '../../shared/finance.js'

export type PerformanceInputPoint = {
  date: string
  nav: string
  externalFlow: string
  pnlAmount?: string
  availableCash?: string
  exposurePercent?: string
  navStatus?: string
  priceStatus?: string
}

export type PerformancePoint = PerformanceInputPoint & {
  periodReturn: string | null
  cumulativeReturn: string
  drawdown: string
}

export type PerformanceResult = {
  startDate: string
  endDate: string
  startNav: string
  endNav: string
  totalNetFlow: string
  netPnl: string
  netReturn: string
  timeWeightedReturn: string
  moneyWeightedReturn: string | null
  annualizedVolatility: string | null
  currentDrawdown: string
  maximumDrawdown: string
  points: PerformancePoint[]
}

type DatedCashFlow = {
  date: string
  amount: Decimal
}

const DAYS_PER_YEAR = new Decimal('365.2425')
const ONE = new Decimal(1)

function ordered(points: PerformanceInputPoint[]): PerformanceInputPoint[] {
  return [...points].sort((left, right) => left.date.localeCompare(right.date))
}

function yearsBetween(start: string, end: string): Decimal {
  const startMs = Date.parse(`${start}T00:00:00.000Z`)
  const endMs = Date.parse(`${end}T00:00:00.000Z`)
  return new Decimal(endMs - startMs).dividedBy(86_400_000).dividedBy(DAYS_PER_YEAR)
}

function npv(rate: Decimal, flows: DatedCashFlow[]): Decimal {
  const start = flows[0]!.date
  return flows.reduce((total, flow) => {
    const years = yearsBetween(start, flow.date)
    return total.plus(flow.amount.dividedBy(ONE.plus(rate).pow(years)))
  }, new Decimal(0))
}

export function calculateXirr(flows: DatedCashFlow[]): string | null {
  if (flows.length < 2 || !flows.some((flow) => flow.amount.lt(0)) || !flows.some((flow) => flow.amount.gt(0))) return null
  const sorted = [...flows].sort((left, right) => left.date.localeCompare(right.date))
  if (sorted[0]!.date === sorted.at(-1)!.date) return null

  let low = new Decimal('-0.999999999')
  let high = new Decimal(1)
  let lowValue = npv(low, sorted)
  let highValue = npv(high, sorted)
  while (lowValue.times(highValue).gt(0) && high.lt(1_000_000)) {
    high = high.times(2).plus(1)
    highValue = npv(high, sorted)
  }
  if (lowValue.times(highValue).gt(0)) return null

  for (let index = 0; index < 240; index += 1) {
    const middle = low.plus(high).dividedBy(2)
    const middleValue = npv(middle, sorted)
    if (middleValue.abs().lt('0.00000000000000000001')) return quantize(middle, 12)
    if (lowValue.times(middleValue).lte(0)) {
      high = middle
      highValue = middleValue
    } else {
      low = middle
      lowValue = middleValue
    }
  }
  return quantize(low.plus(high).dividedBy(2), 12)
}

export function calculatePerformance(inputPoints: PerformanceInputPoint[]): PerformanceResult | null {
  const points = ordered(inputPoints)
  if (points.length === 0) return null
  const first = points[0]!
  const last = points.at(-1)!
  const startNav = decimal(first.nav, 'startNav')
  const endNav = decimal(last.nav, 'endNav')
  if (startNav.lte(0) || points.some((point) => decimal(point.nav, 'nav').lt(0))) return null

  let wealth = ONE
  let peak = ONE
  let maximumDrawdown = new Decimal(0)
  const returns: Decimal[] = []
  const output: PerformancePoint[] = []
  let totalNetFlow = new Decimal(0)

  for (const [index, point] of points.entries()) {
    const nav = decimal(point.nav, 'nav')
    const flow = decimal(point.externalFlow, 'externalFlow')
    if (index > 0) totalNetFlow = totalNetFlow.plus(flow)
    let periodReturn: Decimal | null = null
    if (index > 0) {
      const previousNav = decimal(points[index - 1]!.nav, 'previousNav')
      if (previousNav.gt(0)) {
        periodReturn = nav.minus(flow).dividedBy(previousNav).minus(ONE)
        returns.push(periodReturn)
        wealth = wealth.times(ONE.plus(periodReturn))
      }
    }
    peak = Decimal.max(peak, wealth)
    const drawdown = peak.isZero() ? new Decimal(0) : wealth.dividedBy(peak).minus(ONE)
    maximumDrawdown = Decimal.min(maximumDrawdown, drawdown)
    output.push({
      ...point,
      periodReturn: periodReturn ? quantize(periodReturn, 12) : null,
      cumulativeReturn: quantize(wealth.minus(ONE), 12),
      drawdown: quantize(drawdown, 12),
    })
  }

  const netPnl = endNav.minus(startNav).minus(totalNetFlow)
  const netReturn = netPnl.dividedBy(startNav)
  let annualizedVolatility: string | null = null
  if (returns.length >= 2) {
    const mean = returns.reduce((total, value) => total.plus(value), new Decimal(0)).dividedBy(returns.length)
    const variance = returns.reduce((total, value) => total.plus(value.minus(mean).pow(2)), new Decimal(0)).dividedBy(returns.length - 1)
    annualizedVolatility = quantize(variance.sqrt().times(new Decimal(252).sqrt()), 12)
  }

  const irrFlows: DatedCashFlow[] = [{ date: first.date, amount: startNav.negated() }]
  for (const point of points.slice(1)) {
    const flow = decimal(point.externalFlow)
    if (!flow.isZero()) irrFlows.push({ date: point.date, amount: flow.negated() })
  }
  irrFlows.push({ date: last.date, amount: endNav })

  return {
    startDate: first.date,
    endDate: last.date,
    startNav: startNav.toFixed(),
    endNav: endNav.toFixed(),
    totalNetFlow: totalNetFlow.toFixed(),
    netPnl: quantize(netPnl, 8),
    netReturn: quantize(netReturn, 12),
    timeWeightedReturn: quantize(wealth.minus(ONE), 12),
    moneyWeightedReturn: calculateXirr(irrFlows),
    annualizedVolatility,
    currentDrawdown: output.at(-1)!.drawdown,
    maximumDrawdown: quantize(maximumDrawdown, 12),
    points: output,
  }
}
