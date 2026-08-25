import { describe, expect, it } from 'vitest'
import { calculateManagementFee, calculateNav, calculateRedemption, validateBalancedJournal } from './finance.js'

describe('financial calculations', () => {
  it('calculates deterministic NAV and NAV per unit', () => {
    expect(calculateNav({
      cash: '100.00',
      assets: '900.00',
      receivables: '25.00',
      liabilities: '10.00',
      accruedExpenses: '5.00',
      accruedFees: '10.00',
      unitsOutstanding: '10',
    })).toEqual({ grossAssetValue: '1025.00', nav: '1000.00', navPerUnit: '100.00000000' })
  })

  it('calculates redemption fees and remaining ownership without floating point', () => {
    expect(calculateRedemption({
      requestedAmount: '420000.00',
      navPerUnit: '128.4471',
      currentUnits: '14518.2772',
      redemptionFeeRate: '0.0075',
      performanceFeeRate: '0.10',
      highWaterMarkPerUnit: '89.0390',
    })).toEqual({
      unitsToRedeem: '3269.82859091',
      redemptionFee: '3150.00',
      performanceFee: '12885.77',
      netPayment: '403964.23',
      remainingUnits: '11248.44860909',
      remainingValue: '1444830.60',
    })
  })

  it('applies day-count and minimum fee rules', () => {
    expect(calculateManagementFee({ basisAmount: '1000000', annualRate: '0.02', days: 1, dayCountBasis: 365 })).toBe('54.79')
    expect(calculateManagementFee({ basisAmount: '100', annualRate: '0.01', days: 1, dayCountBasis: 365, minimumAmount: '5' })).toBe('5.00')
  })

  it('rejects unbalanced journals', () => {
    expect(() => validateBalancedJournal([
      { ledgerAccountId: crypto.randomUUID(), debit: '100', credit: '0', currency: 'USD' },
      { ledgerAccountId: crypto.randomUUID(), debit: '0', credit: '99', currency: 'USD' },
    ])).toThrow(/not balanced/)
  })
})
