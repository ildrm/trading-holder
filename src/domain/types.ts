export type Locale = 'en' | 'fa' | 'ar' | 'tr' | 'ru' | 'zh-CN' | 'fr' | 'de' | 'es' | 'it'

export type Direction = 'rtl' | 'ltr'

export type StatusTone = 'neutral' | 'positive' | 'warning' | 'critical' | 'information'

export type StatusKey =
  | 'status.final'
  | 'status.pending'
  | 'status.fresh'
  | 'status.stale'
  | 'status.reconciled'
  | 'status.break'

export interface PortfolioRow {
  id: string
  name: string
  strategy: string
  nav: string
  currency: string
  pnlAmount: string
  pnlPercent: string
  cash: string
  exposure: string
  navStatus: StatusKey
  priceStatus: StatusKey
  reconciliationStatus: StatusKey
}

export interface ActionItem {
  id: string
  labelKey:
    | 'dashboard.pendingApprovals'
    | 'dashboard.withdrawalsFunding'
    | 'dashboard.stalePrices'
    | 'dashboard.criticalBreak'
    | 'dashboard.riskBreaches'
  detail: string
  count: number
  tone: StatusTone
  destination: 'withdrawal' | 'dashboard'
}

export interface AttributionItem {
  id: string
  name: string
  amount: string
  share: string
  direction: 'positive' | 'negative'
}

export interface SettlementItem {
  id: string
  portfolio: string
  instrument: string
  amount: string
  date: string
  sideKey: 'dashboard.buy' | 'dashboard.sell' | 'dashboard.coupon'
}

export interface AuditStep {
  id: string
  actor: string
  descriptionKey:
    | 'withdrawal.auditRequested'
    | 'withdrawal.auditNav'
    | 'withdrawal.auditFee'
    | 'withdrawal.auditFirstApproval'
  time: string
}
