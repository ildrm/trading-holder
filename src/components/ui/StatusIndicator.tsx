import { AlertTriangle, Check, Clock3, Minus, ShieldAlert } from 'lucide-react'
import type { StatusTone } from '../../domain/types'

interface StatusIndicatorProps {
  label: string
  tone?: StatusTone
  compact?: boolean
}

const icons = {
  neutral: Minus,
  positive: Check,
  warning: Clock3,
  critical: ShieldAlert,
  information: AlertTriangle,
}

export function StatusIndicator({ label, tone = 'neutral', compact = false }: StatusIndicatorProps) {
  const Icon = icons[tone]
  return (
    <span className={`status-indicator status-indicator--${tone}${compact ? ' status-indicator--compact' : ''}`}>
      <span className="status-indicator__icon" aria-hidden="true"><Icon size={compact ? 12 : 14} strokeWidth={2} /></span>
      <span>{label}</span>
    </span>
  )
}
