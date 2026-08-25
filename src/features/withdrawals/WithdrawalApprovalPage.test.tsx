import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '../../i18n/I18nProvider'
import { WithdrawalApprovalPage } from './WithdrawalApprovalPage'

const withdrawal = {
  id: '11111111-1111-4111-8111-111111111111', reference: 'WD-2026-00841', state: 'pending_approval',
  requested_amount: '420000', gross_amount: '420000', net_amount: '403964.23', currency: 'USD',
  requested_at: '2026-08-25T10:24:00.000Z', effective_at: null, settlement_date: null,
  current_approval_stage: 2, applicable_nav_per_unit: '128.4471', redemption_fee: '3150',
  performance_fee: '12885.77', requested_units: '3269.82859091', units_redeemed: null,
  remaining_units: '11248.44860909', liquidity_shortfall: '101964.23', remaining_value: '1444830.60',
  available_cash: '302000', funding_plan: [{ symbol: 'AAPL', notional: '70000' }], calculation_version: 1,
  version: 3, investor_reference: 'INV-10458', investor_name: 'Nazanin Farhadi', series_code: 'Series B',
  portfolio_name: 'Orion Global Equity', current_nav: '38612340.21', current_units: '14518.2772',
  eligible_value: '1864830.60', kyc_status: 'verified', screening_status: 'clear', account_status: 'active',
  bank_label: 'Primary USD Account', bank_name: 'Development Bank', bank_verification_status: 'verified',
  approvals: [
    { id: 'a1', stage: 1, decision: 'approved', decision_note: 'Reviewed controls', decided_at: '2026-08-25T10:39:00.000Z', maker_name: 'Maker', checker_name: 'Checker' },
    { id: 'a2', stage: 2, decision: 'pending', decision_note: null, decided_at: null, maker_name: 'Checker', checker_name: null },
  ],
  audit: [{ id: 'e1', action: 'withdrawal.seeded', object_version: 3, reason: null, source: 'seed', correlation_id: 'AUD-ORIGINAL', occurred_at: '2026-08-25T09:00:00.000Z', actor_name: 'Maker' }],
}

function response(data: unknown): Response {
  return new Response(JSON.stringify({ data, meta: { requestId: 'test', timestamp: new Date().toISOString() } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('WithdrawalApprovalPage', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('records an approval only after the checker supplies evidence and acknowledgement', async () => {
    window.localStorage.setItem('madar.locale', 'en')
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST') return response({
        id: withdrawal.id, reference: withdrawal.reference, decision: 'approved', state: 'funding', version: 4,
        completedStage: 2, currentApprovalStage: 2, correlationId: 'AUD-7F3C9B2E', decidedAt: '2026-08-25T11:02:18.000Z',
      })
      if (url.includes('/api/v1/withdrawals?')) return response([{ id: withdrawal.id }])
      return response(withdrawal)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<I18nProvider><WithdrawalApprovalPage onBack={vi.fn()} /></I18nProvider>)

    const approve = await screen.findByRole('button', { name: 'Approve withdrawal' })
    expect(approve).toBeDisabled()

    fireEvent.change(screen.getByPlaceholderText('Record the basis for your decision…'), {
      target: { value: 'Reviewed against the locked NAV and liquidity evidence.' },
    })
    fireEvent.click(screen.getByRole('checkbox'))

    expect(approve).toBeEnabled()
    fireEvent.click(approve)
    expect(await screen.findByRole('status')).toHaveTextContent('The approval was recorded')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})
