import { ArrowDownToLine, ArrowUpFromLine, Bell, FileText, LogOut, RefreshCw, ShieldCheck, WalletCards } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiRequest } from '../../api/client'
import type { Locale } from '../../domain/types'
import { useI18n } from '../../i18n/I18nProvider'

type PortalAccount = {
  id: string
  reference: string
  accountingModel: string
  seriesCode: string | null
  currency: string
  portfolioId: string
  portfolioName: string
  currentUnits: string
  navPerUnit: string | null
  navDate: string | null
  currentValue: string
  totalDeposited: string
  totalWithdrawn: string
  totalFees: string
}

type PortalSummary = {
  investor: { id: string; reference: string; displayName: string; kycStatus: string; screeningStatus: string }
  totalsByCurrency: Array<{ currency: string; currentValue: string; totalDeposited: string; totalWithdrawn: string; profitLoss: string; netReturn: string | null; totalFees: string }>
  accounts: PortalAccount[]
  bankDestinations: Array<{ id: string; label: string; bankName: string; currency: string; verificationStatus: string }>
}

type ActivityItem = {
  id: string
  reference: string
  movementType: string
  state: string
  requestedAmount: string
  netAmount: string | null
  currency: string
  requestedAt: string | null
  effectiveAt: string | null
  portfolioName: string
}

type StatementItem = { id: string; periodStart: string; periodEnd: string; locale: string; currency: string; publishedAt: string; version: number }

