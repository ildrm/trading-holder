# Madar API Guide

This guide describes the HTTP contract exposed by the Fastify application. It complements the generated OpenAPI document and the financial architecture; it is not a substitute for the schemas enforced in each route.

## 1. Base paths and availability

- Business API: `/api/v1`
- Liveness: `GET /health/live`
- Database readiness: `GET /health/ready`
- Prometheus metrics: `GET /metrics`
- OpenAPI UI: `/documentation` when `OPENAPI_ENABLED=true`

OpenAPI should be disabled or separately access-controlled on an internet-facing production service.

## 2. Response envelope

Successful business responses use:

```json
{
  "data": {},
  "meta": {
    "requestId": "36fdbfcc-06e1-4400-9e73-c24148ca6818",
    "timestamp": "2026-08-25T12:00:00.000Z"
  }
}
```

Errors use:

```json
{
  "error": {
    "code": "VERSION_CONFLICT",
    "message": "The record changed and must be reviewed again",
    "details": []
  },
  "meta": {
    "requestId": "36fdbfcc-06e1-4400-9e73-c24148ca6818",
    "timestamp": "2026-08-25T12:00:00.000Z"
  }
}
```

Clients should branch on `error.code`, not translated prose. Validation errors may include field-level details. Internal errors do not expose stack traces or SQL.

## 3. Authentication and request integrity

`POST /api/v1/auth/login` accepts an organization slug, email, password, and an MFA code when MFA is enabled. On success it sets an opaque session cookie and returns the current user, capabilities, portfolio scope, CSRF token, and expiry.

The cookie is `HttpOnly`, `SameSite=Strict`, and `Secure` in production. The raw session token is never stored in the database.

Every state-changing request must include:

```http
X-CSRF-Token: <token returned by login or password rotation>
```

