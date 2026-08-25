export type WorkspacePage =
  | 'dashboard'
  | 'investors'
  | 'portfolios'
  | 'trading'
  | 'cash'
  | 'accounting'
  | 'controls'
  | 'reports'
  | 'notifications'
  | 'withdrawal'

export const pageHashes: Record<WorkspacePage, string> = {
  dashboard: '#/overview',
  investors: '#/investors',
  portfolios: '#/portfolios',
  trading: '#/trading/orders',
  cash: '#/cash',
  accounting: '#/accounting/nav',
  controls: '#/controls',
  reports: '#/reports',
  notifications: '#/notifications',
  withdrawal: '#/cash/withdrawals/approval',
}

export function pageFromHash(hash: string): WorkspacePage {
  if (hash.includes('/cash/withdrawals/') && hash.includes('approval')) return 'withdrawal'
  if (hash.startsWith('#/investors')) return 'investors'
  if (hash.startsWith('#/portfolios')) return 'portfolios'
  if (hash.startsWith('#/trading')) return 'trading'
  if (hash.startsWith('#/cash')) return 'cash'
  if (hash.startsWith('#/accounting')) return 'accounting'
  if (hash.startsWith('#/controls')) return 'controls'
  if (hash.startsWith('#/reports')) return 'reports'
  if (hash.startsWith('#/notifications')) return 'notifications'
  return 'dashboard'
}
