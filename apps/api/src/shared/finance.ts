import { Decimal } from 'decimal.js'
import { AppError } from './errors.js'

Decimal.set({ precision: 50, rounding: Decimal.ROUND_HALF_EVEN, toExpNeg: -30, toExpPos: 40 })

export type DecimalValue = string

export function decimal(value: Decimal.Value, field = 'value'): Decimal {
  try {
    const result = new Decimal(value)
    if (!result.isFinite()) throw new Error('Value must be finite')
    return result
  } catch {
    throw new AppError(400, 'INVALID_DECIMAL', `${field} must be a valid decimal number`, [
      { field, message: 'Use a base-10 decimal string' },
    ])
  }
}

export function quantize(value: Decimal.Value, scale: number): string {
  return decimal(value).toDecimalPlaces(scale, Decimal.ROUND_HALF_EVEN).toFixed(scale)
}

export function assertNonNegative(value: Decimal, field: string): void {
  if (value.isNegative()) throw new AppError(400, 'NEGATIVE_VALUE', `${field} cannot be negative`, [{ field, message: 'Must be at least zero' }])
}

export type NavInput = {
  cash: DecimalValue
  assets: DecimalValue
  receivables: DecimalValue
  liabilities: DecimalValue
  accruedExpenses: DecimalValue
  accruedFees: DecimalValue
  unitsOutstanding?: DecimalValue
  currencyScale?: number
  unitScale?: number
}

export type NavResult = {
  grossAssetValue: DecimalValue
  nav: DecimalValue
  navPerUnit: DecimalValue | null
}

export function calculateNav(input: NavInput): NavResult {
  const scale = input.currencyScale ?? 2
  const cash = decimal(input.cash, 'cash')
  const assets = decimal(input.assets, 'assets')
  const receivables = decimal(input.receivables, 'receivables')
  const liabilities = decimal(input.liabilities, 'liabilities')
  const accruedExpenses = decimal(input.accruedExpenses, 'accruedExpenses')
  const accruedFees = decimal(input.accruedFees, 'accruedFees')
  for (const [field, value] of Object.entries({ cash, assets, receivables, liabilities, accruedExpenses, accruedFees })) {
    assertNonNegative(value, field)
  }

  const grossAssetValue = cash.plus(assets).plus(receivables)
  const nav = grossAssetValue.minus(liabilities).minus(accruedExpenses).minus(accruedFees)
  if (nav.isNegative()) throw new AppError(422, 'NEGATIVE_NAV', 'The calculated NAV is negative')

  let navPerUnit: string | null = null
  if (input.unitsOutstanding !== undefined) {
    const units = decimal(input.unitsOutstanding, 'unitsOutstanding')
    if (units.lte(0)) throw new AppError(400, 'INVALID_UNITS', 'Units outstanding must be greater than zero')
    navPerUnit = quantize(nav.dividedBy(units), input.unitScale ?? 8)
  }

  return {
    grossAssetValue: quantize(grossAssetValue, scale),
    nav: quantize(nav, scale),
    navPerUnit,
  }
}

export type RedemptionInput = {
  requestedAmount: DecimalValue
  navPerUnit: DecimalValue
  currentUnits: DecimalValue
  redemptionFeeRate: DecimalValue
  performanceFeeRate: DecimalValue
  highWaterMarkPerUnit: DecimalValue
  currencyScale?: number
  unitScale?: number
}

export type RedemptionResult = {
  unitsToRedeem: DecimalValue
  redemptionFee: DecimalValue
  performanceFee: DecimalValue
  netPayment: DecimalValue
  remainingUnits: DecimalValue
  remainingValue: DecimalValue
}

