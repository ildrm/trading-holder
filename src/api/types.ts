export type DashboardResponse = {
  asOf: string | null
  kpis: {
    aum: string
    todayPnl: string
    availableCash: string
    netFlow: string
    currency: string
  }
  portfolios: Array<{
    id: string
    name: string
    strategy: string
    nav: string
    pnlAmount: string
    pnlPercent: string
    cash: string
    exposure: string
    navStatus: string
    priceStatus: string
    reconciliationStatus: string
    currency: string
  }>
  attribution: Array<{
    id: string
    name: string
    amount: string
    share: string
    direction: 'positive' | 'negative'
  }>
  actions: Array<{
    id: string
    type: 'pending_approvals' | 'withdrawals_funding' | 'stale_prices' | 'critical_breaks'
    count: number
    severity: 'information' | 'warning' | 'critical'
  }>
  trend: Array<{ date: string; value: string }>
  settlements: Array<{
    id: string
    portfolio: string
    instrument: string
    amount: string
    date: string
    side: 'buy' | 'sell'
  }>
}

export type WithdrawalListItem = {
  id: string
  reference: string
  state: string
  requestedAmount: string
  netAmount: string | null
  currency: string
  currentApprovalStage: number
  liquidityShortfall: string
  version: number
  requestedAt: string
  investorName: string
  portfolioName: string
}

export type WithdrawalDetail = {
  id: string
  reference: string
  state: string
  requested_amount: string
  gross_amount: string | null
  net_amount: string | null
  currency: string
  requested_at: string
  effective_at: string | null
  settlement_date: string | null
  current_approval_stage: number
  applicable_nav_per_unit: string | null
  redemption_fee: string
  performance_fee: string
  requested_units: string | null
  units_redeemed: string | null
  remaining_units: string | null
  liquidity_shortfall: string
  remaining_value: string | null
  available_cash: string | null
  funding_plan: Array<{ symbol: string; notional: string }>
  calculation_version: number
  version: number
  investor_reference: string
  investor_name: string
  series_code: string
  portfolio_name: string
  current_nav: string | null
  current_units: string
  eligible_value: string | null
  kyc_status: string
  screening_status: string
  account_status: string
  bank_label: string | null
  bank_name: string | null
  bank_verification_status: string | null
  approvals: Array<{
    id: string
    stage: number
    decision: string
    decision_note: string | null
    decided_at: string | null
    maker_name: string
    checker_name: string | null
  }>
  audit: Array<{
    id: string
    action: string
    object_version: number | null
    reason: string | null
    source: string
    correlation_id: string
    occurred_at: string
    actor_name: string | null
  }>
}

export type WithdrawalDecisionResponse = {
  id: string
  reference: string
  decision: 'approved' | 'returned' | 'rejected'
  state: string
  version: number
  completedStage: number
  currentApprovalStage: number
  correlationId: string
  decidedAt: string
}
