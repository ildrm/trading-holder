import { useEffect, useState, type ReactNode } from 'react'
import {
  Bell,
  BookOpenText,
  BriefcaseBusiness,
  ChartNoAxesCombined,
  ChevronDown,
  CircleHelp,
  Command,
  Landmark,
  LayoutDashboard,
  Menu,
  Moon,
  Search,
  ShieldCheck,
  Sun,
  LogOut,
  UsersRound,
  WalletCards,
  X,
} from 'lucide-react'
import type { Locale } from '../domain/types'
import { useI18n } from '../i18n/I18nProvider'
import type { WorkspacePage } from '../domain/navigation'
import { apiRequest } from '../api/client'

interface AppShellProps {
  children: ReactNode
  page: WorkspacePage
  onNavigate: (page: WorkspacePage) => void
  onOpenCommands: () => void
  collapsed: boolean
  onToggleCollapsed: () => void
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  userName: string
  userEmail: string
  onLogout: () => void
  capabilities: Set<string>
}

const navItems = [
  { key: 'nav.overview', icon: LayoutDashboard, page: 'dashboard' as const, capability: 'dashboard.read' },
  { key: 'nav.investors', icon: UsersRound, page: 'investors' as const, capability: 'investor.read' },
  { key: 'nav.portfolios', icon: BriefcaseBusiness, page: 'portfolios' as const, capability: 'portfolio.read' },
  { key: 'nav.trading', icon: ChartNoAxesCombined, page: 'trading' as const, capability: 'trading.read' },
  { key: 'nav.cash', icon: Landmark, page: 'cash' as const, capability: 'withdrawal.read' },
  { key: 'nav.accounting', icon: BookOpenText, page: 'accounting' as const, capability: 'ledger.read' },
  { key: 'nav.controls', icon: ShieldCheck, page: 'controls' as const, capability: 'risk.read' },
  { key: 'nav.reports', icon: WalletCards, page: 'reports' as const, capability: 'report.read' },
] as const

export function AppShell({
  children,
  page,
  onNavigate,
  onOpenCommands,
  collapsed,
  onToggleCollapsed,
  theme,
  onToggleTheme,
  userName,
  userEmail,
  onLogout,
  capabilities,
}: AppShellProps) {
  const { locale, localeNames, setLocale, t } = useI18n()
  const [unreadNotifications, setUnreadNotifications] = useState(0)
  const hasCapability = (capability: string) => capabilities.has('*') || capabilities.has(capability)
  const visibleNavItems = navItems.filter((item) => hasCapability(item.capability))

  useEffect(() => {
    if (!hasCapability('notification.read')) return
    let active = true
    void apiRequest<{ unreadCount: number }>('/api/v1/notifications?unread=true&limit=1')
      .then((result) => { if (active) setUnreadNotifications(result.unreadCount) })
      .catch(() => undefined)
    return () => { active = false }
  }, [capabilities])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === 'k') {
        event.preventDefault()
        onOpenCommands()
      }
      if (event.key === '/' && !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) {
        event.preventDefault()
        onOpenCommands()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onOpenCommands])

  return (
    <div className={`app-shell app-shell--${theme}${collapsed ? ' app-shell--collapsed' : ''}`} data-theme={theme}>
      <a className="skip-link" href="#main-content">{t('app.skipToContent')}</a>
      <aside className="sidebar" aria-label={t('app.primaryNavigation')}>
        <div className="sidebar__brand">
          <span className="brand-mark" aria-hidden="true">◉</span>
          {!collapsed && <strong>{t('app.name')}</strong>}
        </div>
        <nav className="sidebar__nav">
          {visibleNavItems.map((item) => {
            const Icon = item.icon
            const selected = page === item.page || (page === 'withdrawal' && item.page === 'cash')
            return (
              <button
                key={item.key}
                className={`sidebar__item${selected ? ' is-selected' : ''}`}
                onClick={() => onNavigate(item.page)}
                aria-current={selected ? 'page' : undefined}
                title={collapsed ? t(item.key) : undefined}
              >
                <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
                {!collapsed && <span>{t(item.key)}</span>}
              </button>
            )
          })}
        </nav>
        <div className="sidebar__footer">
          <button className="sidebar__item"><CircleHelp size={19} />{!collapsed && <span>{t('nav.help')}</span>}</button>
          <button className="sidebar__profile" aria-label={t('auth.signOut')} onClick={onLogout} title={t('auth.signOut')}>
            <span className="avatar">{userName.split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()}</span>
            {!collapsed && <span><strong>{userName}</strong><small>{userEmail}</small></span>}
            {!collapsed && <LogOut size={15} />}
          </button>
          <button className="sidebar__collapse" onClick={onToggleCollapsed} aria-label={collapsed ? t('app.expandNavigation') : t('app.collapseNavigation')}>
            {collapsed ? <Menu size={18} /> : <X size={18} />}
          </button>
        </div>
      </aside>

      <div className="shell-main">
        <header className="topbar">
          <div className="topbar__context">
            <button className="context-switcher"><BriefcaseBusiness size={16} /><span>{t('app.allPortfolios')}</span><ChevronDown size={15} /></button>
          </div>
          <button className="global-search" onClick={onOpenCommands}>
            <Search size={17} aria-hidden="true" />
            <span>{t('app.search')}</span>
            <kbd><Command size={12} />K</kbd>
          </button>
          <div className="topbar__utilities">
            <span className="data-freshness"><span className="live-dot" />{t('app.marketFresh')}</span>
            <span className="timezone">{t('app.timezone')}</span>
            <button className="icon-button" onClick={onToggleTheme} aria-label={t('app.toggleTheme')}>{theme === 'light' ? <Moon size={17} /> : <Sun size={17} />}</button>
            <label className="language-select">
              <span className="sr-only">{t('auth.language')}</span>
              <select value={locale} onChange={(event) => setLocale(event.target.value as Locale)}>
                {(Object.keys(localeNames) as Locale[]).map((item) => <option key={item} value={item}>{localeNames[item]}</option>)}
              </select>
            </label>
            <button className="notification-button" aria-label={t('nav.notifications')} onClick={() => onNavigate('notifications')}>
              <Bell size={18} />
              {unreadNotifications > 0 && <span>{unreadNotifications > 99 ? '99+' : unreadNotifications}</span>}
            </button>
          </div>
        </header>
        <main id="main-content" className="main-content">{children}</main>
        <footer className="status-footer">
          <span><span className="live-dot" />{t('app.apiHealthy')}</span>
          <span>{t('app.marketConnected')}</span>
          <span>{t('dashboard.reconciliation')} · <strong>1 {t('app.reconciliationBreak')}</strong></span>
          <span className="status-footer__version">v0.1.0</span>
        </footer>
      </div>

      <nav className="mobile-nav" aria-label={t('app.mobileNavigation')}>
        {visibleNavItems.slice(0, 4).map((item) => {
          const Icon = item.icon
          const selected = page === item.page
          return <button key={item.key} className={selected ? 'is-selected' : ''} onClick={() => onNavigate(item.page)}><Icon size={20} /><span>{t(item.key)}</span></button>
        })}
        {hasCapability('withdrawal.read') && <button className={page === 'cash' || page === 'withdrawal' ? 'is-selected mobile-nav__action' : 'mobile-nav__action'} onClick={() => onNavigate('cash')}><Landmark size={21} /><span>{t('nav.cash')}</span></button>}
      </nav>
    </div>
  )
}
