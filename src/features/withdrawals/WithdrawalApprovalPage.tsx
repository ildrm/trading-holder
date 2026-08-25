import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpLeft,
  Banknote,
  Calculator,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock3,
  ExternalLink,
  FileClock,
  Landmark,
  LoaderCircle,
  RotateCcw,
  ShieldCheck,
  UserRound,
  XCircle,
} from 'lucide-react'
import { apiRequest } from '../../api/client'
import type { WithdrawalDecisionResponse, WithdrawalDetail, WithdrawalListItem } from '../../api/types'
import { FinancialValue } from '../../components/ui/FinancialValue'
import { StatusIndicator } from '../../components/ui/StatusIndicator'
import { useI18n } from '../../i18n/I18nProvider'
import { formatDateTime, formatDecimal, formatMoney } from '../../lib/format'

interface WithdrawalApprovalPageProps {
  onBack: () => void
}

type Decision = 'approved' | 'returned' | 'rejected'

export function WithdrawalApprovalPage({ onBack }: WithdrawalApprovalPageProps) {
  const { locale, t } = useI18n()
  const [withdrawal, setWithdrawal] = useState<WithdrawalDetail | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [note, setNote] = useState('')
  const [breakdownOpen, setBreakdownOpen] = useState(false)
  const [receipt, setReceipt] = useState<WithdrawalDecisionResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const rows = await apiRequest<WithdrawalListItem[]>('/api/v1/withdrawals?state=pending_approval&limit=1')
      if (!rows[0]) throw new Error(t('workspace.empty'))
      setWithdrawal(await apiRequest<WithdrawalDetail>(`/api/v1/withdrawals/${rows[0].id}`))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('workspace.loadError'))
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => { void load() }, [load])

  const canDecide = acknowledged && note.trim().length >= 8 && !submitting && !receipt && withdrawal?.state === 'pending_approval'

  const receiptText = useMemo(() => {
    if (receipt?.decision === 'approved') return t('withdrawal.approvedReceipt')
    if (receipt?.decision === 'returned') return t('withdrawal.return')
    if (receipt?.decision === 'rejected') return t('withdrawal.reject')
    return null
  }, [receipt, t])

  const decide = async (decision: Decision) => {
    if (!withdrawal || !canDecide) return
    setSubmitting(true)
    setError(null)
    try {
      const result = await apiRequest<WithdrawalDecisionResponse>(`/api/v1/withdrawals/${withdrawal.id}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          expectedVersion: withdrawal.version,
          decision,
          reasonCode: decision === 'approved' ? 'controls_verified' : 'manual_review',
          decisionNote: note.trim(),
          acknowledged: true,
        }),
      })
      setReceipt(result)
      setWithdrawal((current) => current ? { ...current, state: result.state, version: result.version, current_approval_stage: result.currentApprovalStage } : current)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('workspace.loadError'))
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) return <div className="page-state"><LoaderCircle className="is-spinning" size={22} /><span>{t('workspace.loading')}</span></div>
  if (!withdrawal) return <div className="page-state page-state--error"><span>{error ?? t('workspace.loadError')}</span><button className="button button--primary" onClick={() => void load()}>{t('workspace.refresh')}</button><button className="button button--secondary" onClick={onBack}>{t('withdrawal.back')}</button></div>

  const money = (value: string | null | undefined) => formatMoney(value ?? '0', withdrawal.currency, locale)
  const navPerUnit = withdrawal.applicable_nav_per_unit ?? '0'
  const requestedUnits = withdrawal.requested_units ?? '0'
  const remainingUnits = withdrawal.remaining_units ?? '0'
  const remainingValue = withdrawal.remaining_value ?? '0'
  const availableCash = withdrawal.available_cash ?? '0'
  const auditId = receipt?.correlationId ?? withdrawal.audit.at(-1)?.correlation_id ?? '—'
  const currentApproval = withdrawal.approvals.find((approval) => approval.decision === 'pending')
  const firstApproval = withdrawal.approvals.find((approval) => approval.stage === 1)

  const calculations = [
    { label: t('withdrawal.currentNav'), value: money(withdrawal.current_nav), source: `NAV · ${withdrawal.effective_at?.slice(0, 10) ?? t('status.final')}` },
    { label: t('withdrawal.navPerUnit'), value: money(navPerUnit), source: `${t('status.final')} NAV` },
    { label: t('withdrawal.unitsRedeem'), value: formatDecimal(requestedUnits, locale), source: `${money(withdrawal.requested_amount)} ÷ ${money(navPerUnit)}` },
    { label: t('withdrawal.redemptionFee'), value: money(withdrawal.redemption_fee), source: t('common.feeRule') },
    { label: t('withdrawal.performanceFee'), value: money(withdrawal.performance_fee), source: 'HWM' },
    { label: t('withdrawal.netPayment'), value: money(withdrawal.net_amount), source: `${t('withdrawal.requestedAmount')} − ${t('withdrawal.redemptionFee')} − ${t('withdrawal.performanceFee')}`, emphasis: true },
    { label: t('withdrawal.remainingUnits'), value: formatDecimal(remainingUnits, locale), source: `${formatDecimal(withdrawal.current_units, locale)} − ${formatDecimal(requestedUnits, locale)}` },
    { label: t('withdrawal.remainingValue'), value: money(remainingValue), source: `${t('withdrawal.remainingUnits')} × ${t('withdrawal.navPerUnit')}` },
  ]

  return (
    <div className="withdrawal-page">
      <header className="case-header">
        <div className="case-header__title">
          <button className="icon-button" onClick={onBack} aria-label={t('withdrawal.back')}><ArrowLeft className="directional-icon" size={18} /></button>
          <div>
            <p className="case-id"><span>{t('nav.cash')}</span><span>/</span><span>{withdrawal.reference}</span></p>
            <div className="case-title-row"><h1>{t('withdrawal.title')}</h1><StatusIndicator label={withdrawal.current_approval_stage === 2 ? t('withdrawal.secondApproval') : withdrawal.state} tone="warning" /></div>
          </div>
        </div>
        <div className="case-header__meta">
          <span><FileClock size={15} />API</span>
          <span><CalendarDays size={15} /><bdi dir="ltr">{formatDateTime(withdrawal.requested_at, locale)}</bdi></span>
          <span><bdi dir="ltr">{withdrawal.currency} · calculation v{withdrawal.calculation_version}</bdi></span>
        </div>
      </header>

      {error && <p className="inline-warning" role="alert"><AlertTriangle size={16} />{error}</p>}
      {receiptText && receipt && (
        <section className={`decision-receipt decision-receipt--${receipt.decision}`} role="status">
          <CheckCircle2 size={20} />
          <div><strong>{receiptText}</strong><small><bdi dir="ltr">{receipt.correlationId} · {formatDateTime(receipt.decidedAt, locale)}</bdi></small></div>
          <button className="button button--secondary" onClick={onBack}>{t('withdrawal.back')}</button>
        </section>
      )}

      <section className="transaction-band" aria-label={t('withdrawal.title')}>
        <div><span>{t('withdrawal.requestedAmount')}</span><FinancialValue value={money(withdrawal.requested_amount)} size="lg" /></div>
        <div><span>{t('withdrawal.eligibleValue')}</span><FinancialValue value={money(withdrawal.eligible_value)} size="lg" /></div>
        <div className="transaction-band__warning"><span>{t('withdrawal.liquidity')}</span><FinancialValue value={money(withdrawal.liquidity_shortfall)} tone="warning" size="lg" /><small>{t('withdrawal.needsFunding')}</small></div>
        <div><span>{t('withdrawal.approvalSla')}</span><strong className="sla"><Clock3 size={20} />{t('withdrawal.timeLeft')}</strong></div>
      </section>

      <div className="withdrawal-layout">
        <aside className="case-context">
          <section>
            <h2>{withdrawal.reference}</h2>
            <dl>
              <div><dt>{t('common.investor')}</dt><dd>{withdrawal.investor_name}</dd></div>
              <div><dt>{t('common.investorId')}</dt><dd><bdi dir="ltr">{withdrawal.investor_reference}</bdi></dd></div>
              <div><dt>{t('common.series')}</dt><dd><bdi dir="ltr">{withdrawal.series_code}</bdi></dd></div>
              <div><dt>{t('dashboard.portfolio')}</dt><dd><bdi dir="ltr">{withdrawal.portfolio_name}</bdi></dd></div>
              <div><dt>{t('common.source')}</dt><dd>API</dd></div>
            </dl>
          </section>
          <section>
            <h3>{t('common.linkedEvidence')}</h3>
            <button className="context-link"><ShieldCheck size={15} />{t('common.ownership')}<ExternalLink size={13} /></button>
            <button className="context-link"><Landmark size={15} />{withdrawal.bank_label ?? t('withdrawal.bank')}<ExternalLink size={13} /></button>
            <button className="context-link"><FileClock size={15} />{t('common.investorRequest')}<ExternalLink size={13} /></button>
            <button className="context-link"><Calculator size={15} />{t('common.feeRule')} · {withdrawal.series_code}<ExternalLink size={13} /></button>
          </section>
        </aside>

        <div className="withdrawal-main">
          <section className="calculation-section" aria-labelledby="calculation-title">
            <header className="section-header">
              <div><p className="section-header__eyeline">{t('common.calculation')} {withdrawal.calculation_version} · {t('withdrawal.lockedInputs')}</p><h2 id="calculation-title">{t('withdrawal.calculationPreview')}</h2></div>
              <Calculator size={18} />
            </header>
            <div className="calculation-table" role="table">
              {calculations.map((row, index) => (
                <div className={`calculation-row${row.emphasis ? ' calculation-row--emphasis' : ''}`} key={row.label} role="row">
                  <span className="calculation-row__step">{index + 1}</span>
                  <span role="cell">{row.label}</span>
                  <small role="cell"><bdi dir="ltr">{row.source}</bdi></small>
                  <FinancialValue value={row.value} tone={row.emphasis ? 'positive' : 'neutral'} size="sm" />
                </div>
              ))}
            </div>
            <button className="text-action" onClick={() => setBreakdownOpen((value) => !value)} aria-expanded={breakdownOpen}>
              {t('withdrawal.howCalculated')}<ArrowUpLeft className="directional-icon" size={15} />
            </button>
            {breakdownOpen && (
              <div className="formula-breakdown">
                <div><strong>{t('withdrawal.unitsRedeem')}</strong><code dir="ltr">{withdrawal.requested_amount} ÷ {navPerUnit} = {requestedUnits}</code></div>
                <div><strong>{t('withdrawal.netPayment')}</strong><code dir="ltr">{withdrawal.requested_amount} − {withdrawal.redemption_fee} − {withdrawal.performance_fee} = {withdrawal.net_amount}</code></div>
                <div><strong>{t('common.linkedEvidence')}</strong><span><StatusIndicator label={`${t('status.final')} NAV · ${t('common.feeRule')}`} tone="positive" compact /></span></div>
              </div>
            )}
          </section>

          <section className="funding-section" aria-labelledby="funding-title">
            <header className="section-header"><div><p className="section-header__eyeline">{t('common.settlementEstimate')} · {withdrawal.settlement_date ?? t('status.pending')}</p><h2 id="funding-title">{t('withdrawal.fundingPlan')}</h2></div><Banknote size={18} /></header>
            <div className="funding-summary">
              <div><span>{t('withdrawal.availablePortfolioCash')}</span><FinancialValue value={money(availableCash)} size="md" /></div>
              <div><span>{t('withdrawal.shortfall')}</span><FinancialValue value={money(withdrawal.liquidity_shortfall)} tone="warning" size="md" /></div>
              <div><span>{t('common.settlementEstimate')}</span><strong><bdi dir="ltr">{withdrawal.settlement_date ?? t('status.pending')}</bdi></strong></div>
            </div>
            <div className="funding-plan-table">
              {withdrawal.funding_plan.map((item) => <div key={`${item.symbol}-${item.notional}`}><span><bdi dir="ltr">{item.symbol}</bdi></span><span>{t('dashboard.sell')}</span><FinancialValue value={money(item.notional)} size="sm" /><bdi dir="ltr">—</bdi></div>)}
            </div>
            {Number(withdrawal.liquidity_shortfall) > 0 && <p className="inline-warning"><AlertTriangle size={16} />{t('withdrawal.fundingWarning')}</p>}
          </section>

          <section className="audit-section" aria-labelledby="activity-title">
            <header className="section-header"><h2 id="activity-title">{t('withdrawal.activity')}</h2><FileClock size={18} /></header>
            <ol className="audit-timeline">
              {withdrawal.audit.map((step) => (
                <li key={step.id}>
                  <span className="audit-timeline__dot" />
                  <time><bdi dir="ltr">{formatDateTime(step.occurred_at, locale)}</bdi></time>
                  <div><strong><bdi dir="ltr">{step.actor_name ?? step.source}</bdi></strong><p>{step.action}{step.reason ? ` · ${step.reason}` : ''}</p></div>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <aside className="approval-panel" aria-labelledby="approval-title">
          <header className="section-header"><h2 id="approval-title">{t('withdrawal.controls')}</h2><ShieldCheck size={18} /></header>
          <div className="approval-checks">
            <div><span>{t('withdrawal.kyc')}</span><StatusIndicator label={withdrawal.kyc_status} tone={withdrawal.kyc_status === 'verified' ? 'positive' : 'critical'} compact /></div>
            <div><span>{t('withdrawal.bank')}</span><StatusIndicator label={withdrawal.bank_verification_status ?? 'missing'} tone={withdrawal.bank_verification_status === 'verified' ? 'positive' : 'critical'} compact /></div>
            <div><span>{t('withdrawal.screening')}</span><StatusIndicator label={withdrawal.screening_status} tone={withdrawal.screening_status === 'clear' ? 'positive' : 'critical'} compact /></div>
            <div><span>{t('common.ownership')}</span><StatusIndicator label={withdrawal.account_status} tone={withdrawal.account_status === 'active' ? 'positive' : 'critical'} compact /></div>
          </div>
          <div className="approver-chain">
            <div><UserRound size={16} /><span>{t('common.maker')}<small>{currentApproval?.maker_name ?? '—'}</small></span></div>
            <div><Check size={16} /><span>{t('common.firstApprover')}<small>{firstApproval?.checker_name ?? '—'} · {firstApproval?.decided_at ? formatDateTime(firstApproval.decided_at, locale) : '—'}</small></span></div>
            <div className="is-current"><UserRound size={16} /><span>{t('common.secondApprover')}<small>{t('common.you')}</small></span></div>
          </div>
          <label className="decision-note">
            <span>{t('withdrawal.decisionNote')}</span>
            <textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder={t('withdrawal.notePlaceholder')} maxLength={500} disabled={Boolean(receipt) || submitting} />
            <small><bdi dir="ltr">{note.length} / 500</bdi></small>
          </label>
          <label className="acknowledgement">
            <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} disabled={Boolean(receipt) || submitting} />
            <span>{t('withdrawal.acknowledge')}</span>
          </label>
          <div className="approval-actions">
            <button className="button button--primary" disabled={!canDecide} onClick={() => void decide('approved')}>{submitting ? <LoaderCircle className="is-spinning" size={17} /> : <CheckCircle2 size={17} />}{t('withdrawal.approve')}</button>
            <button className="button button--secondary" disabled={!canDecide} onClick={() => void decide('returned')}><RotateCcw size={17} />{t('withdrawal.return')}</button>
            <button className="button button--danger" disabled={!canDecide} onClick={() => void decide('rejected')}><XCircle size={17} />{t('withdrawal.reject')}</button>
          </div>
          {!canDecide && !receipt && !submitting && <p className="approval-hint"><AlertTriangle size={14} />{t('withdrawal.decisionNote')} · {t('withdrawal.acknowledge')}</p>}
          <div className="audit-ids"><span>{t('common.auditId')}</span><code dir="ltr">{auditId}</code><span>{t('common.calculation')}</span><code dir="ltr">{withdrawal.calculation_version ?? '—'}</code></div>
        </aside>
      </div>
    </div>
  )
}