Other authentication routes:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/auth/me` | Return the current session context |
| POST | `/api/v1/auth/logout` | Revoke the current session |
| POST | `/api/v1/auth/password` | Change password and rotate CSRF evidence |
| POST | `/api/v1/auth/mfa/setup` | Create an encrypted TOTP enrollment secret |
| POST | `/api/v1/auth/mfa/enable` | Verify a TOTP code and enable MFA |

Capabilities are evaluated server-side for every protected route. PostgreSQL RLS independently limits tenant and portfolio visibility.

## 4. Concurrency and idempotency

Financial commands use two complementary controls:

- `expectedVersion` provides optimistic concurrency. A stale request returns `409 VERSION_CONFLICT` and must be reviewed again.
- `Idempotency-Key` protects retryable commands from duplicate application. Reusing a key with a different request body is rejected. A replayed result includes `Idempotency-Replayed: true`.

Use a unique, high-entropy idempotency key per logical command. Keep it stable across network retries, and create a new key only for a new business intent.

## 5. Endpoint groups

### Administration

| Methods and paths | Scope |
|---|---|
| `GET/POST /api/v1/admin/users` | User register and creation |
| `PATCH /api/v1/admin/users/:id/status` | User lifecycle |
| `GET/POST /api/v1/admin/roles` | Roles and capability sets |
| `GET/POST /api/v1/admin/integrations` | Integration connection register |
| `POST /api/v1/admin/external-accounts` | Bank, broker, custody, exchange, or wallet account |
| `GET/POST /api/v1/admin/webhooks` | Signed webhook endpoints |

### Catalog and ownership

| Methods and paths | Scope |
|---|---|
| `GET/POST /api/v1/portfolios` | Pooled, segregated, and hybrid portfolios |
| `GET /api/v1/portfolios/:id` | Portfolio details and current operational state |
| `GET/POST /api/v1/investors` | Investor register |
| `GET /api/v1/investors/:id` | Investor accounts and controlled profile data |
| `POST /api/v1/investor-accounts` | Link an investor to a portfolio/accounting model |
| `POST /api/v1/investors/:id/bank-destinations` | Store encrypted bank destination data |
| `POST /api/v1/bank-destinations/:id/verify` | Independently verify a destination |
| `GET/POST /api/v1/instruments` | Extensible instrument master |
| `POST /api/v1/market-data/prices` | Create a price observation |
| `POST /api/v1/market-data/prices/:id/approve` | Approve a controlled price |

### Ledger and NAV

| Methods and paths | Scope |
|---|---|
| `GET/POST /api/v1/ledger/journals` | Journal list and posting |
| `GET /api/v1/ledger/journals/:id` | Journal with entries and audit identity |
| `POST /api/v1/ledger/journals/:id/reverse` | Post a compensating reversal |
| `GET /api/v1/nav-runs` | NAV run history |
| `POST /api/v1/nav-runs/calculate` | Calculate a versioned NAV snapshot |
| `POST /api/v1/nav-runs/:id/finalize` | Independently finalize an exception-free run |
| `GET /api/v1/performance/portfolios/:id` | TWR, MWR, P&L, volatility, and drawdown |

Journal amounts are decimal strings. Each posted journal must balance separately for every currency represented in its entries.

### Deposits and subscriptions

| Methods and paths | Scope |
|---|---|
| `GET/POST /api/v1/deposits` | Deposit queue and creation |
| `POST /api/v1/deposits/:id/receive` | Add an idempotent partial or full receipt |
| `POST /api/v1/deposits/:id/verify` | Verify source-of-funds evidence and request approval |
| `POST /api/v1/deposits/:id/decision` | Independent approve, return, or reject decision |
| `POST /api/v1/deposits/:id/apply` | Post the journal and issue units where applicable |
| `GET/POST /api/v1/subscriptions` | Subscription queue and creation |
| `POST /api/v1/subscriptions/:id/decision` | Independent subscription decision |
| `POST /api/v1/subscriptions/:id/settle` | Settle cash, post journal, and issue units |

A deposit can have multiple receipt records in metadata. The aggregate received amount cannot exceed the requested amount. Application requires the approved state and uses a transaction-level row lock.

### Withdrawals and redemptions

| Methods and paths | Scope |
|---|---|
| `GET/POST /api/v1/withdrawals` | Withdrawal queue and creation |
| `GET /api/v1/withdrawals/:id` | Calculation, control, approval, funding, and audit detail |
| `POST /api/v1/withdrawals/:id/submit` | Submit a draft request |
| `POST /api/v1/withdrawals/:id/calculate` | Lock NAV, units, fees, and liquidity evidence |
| `POST /api/v1/withdrawals/:id/decision` | Multi-stage maker-checker decision |
| `POST /api/v1/withdrawals/:id/settle` | Post settlement journal and consume unit lots |

The decision route requires an acknowledgment and a meaningful decision note. The maker cannot approve the same operation. Settlement is unavailable until required approvals are complete.

### Fees

| Methods and paths | Scope |
|---|---|
| `GET/POST /api/v1/fee-rules` | Versioned fee rules |
| `POST /api/v1/fee-rules/:id/approve` | Independent rule approval |
| `GET /api/v1/fee-accruals` | Accrual register |
| `POST /api/v1/fee-rules/:id/accrue` | Calculate a fee accrual |
| `POST /api/v1/fee-accruals/:id/post` | Post fee journal entries |

### Trading

| Methods and paths | Scope |
|---|---|
| `GET/POST /api/v1/orders` | Order register and draft creation |
| `POST /api/v1/orders/:id/submit` | Submit an order for execution |
| `POST /api/v1/orders/:id/executions` | Capture executions and fills |
| `POST /api/v1/fills/:id/allocate` | Allocate a fill to investor accounts |

### Reconciliation, risk, and compliance

| Methods and paths | Scope |
|---|---|
| `GET/POST /api/v1/reconciliations` | Reconciliation runs |
| `GET /api/v1/reconciliation-breaks` | Open and historical differences |
| `POST /api/v1/reconciliation-breaks/:id/resolve` | Evidence-based resolution |
| `GET/POST /api/v1/risk/limits` | Versioned limit definitions |
| `POST /api/v1/risk/limits/:id/approve` | Independent activation |
| `POST /api/v1/risk/evaluations` | Evaluate active limits |
| `GET /api/v1/risk/breaches` | Breach queue |
| `POST /api/v1/risk/breaches/:id/resolve` | Resolve with evidence |
| `GET/POST /api/v1/compliance/cases` | Compliance case register |

### Reports, notifications, audit, and dashboard

| Methods and paths | Scope |
|---|---|
| `GET /api/v1/dashboard` | Role-aware operational summary |
| `GET/POST /api/v1/statements` | Statement register and generation record |
| `POST /api/v1/statements/:id/publish` | Controlled publication |
| `GET /api/v1/statements/:id/download` | Authorized statement access |
| `GET /api/v1/notifications` | Current user's notifications and unread count |
| `POST /api/v1/notifications/:id/read` | Mark the current user's notification read |
| `GET /api/v1/audit-events` | Filtered append-only audit evidence |

### Investor portal

| Methods and paths | Scope |
|---|---|
| `GET /api/v1/investor-portal/summary` | Authorized investor accounts and currency totals |
| `GET /api/v1/investor-portal/activity` | Cash-movement history |
| `GET /api/v1/investor-portal/statements` | Published statements only |
| `POST /api/v1/investor-portal/deposits` | Controlled deposit request |
| `POST /api/v1/investor-portal/withdrawals` | Controlled withdrawal request |

Investor authorization uses an explicit `investor_user_access` mapping. A portal user cannot call operator catalog routes merely because the records belong to the same tenant.

## 6. Webhook contract

The outbox worker sends:

```http
Content-Type: application/json
User-Agent: Madar-Webhook/1.0
X-Madar-Event-Id: <outbox UUID>
X-Madar-Timestamp: <Unix seconds>
X-Madar-Signature: v1=<hex HMAC-SHA256>
```

The signature input is:

```text
<timestamp>.<exact request body bytes>
```

Consumers must reject stale timestamps, compare signatures in constant time, and deduplicate on `X-Madar-Event-Id`. A success is any 2xx response. Failures are persisted with bounded response content and retried with exponential backoff.

## 7. Client rules

- Treat decimal values as strings until rendering or decimal-safe calculation.
- Treat timestamps as UTC instants and localize only in the presentation layer.
- Never retry a non-idempotent command without an idempotency key.
- On `409 VERSION_CONFLICT`, fetch the latest record and require the user to review it.
- Display `requestId` in support/error details so operators can correlate logs and audit events.
- Do not infer authorization from hidden UI elements; the server remains authoritative.