export function InvestorPortalPage({ userName, userEmail, onLogout }: { userName: string; userEmail: string; onLogout: () => void }) {
  const { locale, localeNames, setLocale, t } = useI18n()
  const [summary, setSummary] = useState<PortalSummary | null>(null)
  const [activity, setActivity] = useState<ActivityItem[]>([])
  const [statements, setStatements] = useState<StatementItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [action, setAction] = useState<'deposit' | 'withdrawal'>('deposit')
  const [accountId, setAccountId] = useState('')
  const [bankId, setBankId] = useState('')
  const [requestedAmount, setRequestedAmount] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [receipt, setReceipt] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [nextSummary, nextActivity, nextStatements] = await Promise.all([
        apiRequest<PortalSummary>('/api/v1/investor-portal/summary'),
        apiRequest<ActivityItem[]>('/api/v1/investor-portal/activity'),
        apiRequest<StatementItem[]>('/api/v1/investor-portal/statements'),
      ])
      setSummary(nextSummary)
      setActivity(nextActivity)
      setStatements(nextStatements)
      setAccountId((current) => current || nextSummary.accounts[0]?.id || '')
      setBankId((current) => current || nextSummary.bankDestinations.find((bank) => bank.verificationStatus === 'verified')?.id || '')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('workspace.loadError'))
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => { void refresh() }, [refresh])

  const selectedAccount = useMemo(() => summary?.accounts.find((account) => account.id === accountId) ?? null, [accountId, summary])
  const money = (value: string, currency: string) => new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 2 }).format(Number(value))
  const percent = (value: string | null) => value === null ? '—' : new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 }).format(Number(value))

  const submitRequest = async () => {
    if (!selectedAccount || !/^\d+(?:\.\d+)?$/.test(requestedAmount) || Number(requestedAmount) <= 0) return
    setSubmitting(true)
    setError(null)
    setReceipt(null)
    try {
      const endpoint = action === 'deposit' ? '/api/v1/investor-portal/deposits' : '/api/v1/investor-portal/withdrawals'
      const result = await apiRequest<{ reference: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          investorAccountId: selectedAccount.id,
          ...(action === 'withdrawal' ? { bankDestinationId: bankId } : {}),
          requestedAmount,
          currency: selectedAccount.currency,
        }),
      })
      setReceipt(result.reference)
      setRequestedAmount('')
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('workspace.loadError'))
    } finally {
      setSubmitting(false)
    }
  }

  if (loading && !summary) return <div className="app-loading" role="status"><RefreshCw className="is-spinning" /><span>{t('workspace.loading')}</span></div>

  return (
    <div className="portal-shell">
      <header className="portal-topbar">
        <div className="portal-brand"><span className="brand-mark">◉</span><span><strong>{t('app.name')}</strong><small>{t('portal.label')}</small></span></div>
        <div className="portal-utilities">
          <label className="language-select"><span className="sr-only">{t('auth.language')}</span><select value={locale} onChange={(event) => setLocale(event.target.value as Locale)}>{(Object.keys(localeNames) as Locale[]).map((item) => <option key={item} value={item}>{localeNames[item]}</option>)}</select></label>
          <button className="icon-button" aria-label={t('nav.notifications')}><Bell size={17} /></button>
          <button className="portal-profile" onClick={onLogout}><span className="avatar">{userName.slice(0, 2).toLocaleUpperCase()}</span><span><strong>{userName}</strong><small>{userEmail}</small></span><LogOut size={16} /></button>
        </div>
      </header>
      <main className="portal-main">
        <header className="portal-welcome">
          <div><small>{t('portal.label')}</small><h1>{summary?.investor.displayName ?? userName}</h1><p><ShieldCheck size={14} />{t('portal.secureView')}</p></div>
          <button className="icon-button" onClick={() => void refresh()} aria-label={t('workspace.refresh')}><RefreshCw size={16} className={loading ? 'is-spinning' : ''} /></button>
        </header>
        {error && <div className="inline-warning" role="alert">{error}</div>}
        <section className="portal-total-grid">
          {(summary?.totalsByCurrency ?? []).map((total) => (
            <article className="portal-total" key={total.currency}>
              <div><span>{t('portal.currentValue')}</span><strong><bdi dir="ltr">{money(total.currentValue, total.currency)}</bdi></strong></div>
              <dl>
                <div><dt>{t('portal.totalDeposited')}</dt><dd><bdi dir="ltr">{money(total.totalDeposited, total.currency)}</bdi></dd></div>
                <div><dt>{t('portal.totalWithdrawn')}</dt><dd><bdi dir="ltr">{money(total.totalWithdrawn, total.currency)}</bdi></dd></div>
                <div><dt>{t('portal.profitLoss')}</dt><dd><bdi dir="ltr">{money(total.profitLoss, total.currency)}</bdi></dd></div>
                <div><dt>{t('portal.netReturn')}</dt><dd><bdi dir="ltr">{percent(total.netReturn)}</bdi></dd></div>
              </dl>
            </article>
          ))}
        </section>
        <div className="portal-layout">
          <div className="portal-content">
            <section className="portal-card">
              <header><h2>{t('portal.accounts')}</h2><small>{summary?.accounts.length ?? 0} {t('workspace.records')}</small></header>
              <div className="portal-account-list">
                {(summary?.accounts ?? []).map((account) => <article key={account.id}><div><strong>{account.portfolioName}</strong><small><bdi dir="ltr">{account.reference} · {account.seriesCode ?? account.accountingModel}</bdi></small></div><div><strong><bdi dir="ltr">{money(account.currentValue, account.currency)}</bdi></strong><small>{t('portal.units')} <bdi dir="ltr">{new Intl.NumberFormat(locale, { maximumFractionDigits: 8 }).format(Number(account.currentUnits))}</bdi></small></div><div><span>{t('portal.navPerUnit')}</span><bdi dir="ltr">{account.navPerUnit ? money(account.navPerUnit, account.currency) : '—'}</bdi></div></article>)}
              </div>
            </section>
            <section className="portal-card">
              <header><h2>{t('portal.recentActivity')}</h2><small>{activity.length} {t('workspace.records')}</small></header>
              <div className="portal-activity-list">
                {activity.length === 0 && <div className="workspace-empty">{t('portal.noActivity')}</div>}
                {activity.slice(0, 20).map((item) => <article key={item.id}><span className={`portal-activity-icon portal-activity-icon--${item.movementType}`}>{['deposit', 'subscription'].includes(item.movementType) ? <ArrowDownToLine size={16} /> : <ArrowUpFromLine size={16} />}</span><span><strong>{item.portfolioName}</strong><small><bdi dir="ltr">{item.reference}</bdi> · {item.movementType.replaceAll('_', ' ')}</small></span><span><strong><bdi dir="ltr">{money(item.netAmount ?? item.requestedAmount, item.currency)}</bdi></strong><small>{item.state.replaceAll('_', ' ')}</small></span></article>)}
              </div>
            </section>
            <section className="portal-card">
              <header><h2>{t('portal.statements')}</h2><small>{statements.length} {t('workspace.records')}</small></header>
              {statements.length === 0 ? <div className="workspace-empty"><FileText size={18} />{t('portal.noStatements')}</div> : statements.map((statement) => <div className="portal-statement" key={statement.id}><WalletCards size={18} /><span><strong>{statement.periodStart} — {statement.periodEnd}</strong><small>{statement.locale} · {statement.currency}</small></span></div>)}
            </section>
          </div>
          <aside className="portal-action-card">
            <header><h2>{t('portal.requestFunds')}</h2><p>{t('portal.requestHint')}</p></header>
            <div className="portal-action-tabs"><button className={action === 'deposit' ? 'is-selected' : ''} onClick={() => setAction('deposit')}><ArrowDownToLine size={16} />{t('module.deposits')}</button><button className={action === 'withdrawal' ? 'is-selected' : ''} onClick={() => setAction('withdrawal')}><ArrowUpFromLine size={16} />{t('module.withdrawals')}</button></div>
            <label><span>{t('portal.account')}</span><select value={accountId} onChange={(event) => setAccountId(event.target.value)}>{(summary?.accounts ?? []).map((account) => <option key={account.id} value={account.id}>{account.portfolioName} · {account.reference}</option>)}</select></label>
            {action === 'withdrawal' && <label><span>{t('portal.bankDestination')}</span><select value={bankId} onChange={(event) => setBankId(event.target.value)}>{(summary?.bankDestinations ?? []).filter((bank) => bank.verificationStatus === 'verified').map((bank) => <option key={bank.id} value={bank.id}>{bank.label} · {bank.bankName}</option>)}</select></label>}
            <label><span>{t('workspace.amount')} ({selectedAccount?.currency ?? '—'})</span><input inputMode="decimal" value={requestedAmount} onChange={(event) => setRequestedAmount(event.target.value)} placeholder="0.00" /></label>
            <button className="button button--primary" disabled={submitting || !requestedAmount || (action === 'withdrawal' && !bankId)} onClick={() => void submitRequest()}>{submitting ? t('portal.submitting') : action === 'deposit' ? t('portal.requestDeposit') : t('portal.requestWithdrawal')}</button>
            {receipt && <div className="portal-receipt"><ShieldCheck size={17} /><span>{t('portal.requestRecorded')}<bdi dir="ltr">{receipt}</bdi></span></div>}
            <small>{t('portal.approvalNotice')}</small>
          </aside>
        </div>
      </main>
    </div>
  )
}
