import type { AuditStep } from '../domain/types'

interface WithdrawalCalculationRow {
  labelKey:
    | 'withdrawal.currentNav'
    | 'withdrawal.navPerUnit'
    | 'withdrawal.unitsRedeem'
    | 'withdrawal.redemptionFee'
    | 'withdrawal.performanceFee'
    | 'withdrawal.netPayment'
    | 'withdrawal.remainingUnits'
    | 'withdrawal.remainingValue'
  value: string
  source: string
  emphasis?: 'positive'
}

export const withdrawalCalculation: WithdrawalCalculationRow[] = [
  { labelKey: 'withdrawal.currentNav', value: '$1,864,920.44', source: 'NAV-2026-08-24-v3' },
  { labelKey: 'withdrawal.navPerUnit', value: '$128.4471', source: '2026-08-24 09:10 UTC' },
  { labelKey: 'withdrawal.unitsRedeem', value: '3,269.8294', source: '$420,000.00 ÷ $128.4471' },
  { labelKey: 'withdrawal.redemptionFee', value: '$3,150.00', source: '1.25% · Series B' },
  { labelKey: 'withdrawal.performanceFee', value: '$12,884.62', source: '10% · Investor HWM' },
  { labelKey: 'withdrawal.netPayment', value: '$403,965.38', source: '$420,000.00 − fees', emphasis: 'positive' },
  { labelKey: 'withdrawal.remainingUnits', value: '11,248.4478', source: '14,518.2772 − 3,269.8294' },
  { labelKey: 'withdrawal.remainingValue', value: '$1,444,920.44', source: 'Remaining units × NAV/Unit' },
]

export const withdrawalAudit: AuditStep[] = [
  { id: 'wa-1', actor: 'Investor Portal', descriptionKey: 'withdrawal.auditRequested', time: '10:24:12' },
  { id: 'wa-2', actor: 'Valuation Engine', descriptionKey: 'withdrawal.auditNav', time: '10:26:04' },
  { id: 'wa-3', actor: 'Fee Engine', descriptionKey: 'withdrawal.auditFee', time: '10:27:18' },
  { id: 'wa-4', actor: 'Mehdi Saeedi', descriptionKey: 'withdrawal.auditFirstApproval', time: '10:39:42' },
]

export const approvalChecks = [
  { labelKey: 'withdrawal.kyc', valueKey: 'withdrawal.verified', tone: 'positive' },
  { labelKey: 'withdrawal.bank', valueKey: 'withdrawal.verified', tone: 'positive' },
  { labelKey: 'withdrawal.screening', valueKey: 'withdrawal.clear', tone: 'positive' },
  { labelKey: 'withdrawal.balanceCheck', valueKey: 'withdrawal.passed', tone: 'positive' },
  { labelKey: 'withdrawal.liquidityShortfall', valueKey: 'withdrawal.needsFunding', tone: 'warning' },
] as const
