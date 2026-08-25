import type { ActionItem, AttributionItem, PortfolioRow, SettlementItem } from '../domain/types'

export const portfolios: PortfolioRow[] = [
  {
    id: 'pf-orion',
    name: 'Orion Global Equity',
    strategy: 'Global Equity',
    nav: '$38,612,340.21',
    currency: 'USD',
    pnlAmount: '+$684,920.00',
    pnlPercent: '+1.81%',
    cash: '$5,210,543.92',
    exposure: '92.3%',
    navStatus: 'status.final',
    priceStatus: 'status.fresh',
    reconciliationStatus: 'status.reconciled',
  },
  {
    id: 'pf-atlas',
    name: 'Atlas Digital Assets',
    strategy: 'Digital Assets',
    nav: '$17,845,220.77',
    currency: 'USD',
    pnlAmount: '+$593,410.00',
    pnlPercent: '+3.44%',
    cash: '$3,602,114.58',
    exposure: '78.6%',
    navStatus: 'status.pending',
    priceStatus: 'status.stale',
    reconciliationStatus: 'status.break',
  },
  {
    id: 'pf-caspian',
    name: 'Caspian Macro Income',
    strategy: 'Macro Income',
    nav: '$15,927,845.66',
    currency: 'USD',
    pnlAmount: '+$214,554.62',
    pnlPercent: '+0.77%',
    cash: '$2,498,223.10',
    exposure: '64.1%',
    navStatus: 'status.final',
    priceStatus: 'status.fresh',
    reconciliationStatus: 'status.reconciled',
  },
  {
    id: 'pf-mehr',
    name: 'Mehr Gold & FX',
    strategy: 'Gold & FX',
    nav: '$11,884,023.54',
    currency: 'USD',
    pnlAmount: '-$5,999.38',
    pnlPercent: '-0.05%',
    cash: '$1,097,338.80',
    exposure: '88.7%',
    navStatus: 'status.pending',
    priceStatus: 'status.fresh',
    reconciliationStatus: 'status.reconciled',
  },
]

export const actionItems: ActionItem[] = [
  {
    id: 'approvals',
    labelKey: 'dashboard.pendingApprovals',
    detail: '2 SLA < 4h',
    count: 5,
    tone: 'information',
    destination: 'withdrawal',
  },
  {
    id: 'withdrawals',
    labelKey: 'dashboard.withdrawalsFunding',
    detail: '$1.28M',
    count: 3,
    tone: 'warning',
    destination: 'withdrawal',
  },
  {
    id: 'prices',
    labelKey: 'dashboard.stalePrices',
    detail: 'BTC/USDT · XAU/USD',
    count: 2,
    tone: 'warning',
    destination: 'dashboard',
  },
  {
    id: 'reconciliation',
    labelKey: 'dashboard.criticalBreak',
    detail: 'Binance Prime · $42,180',
    count: 1,
    tone: 'critical',
    destination: 'dashboard',
  },
  {
    id: 'risk',
    labelKey: 'dashboard.riskBreaches',
    detail: '0',
    count: 0,
    tone: 'neutral',
    destination: 'dashboard',
  },
]

export const attributions: AttributionItem[] = [
  { id: 'global', name: 'Global Equity', amount: '+$684,920.00', share: '45.9%', direction: 'positive' },
  { id: 'digital', name: 'Digital Assets', amount: '+$593,410.00', share: '39.7%', direction: 'positive' },
  { id: 'macro', name: 'Macro Income', amount: '+$214,554.62', share: '14.4%', direction: 'positive' },
]

export const settlements: SettlementItem[] = [
  { id: 'st-1', portfolio: 'Orion Global Equity', instrument: 'AAPL', amount: '$1,250,000', date: '2026-08-26', sideKey: 'dashboard.buy' },
  { id: 'st-2', portfolio: 'Atlas Digital Assets', instrument: 'BTC/USDT', amount: '$780,000', date: '2026-08-27', sideKey: 'dashboard.sell' },
  { id: 'st-3', portfolio: 'Caspian Macro Income', instrument: 'US10Y', amount: '$215,400', date: '2026-08-28', sideKey: 'dashboard.coupon' },
  { id: 'st-4', portfolio: 'Mehr Gold & FX', instrument: 'GLD', amount: '$950,000', date: '2026-08-29', sideKey: 'dashboard.buy' },
]

export const performancePoints: Record<string, number[]> = {
  '1D': [18, 22, 21, 27, 31, 29, 36, 41, 39, 46, 43, 48, 52, 49, 56, 61, 57, 64, 62, 69, 66, 74, 71, 79],
  '1W': [34, 31, 38, 36, 44, 49, 47, 53, 55, 51, 58, 61, 64, 59, 66, 70, 72, 76, 73, 78, 82, 80, 85, 88],
  '1M': [24, 29, 27, 35, 31, 38, 42, 40, 46, 44, 49, 55, 52, 58, 61, 57, 65, 69, 64, 72, 75, 78, 81, 86],
  YTD: [16, 20, 28, 24, 33, 37, 35, 42, 48, 45, 51, 57, 54, 62, 59, 67, 70, 66, 74, 77, 73, 81, 84, 88],
}
