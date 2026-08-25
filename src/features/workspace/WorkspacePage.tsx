import { RefreshCw, Search, SlidersHorizontal } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiRequest } from '../../api/client'
import type { WorkspacePage as WorkspacePageId } from '../../domain/navigation'
import type { MessageKey } from '../../i18n/messages'
import { useI18n } from '../../i18n/I18nProvider'
import { StatusIndicator } from '../../components/ui/StatusIndicator'

type DataRow = Record<string, unknown>

type Column = {
  label: MessageKey
  keys: string[]
  kind?: 'status' | 'date' | 'number'
}

type Section = {
  title: MessageKey
  endpoint: string
  capability: string
  columns: Column[]
}

const identityColumns: Column[] = [
  { label: 'workspace.reference', keys: ['reference', 'code', 'action'] },
  { label: 'workspace.name', keys: ['displayName', 'name', 'portfolio_name', 'portfolioName', 'investor_name', 'investorName', 'objectType'] },
  { label: 'workspace.type', keys: ['investorType', 'strategy', 'movement_type', 'movementType', 'order_type', 'fee_type', 'category', 'source'] },
  { label: 'workspace.status', keys: ['status', 'state', 'kycStatus', 'severity', 'decision'], kind: 'status' },
]

const configs: Record<Exclude<WorkspacePageId, 'dashboard' | 'withdrawal' | 'notifications'>, { title: MessageKey; sections: Section[] }> = {
  investors: {
    title: 'nav.investors',
    sections: [{ title: 'module.investorDirectory', endpoint: '/api/v1/investors?limit=200', capability: 'investor.read', columns: identityColumns }],
  },
  portfolios: {
    title: 'nav.portfolios',
    sections: [{
      title: 'module.portfolioRegister', endpoint: '/api/v1/portfolios?limit=200', capability: 'portfolio.read', columns: [
        { label: 'workspace.reference', keys: ['code'] },
        { label: 'workspace.name', keys: ['name'] },
        { label: 'workspace.type', keys: ['strategy', 'accountingModel'] },
        { label: 'workspace.value', keys: ['nav'], kind: 'number' },
        { label: 'workspace.status', keys: ['status'], kind: 'status' },
      ],
    }],
  },
  trading: {
    title: 'nav.trading',
    sections: [{
      title: 'module.orders', endpoint: '/api/v1/orders?limit=200', capability: 'trading.read', columns: [
        { label: 'workspace.reference', keys: ['reference'] },
        { label: 'workspace.portfolio', keys: ['portfolio_name', 'portfolioName'] },
        { label: 'workspace.instrument', keys: ['symbol', 'instrument_name'] },
        { label: 'workspace.type', keys: ['side', 'order_type'] },
        { label: 'workspace.amount', keys: ['quantity', 'filled_quantity'], kind: 'number' },
        { label: 'workspace.status', keys: ['status'], kind: 'status' },
      ],
    }],
  },
  cash: {
    title: 'nav.cash',
    sections: [
      { title: 'module.deposits', endpoint: '/api/v1/deposits?limit=100', capability: 'deposit.read', columns: identityColumns },
      { title: 'module.subscriptions', endpoint: '/api/v1/subscriptions?limit=100', capability: 'subscription.read', columns: identityColumns },
      { title: 'module.withdrawals', endpoint: '/api/v1/withdrawals?limit=100', capability: 'withdrawal.read', columns: identityColumns },
    ],
  },
  accounting: {
    title: 'nav.accounting',
    sections: [
      { title: 'module.navRuns', endpoint: '/api/v1/nav-runs?limit=100', capability: 'nav.read', columns: identityColumns },
      { title: 'module.feeRules', endpoint: '/api/v1/fee-rules', capability: 'fee.read', columns: identityColumns },
      { title: 'module.journals', endpoint: '/api/v1/ledger/journals?limit=100', capability: 'ledger.read', columns: identityColumns },
    ],
  },
  controls: {
    title: 'nav.controls',
    sections: [
      { title: 'module.reconciliationBreaks', endpoint: '/api/v1/reconciliation-breaks', capability: 'reconciliation.read', columns: identityColumns },
      { title: 'module.riskBreaches', endpoint: '/api/v1/risk/breaches', capability: 'risk.read', columns: identityColumns },
      { title: 'module.complianceCases', endpoint: '/api/v1/compliance/cases', capability: 'compliance.read', columns: identityColumns },
    ],
  },
  reports: {
    title: 'nav.reports',
    sections: [{ title: 'module.statements', endpoint: '/api/v1/statements', capability: 'report.read', columns: identityColumns }],
  },
}

