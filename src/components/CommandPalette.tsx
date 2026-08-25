import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeftRight, Building2, Calculator, Search, UserRoundPlus, WalletCards, X } from 'lucide-react'
import { useI18n } from '../i18n/I18nProvider'
import type { WorkspacePage } from '../domain/navigation'

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  onNavigate: (page: WorkspacePage) => void
}

export function CommandPalette({ open, onClose, onNavigate }: CommandPaletteProps) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const commands = useMemo(
    () => [
      { label: t('app.operationCenter'), meta: 'G O', icon: Building2, page: 'dashboard' as const },
      { label: t('dashboard.withdrawalsFunding'), meta: 'G W', icon: WalletCards, page: 'withdrawal' as const },
      { label: t('nav.trading'), meta: 'N O', icon: ArrowLeftRight, page: 'trading' as const },
      { label: t('nav.investors'), meta: 'N I', icon: UserRoundPlus, page: 'investors' as const },
      { label: t('withdrawal.calculationPreview'), meta: 'G C', icon: Calculator, page: 'withdrawal' as const },
    ],
    [t],
  )

  const filtered = commands.filter((command) => command.label.toLocaleLowerCase().includes(query.toLocaleLowerCase()))

  useEffect(() => {
    if (!open) return
    setQuery('')
    window.setTimeout(() => inputRef.current?.focus(), 0)
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [onClose, open])

  if (!open) return null

  return (
    <div className="command-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="command-palette" role="dialog" aria-modal="true" aria-label={t('app.commandPalette')} onMouseDown={(event) => event.stopPropagation()}>
        <div className="command-palette__search">
          <Search size={18} aria-hidden="true" />
          <input ref={inputRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('app.search')} aria-label={t('app.search')} />
          <button className="icon-button" onClick={onClose} aria-label={t('app.close')}><X size={17} /></button>
        </div>
        <div className="command-palette__results" role="listbox">
          {filtered.map((command) => {
            const Icon = command.icon
            return (
              <button key={`${command.label}-${command.meta}`} role="option" className="command-item" onClick={() => { onNavigate(command.page); onClose() }}>
                <span className="command-item__icon"><Icon size={18} /></span>
                <span>{command.label}</span>
                <kbd dir="ltr">{command.meta}</kbd>
              </button>
            )
          })}
          {filtered.length === 0 && <p className="command-palette__empty">{t('app.noResults')}</p>}
        </div>
      </section>
    </div>
  )
}
