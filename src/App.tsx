import { useCallback, useState } from 'react'
import { AppShell } from './components/AppShell'
import { CommandPalette } from './components/CommandPalette'
import { DashboardPage } from './features/dashboard/DashboardPage'
import { WithdrawalApprovalPage } from './features/withdrawals/WithdrawalApprovalPage'
import { useAuth } from './auth/AuthProvider'
import { LoginPage } from './features/auth/LoginPage'
import { WorkspacePage } from './features/workspace/WorkspacePage'
import { NotificationsPage } from './features/notifications/NotificationsPage'
import { InvestorPortalPage } from './features/portal/InvestorPortalPage'
import { pageFromHash, pageHashes, type WorkspacePage as WorkspacePageId } from './domain/navigation'
import { useI18n } from './i18n/I18nProvider'

const getInitialPage = (): WorkspacePageId => pageFromHash(window.location.hash)

function getInitialTheme(): 'light' | 'dark' {
  const saved = window.localStorage.getItem('madar.theme')
  return saved === 'dark' ? 'dark' : 'light'
}

export default function App() {
  const { t } = useI18n()
  const { user, capabilities, loading, logout } = useAuth()
  const [page, setPage] = useState<WorkspacePageId>(getInitialPage)
  const [commandsOpen, setCommandsOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme)

  const navigate = useCallback((nextPage: WorkspacePageId) => {
    setPage(nextPage)
    window.history.replaceState(null, '', pageHashes[nextPage])
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  const toggleTheme = () => {
    setTheme((current) => {
      const next = current === 'light' ? 'dark' : 'light'
      window.localStorage.setItem('madar.theme', next)
      return next
    })
  }

  if (loading) return <div className="app-loading" role="status"><span className="brand-mark">◉</span><span>{t('workspace.loading')}</span></div>
  if (!user) return <LoginPage />
  if (capabilities.has('portal.read') && !capabilities.has('*') && !capabilities.has('dashboard.read')) {
    return <InvestorPortalPage userName={user.displayName} userEmail={user.email} onLogout={() => void logout()} />
  }

  const content = page === 'dashboard'
    ? <DashboardPage onNavigate={navigate} onOpenCommands={() => setCommandsOpen(true)} />
    : page === 'withdrawal'
      ? <WithdrawalApprovalPage onBack={() => navigate('cash')} />
      : page === 'notifications'
        ? <NotificationsPage />
        : <WorkspacePage page={page} capabilities={capabilities} />

  return (
    <AppShell
      page={page}
      onNavigate={navigate}
      onOpenCommands={() => setCommandsOpen(true)}
      collapsed={collapsed}
      onToggleCollapsed={() => setCollapsed((value) => !value)}
      theme={theme}
      onToggleTheme={toggleTheme}
      userName={user.displayName}
      userEmail={user.email}
      onLogout={() => void logout()}
      capabilities={capabilities}
    >
      {content}
      <CommandPalette open={commandsOpen} onClose={() => setCommandsOpen(false)} onNavigate={navigate} />
    </AppShell>
  )
}