function firstValue(row: DataRow, keys: string[]): unknown {
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== null && row[key] !== '') return row[key]
  }
  return null
}

function statusTone(value: string): 'neutral' | 'positive' | 'warning' | 'critical' | 'information' {
  if (/critical|blocked|failed|rejected|break|breach/i.test(value)) return 'critical'
  if (/pending|review|stale|warning|draft|submitted/i.test(value)) return 'warning'
  if (/active|approved|completed|final|fresh|clear|verified|resolved|published/i.test(value)) return 'positive'
  return 'information'
}

export function WorkspacePage({ page, capabilities }: { page: Exclude<WorkspacePageId, 'dashboard' | 'withdrawal' | 'notifications'>; capabilities: Set<string> }) {
  const { locale, t } = useI18n()
  const config = configs[page]
  const sections = useMemo(() => config.sections.filter((section) => capabilities.has('*') || capabilities.has(section.capability)), [capabilities, config.sections])
  const [data, setData] = useState<Record<string, DataRow[]>>({})
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    const results = await Promise.allSettled(sections.map(async (section) => ({ endpoint: section.endpoint, rows: await apiRequest<DataRow[]>(section.endpoint) })))
    const next: Record<string, DataRow[]> = {}
    const failures: string[] = []
    for (const result of results) {
      if (result.status === 'fulfilled') next[result.value.endpoint] = result.value.rows
      else failures.push(result.reason instanceof Error ? result.reason.message : t('workspace.loadError'))
    }
    setData(next)
    setError(failures[0] ?? null)
    setLoading(false)
  }, [sections, t])

  useEffect(() => { void refresh() }, [refresh])

  const displayValue = (value: unknown, kind?: Column['kind']) => {
    if (value === null || value === undefined || value === '') return '—'
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
    if (kind === 'date' || /^\d{4}-\d{2}-\d{2}T/.test(text)) {
      const date = new Date(text)
      return Number.isNaN(date.valueOf()) ? text : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
    }
    if (kind === 'number' && /^-?\d+(?:\.\d+)?$/.test(text)) {
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 8 }).format(Number(text))
    }
    return text.replaceAll('_', ' ')
  }

  return (
    <div className="workspace-page">
      <header className="page-header workspace-header">
        <div>
          <h1>{t(config.title)}</h1>
          <p>{t('workspace.liveData')}</p>
        </div>
        <div className="page-header__actions">
          <label className="workspace-search">
            <Search size={15} />
            <span className="sr-only">{t('workspace.search')}</span>
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('workspace.search')} />
          </label>
          <button className="button button--secondary"><SlidersHorizontal size={15} />{t('app.filters')}</button>
          <button className="icon-button" onClick={() => void refresh()} aria-label={t('workspace.refresh')}><RefreshCw size={16} className={loading ? 'is-spinning' : ''} /></button>
        </div>
      </header>
      {error && <div className="inline-warning" role="alert">{error}</div>}
      {sections.map((section) => {
        const rows = (data[section.endpoint] ?? []).filter((row) => !query || JSON.stringify(row).toLocaleLowerCase().includes(query.toLocaleLowerCase()))
        return (
          <section className="workspace-section" key={section.endpoint} aria-busy={loading}>
            <header>
              <div><h2>{t(section.title)}</h2><small>{rows.length} {t('workspace.records')}</small></div>
              <span className="workspace-live"><span className="live-dot" />{t('workspace.live')}</span>
            </header>
            {loading && rows.length === 0 ? (
              <div className="workspace-empty"><RefreshCw className="is-spinning" size={18} />{t('workspace.loading')}</div>
            ) : rows.length === 0 ? (
              <div className="workspace-empty">{t('workspace.empty')}</div>
            ) : (
              <div className="workspace-table-scroll">
                <table className="workspace-table">
                  <thead><tr>{section.columns.map((column) => <th key={`${section.endpoint}-${column.label}`}>{t(column.label)}</th>)}</tr></thead>
                  <tbody>
                    {rows.map((row, index) => (
                      <tr key={String(row.id ?? `${section.endpoint}-${index}`)}>
                        {section.columns.map((column) => {
                          const raw = firstValue(row, column.keys)
                          const value = displayValue(raw, column.kind)
                          return <td key={`${String(row.id ?? index)}-${column.label}`}>{column.kind === 'status' && value !== '—' ? <StatusIndicator compact label={value} tone={statusTone(value)} /> : <bdi dir={column.kind === 'number' ? 'ltr' : undefined}>{value}</bdi>}</td>
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}
