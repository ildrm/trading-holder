interface FinancialValueProps {
  value: string
  label?: string
  tone?: 'neutral' | 'positive' | 'negative' | 'warning'
  size?: 'sm' | 'md' | 'lg'
  className?: string
}

export function FinancialValue({ value, label, tone = 'neutral', size = 'md', className = '' }: FinancialValueProps) {
  return (
    <span className={`financial-value financial-value--${tone} financial-value--${size} ${className}`.trim()}>
      <bdi dir="ltr" title={value} aria-label={label ? `${label}: ${value}` : value}>
        {value}
      </bdi>
    </span>
  )
}
