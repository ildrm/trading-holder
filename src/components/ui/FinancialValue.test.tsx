import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { FinancialValue } from './FinancialValue'

describe('FinancialValue', () => {
  it('isolates exact financial values as LTR content', () => {
    render(<FinancialValue value="-$420,000.00" label="Net flow" tone="negative" />)
    const value = screen.getByLabelText('Net flow: -$420,000.00')
    expect(value).toHaveAttribute('dir', 'ltr')
    expect(value).toHaveTextContent('-$420,000.00')
  })
})
