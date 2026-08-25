import assert from 'node:assert/strict'

const baseUrl = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:4000'
const organizationSlug = process.env.BOOTSTRAP_ORGANIZATION_SLUG ?? 'madar-dev'
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD
if (!password) throw new Error('BOOTSTRAP_ADMIN_PASSWORD is required')
const smokeRunId = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`

async function request(path, options = {}) {
  const headers = new Headers(options.headers)
  headers.set('Accept', 'application/json')
  if (options.body) headers.set('Content-Type', 'application/json')
  if (options.cookie) headers.set('Cookie', options.cookie)
  if (options.csrf) headers.set('X-CSRF-Token', options.csrf)
  if (options.method && options.method !== 'GET') headers.set('Idempotency-Key', options.idempotencyKey ?? crypto.randomUUID())
  const response = await fetch(`${baseUrl}${path}`, { method: options.method ?? 'GET', headers, body: options.body ? JSON.stringify(options.body) : undefined })
  const payload = await response.json()
  if (!response.ok) throw new Error(`${options.method ?? 'GET'} ${path} failed: ${response.status} ${JSON.stringify(payload)}`)
  return { data: payload.data, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] }
}

async function responseStatus(path, options = {}) {
  const headers = new Headers({ Accept: 'application/json' })
  if (options.cookie) headers.set('Cookie', options.cookie)
  if (options.csrf) headers.set('X-CSRF-Token', options.csrf)
  return (await fetch(`${baseUrl}${path}`, { method: options.method ?? 'GET', headers })).status
}

async function login(email, loginPassword = password) {
  const result = await request('/api/v1/auth/login', { method: 'POST', body: { organizationSlug, email, password: loginPassword } })
  assert.ok(result.cookie, 'Login must issue a session cookie')
  assert.ok(result.data.csrfToken, 'Login must issue a CSRF token')
  return { cookie: result.cookie, csrf: result.data.csrfToken, data: result.data }
}

const ready = await request('/health/ready')
assert.equal(ready.data.status, 'ready')

const admin = await login(process.env.BOOTSTRAP_ADMIN_EMAIL ?? 'admin@example.test')
const portfolios = await request('/api/v1/portfolios', admin)
assert.ok(portfolios.data.length >= 1, 'Seed must expose at least one portfolio')
const roles = await request('/api/v1/admin/roles', admin)
const operatorRole = roles.data.find((role) => role.code === 'fund.operator')
assert.ok(operatorRole, 'Operator role must exist')

const scopedEmail = `scoped-${smokeRunId}@example.test`
const scopedPassword = process.env.SMOKE_SCOPED_PASSWORD ?? 'Scoped-Smoke-Password-32'
await request('/api/v1/admin/users', {
  ...admin,
  method: 'POST',
  body: {
    email: scopedEmail,
    displayName: 'Scoped Smoke User',
    initialPassword: scopedPassword,
    locale: 'en',
    timezone: 'UTC',
    roleIds: [operatorRole.id],
    portfolioScope: [portfolios.data[0].id],
  },
})
const scoped = await login(scopedEmail, scopedPassword)
const scopedPortfolios = await request('/api/v1/portfolios', scoped)
assert.equal(scopedPortfolios.data.length, 1, 'Portfolio-scope RLS must restrict the portfolio collection')
assert.equal(scopedPortfolios.data[0].id, portfolios.data[0].id)

const operator = await login('operator@example.test')
const performance = await request(`/api/v1/performance/portfolios/${portfolios.data[0].id}?limit=100`, operator)
assert.ok(performance.data.performance.points.length >= 30, 'Performance history must contain a meaningful time series')
assert.match(performance.data.performance.timeWeightedReturn, /^-?\d+\.\d+$/)

const investors = await request('/api/v1/investors?limit=1', operator)
const investorDetail = await request(`/api/v1/investors/${investors.data[0].id}`, operator)
const investorAccount = investorDetail.data.accounts[0]
assert.ok(investorAccount, 'Seed must include an investor account')
const depositKey = crypto.randomUUID()
const depositBody = {
  investorAccountId: investorAccount.id,
  reference: `DEP-SMOKE-${smokeRunId}`,
  requestedAmount: '1000.00',
  currency: 'USD',
}
const createdDeposit = await request('/api/v1/deposits', { ...operator, method: 'POST', idempotencyKey: depositKey, body: depositBody })
const replayedDeposit = await request('/api/v1/deposits', { ...operator, method: 'POST', idempotencyKey: depositKey, body: depositBody })
assert.equal(replayedDeposit.data.id, createdDeposit.data.id, 'Deposit creation must be idempotent')
const partialReceipt = await request(`/api/v1/deposits/${createdDeposit.data.id}/receive`, {
  ...operator,
  method: 'POST',
  body: { expectedVersion: createdDeposit.data.version, receivedAmount: '400.00', bankReference: `BANK-SMOKE-${smokeRunId}-1`, receivedAt: new Date().toISOString() },
})
assert.equal(partialReceipt.data.state, 'partially_processed')
const fullReceipt = await request(`/api/v1/deposits/${createdDeposit.data.id}/receive`, {
  ...operator,
  method: 'POST',
  body: { expectedVersion: partialReceipt.data.version, receivedAmount: '600.00', bankReference: `BANK-SMOKE-${smokeRunId}-2`, receivedAt: new Date().toISOString() },
})
assert.equal(fullReceipt.data.state, 'received')
const verifiedDeposit = await request(`/api/v1/deposits/${createdDeposit.data.id}/verify`, {
  ...operator,
  method: 'POST',
  body: { expectedVersion: fullReceipt.data.version, verificationReference: `VERIFY-SMOKE-${smokeRunId}`, sourceOfFundsStatus: 'clear', verificationNote: 'Automated smoke verification completed successfully.' },
})
assert.equal(verifiedDeposit.data.state, 'verified')

const checker = await login('checker@example.test')
const approvedDeposit = await request(`/api/v1/deposits/${createdDeposit.data.id}/decision`, {
  ...checker,
  method: 'POST',
  body: { expectedVersion: verifiedDeposit.data.version, decision: 'approved', decisionNote: 'Independent smoke reviewer approved the verified receipt.', acknowledged: true },
})
assert.equal(approvedDeposit.data.state, 'approved')
const appliedDeposit = await request(`/api/v1/deposits/${createdDeposit.data.id}/apply`, {
  ...checker,
  method: 'POST',
  body: { expectedVersion: approvedDeposit.data.version, effectiveAt: new Date().toISOString() },
})
assert.equal(appliedDeposit.data.state, 'completed')
assert.ok(appliedDeposit.data.journalId, 'An effective deposit must post an immutable journal')
assert.ok(appliedDeposit.data.unitLotId, 'A pooled deposit must issue a unit lot')

const reviewer = await login('reviewer@example.test')
const dashboard = await request('/api/v1/dashboard', reviewer)
assert.ok(Array.isArray(dashboard.data.portfolios))
const withdrawals = await request('/api/v1/withdrawals?state=pending_approval&limit=1', reviewer)
assert.ok(withdrawals.data[0], 'Seed must include a pending withdrawal')
const withdrawal = await request(`/api/v1/withdrawals/${withdrawals.data[0].id}`, reviewer)
assert.equal(withdrawal.data.state, 'pending_approval')
const decision = await request(`/api/v1/withdrawals/${withdrawal.data.id}/decision`, {
  ...reviewer,
  method: 'POST',
  body: {
    expectedVersion: withdrawal.data.version,
    decision: 'approved',
    reasonCode: 'smoke_verified',
    decisionNote: 'Automated smoke test verified the locked evidence.',
    acknowledged: true,
  },
})
assert.equal(decision.data.decision, 'approved')
assert.ok(decision.data.correlationId)

const notifications = await request('/api/v1/notifications?unread=true&limit=20', reviewer)
assert.ok(notifications.data.unreadCount >= 1, 'Reviewer must receive an operational notification')

const investor = await login('investor@example.test')
const portal = await request('/api/v1/investor-portal/summary', investor)
assert.equal(portal.data.investor.reference, 'INV-10458')
assert.ok(portal.data.accounts.length >= 1)
assert.ok(portal.data.totalsByCurrency.length >= 1)
assert.equal(await responseStatus('/api/v1/portfolios', investor), 403, 'Investor portal users must not access operator portfolio APIs')

process.stdout.write('API smoke test passed\n')