export function calculateRedemption(input: RedemptionInput): RedemptionResult {
  const currencyScale = input.currencyScale ?? 2
  const unitScale = input.unitScale ?? 8
  const requestedAmount = decimal(input.requestedAmount, 'requestedAmount')
  const navPerUnit = decimal(input.navPerUnit, 'navPerUnit')
  const currentUnits = decimal(input.currentUnits, 'currentUnits')
  const redemptionFeeRate = decimal(input.redemptionFeeRate, 'redemptionFeeRate')
  const performanceFeeRate = decimal(input.performanceFeeRate, 'performanceFeeRate')
  const highWaterMarkPerUnit = decimal(input.highWaterMarkPerUnit, 'highWaterMarkPerUnit')

  if (requestedAmount.lte(0)) throw new AppError(400, 'INVALID_AMOUNT', 'Requested amount must be greater than zero')
  if (navPerUnit.lte(0)) throw new AppError(400, 'INVALID_NAV_PER_UNIT', 'NAV per unit must be greater than zero')
  if (currentUnits.lte(0)) throw new AppError(400, 'INVALID_UNITS', 'Current units must be greater than zero')
  if (redemptionFeeRate.lt(0) || redemptionFeeRate.gt(1)) throw new AppError(400, 'INVALID_FEE_RATE', 'Redemption fee rate must be between zero and one')
  if (performanceFeeRate.lt(0) || performanceFeeRate.gt(1)) throw new AppError(400, 'INVALID_FEE_RATE', 'Performance fee rate must be between zero and one')

  const unitsToRedeem = requestedAmount.dividedBy(navPerUnit)
  if (unitsToRedeem.gt(currentUnits)) throw new AppError(422, 'INSUFFICIENT_UNITS', 'The redemption exceeds available units')
  const redemptionFee = requestedAmount.times(redemptionFeeRate)
  const gainPerUnit = Decimal.max(0, navPerUnit.minus(highWaterMarkPerUnit))
  const performanceFee = gainPerUnit.times(unitsToRedeem).times(performanceFeeRate)
  const netPayment = requestedAmount.minus(redemptionFee).minus(performanceFee)
  if (netPayment.lt(0)) throw new AppError(422, 'FEES_EXCEED_REDEMPTION', 'Fees exceed the requested redemption amount')
  const remainingUnits = currentUnits.minus(unitsToRedeem)
  const remainingValue = remainingUnits.times(navPerUnit)

  return {
    unitsToRedeem: quantize(unitsToRedeem, unitScale),
    redemptionFee: quantize(redemptionFee, currencyScale),
    performanceFee: quantize(performanceFee, currencyScale),
    netPayment: quantize(netPayment, currencyScale),
    remainingUnits: quantize(remainingUnits, unitScale),
    remainingValue: quantize(remainingValue, currencyScale),
  }
}

export type ManagementFeeInput = {
  basisAmount: DecimalValue
  annualRate: DecimalValue
  days: number
  dayCountBasis: 360 | 365 | 366
  minimumAmount?: DecimalValue
  maximumAmount?: DecimalValue
  currencyScale?: number
}

export function calculateManagementFee(input: ManagementFeeInput): DecimalValue {
  const basis = decimal(input.basisAmount, 'basisAmount')
  const rate = decimal(input.annualRate, 'annualRate')
  if (basis.lt(0) || rate.lt(0) || input.days < 0) throw new AppError(400, 'INVALID_FEE_INPUT', 'Fee inputs cannot be negative')
  let result = basis.times(rate).times(input.days).dividedBy(input.dayCountBasis)
  if (input.minimumAmount !== undefined) result = Decimal.max(result, decimal(input.minimumAmount, 'minimumAmount'))
  if (input.maximumAmount !== undefined) result = Decimal.min(result, decimal(input.maximumAmount, 'maximumAmount'))
  return quantize(result, input.currencyScale ?? 2)
}

export type JournalLine = {
  ledgerAccountId: string
  investorAccountId?: string
  instrumentId?: string
  debit: DecimalValue
  credit: DecimalValue
  currency: string
  baseAmount?: DecimalValue
  fxObservationId?: string
  memo?: string
}

export function validateBalancedJournal(lines: JournalLine[]): void {
  if (lines.length < 2) throw new AppError(422, 'JOURNAL_TOO_SHORT', 'A journal requires at least two entries')
  const totals = new Map<string, { debit: Decimal; credit: Decimal }>()
  for (const [index, line] of lines.entries()) {
    const debit = decimal(line.debit, `lines.${index}.debit`)
    const credit = decimal(line.credit, `lines.${index}.credit`)
    if (debit.lt(0) || credit.lt(0) || debit.eq(credit) || (debit.isZero() && credit.isZero())) {
      throw new AppError(422, 'INVALID_JOURNAL_LINE', `Journal line ${index + 1} must contain exactly one positive side`)
    }
    const total = totals.get(line.currency) ?? { debit: new Decimal(0), credit: new Decimal(0) }
    total.debit = total.debit.plus(debit)
    total.credit = total.credit.plus(credit)
    totals.set(line.currency, total)
  }
  for (const [currency, total] of totals) {
    if (!total.debit.eq(total.credit)) {
      throw new AppError(422, 'UNBALANCED_JOURNAL', `Journal is not balanced in ${currency}`, [
        { field: 'lines', message: `Debit ${total.debit.toFixed()} does not equal credit ${total.credit.toFixed()}` },
      ])
    }
  }
}
