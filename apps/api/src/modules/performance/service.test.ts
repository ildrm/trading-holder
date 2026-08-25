import { describe, expect, it } from 'vitest'
import { Decimal } from 'decimal.js'
import { calculatePerformance, calculateXirr } from './service.js'

describe('performance calculations', () => {
  it('removes external cash flows from time-weighted return', () => {
    const result = calculatePerformance([
      { date: '2026-01-01', nav: '100', externalFlow: '0' },
      { date: '2026-01-02', nav: '160', externalFlow: '50' },
      { date: '2026-01-03', nav: '176', externalFlow: '0' },
    ])

    expect(result?.timeWeightedReturn).toBe('0.210000000000')
    expect(result?.netPnl).toBe('26.00000000')
    expect(result?.netReturn).toBe('0.260000000000')
    expect(result?.points[1]?.periodReturn).toBe('0.100000000000')
  })

  it('calculates drawdown on the flow-adjusted wealth index', () => {
    const result = calculatePerformance([
      { date: '2026-01-01', nav: '100', externalFlow: '0' },
      { date: '2026-01-02', nav: '120', externalFlow: '0' },
      { date: '2026-01-03', nav: '90', externalFlow: '0' },
      { date: '2026-01-04', nav: '99', externalFlow: '0' },
    ])

    expect(result?.maximumDrawdown).toBe('-0.250000000000')
    expect(result?.currentDrawdown).toBe('-0.175000000000')
  })

  it('solves a conventional annual money-weighted return', () => {
    expect(calculateXirr([
      { date: '2025-01-01', amount: new Decimal('-100') },
      { date: '2026-01-01', amount: new Decimal('110') },
    ])).toBe('0.100069656974')
  })

  it('returns null when performance inputs cannot define a return', () => {
    expect(calculatePerformance([])).toBeNull()
    expect(calculatePerformance([{ date: '2026-01-01', nav: '0', externalFlow: '0' }])).toBeNull()
  })
})
