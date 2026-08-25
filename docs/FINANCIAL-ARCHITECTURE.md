# Madar Financial and Technical Architecture

**Status:** Baseline v0.2  
**Audience:** Product, engineering, finance operations, security, compliance, and audit  
**Purpose:** Define the accounting invariants, domain boundaries, persistence rules, financial calculations, workflows, APIs, events, and quality controls for Madar

This document is a target architecture. The current repository implements the frontend foundation and the first withdrawal-approval workflow; it does not yet contain the production ledger, database, or integration services described here.

## 1. Financial invariants

The following rules are non-negotiable system invariants:

1. Every posted journal balances within its accounting basis: total debits equal total credits.
2. Posted journals and ledger entries are immutable. Corrections use linked reversals or adjustment journals.
3. Investor unit lots reconcile to the applicable `units_outstanding` snapshot for each portfolio series.
4. NAV follows the controlled equation: cash plus assets plus receivables, less liabilities, accrued expenses, and accrued fees.
5. A finalized NAV is never updated in place. A historical recalculation creates a new version and an impact-review workflow.
6. A scoped external transaction identifier or idempotency key cannot be posted twice.
7. A market or FX value is invalid without a source, observation time, effective time, price type, and freshness policy.
8. The actor who creates a protected event cannot approve that same event.
9. Every read model can be rebuilt from durable financial records and events. A mutable balance is not the source of truth.
10. Money is represented by value, currency, and scale; quantity is validated against instrument precision.
11. Financial date, event time, trade date, settlement date, and effective date remain distinct concepts.
12. A finalized or settled boundary can be crossed only through an explicit, authorized state transition.

## 2. Ownership and accounting models

### 2.1 Pooled / unitized

Investors hold units in a shared portfolio rather than owning individually allocated positions.

- Subscription cash is first recorded as pending or received cash.
- At the applicable cutoff and NAV, `issued_units = net_subscription / nav_per_unit`.
- Ownership is represented by versioned unit lots and, where applicable, portfolio series.
- Investor value is derived from units multiplied by the applicable NAV per unit.
- A redemption reserves or locks units before payment.
- Redemption fees and performance fees are calculated before approval and settlement.
- Units are cancelled only at the configured accounting event, normally approval, crystallization, or settlement according to policy.
- High-water marks are maintained at the correct investor, lot, or series boundary.
- Mid-period subscriptions cannot be simplified when equalization or series accounting is required.

### 2.2 Segregated

Each investor account has economically separate cash, positions, tax lots, cost basis, realized P&L, unrealized P&L, and fees.

- A master order produces executions and fills.
- Fills are allocated to investor accounts using an explicit, reproducible allocation method.
- Positions derive from posted allocations, corporate actions, and settlements.
- Rounding residuals post to a visible suspense or rounding account rather than disappearing into allocations.
- Reallocation after finalization requires a correction workflow and complete audit lineage.

### 2.3 Hybrid

- `Portfolio.accounting_model` and `InvestorAccount.accounting_model` explicitly determine the valid ownership path.
- Trading or strategy adapters do not infer the model from instrument or account naming.
- Reporting projects both models into shared exposure and performance views.
- Financial write paths remain specific to the selected accounting model.

## 3. Data classification

| Classification | Examples | Required behavior |
|---|---|---|
| Immutable financial | Posted journal, ledger entry, fill, settled cash movement, finalized NAV | Append-only; corrected with linked financial events |
| Mutable operational | Order draft, withdrawal review, approval task, reconciliation case | State machine, optimistic concurrency, audit diff |
| Versioned snapshot | NAV snapshot, HWM snapshot, cash or position close | Source-linked, reproducible, and finalizable |
| Derived read model | Dashboard metric, investor value, exposure, search index | Rebuildable and labeled with calculation time and freshness |
| External evidence | Broker statement, bank file, price tick, uploaded document | Immutable payload hash and source metadata |
| Sensitive identity | PII, KYC documents, tax data, bank destination | Encrypted, access-scoped, retained, and audited by policy |

## 4. Domain boundaries

| Module | Owns | Does not own |
|---|---|---|
| Identity and Tenant | Organization, user, membership, role, capability, session | Financial balances |
| Investor Management | Investor identity, account relationship, KYC references | Ledger postings or portfolio valuation |
| Portfolio and Ownership | Portfolio, strategy, unit lot, ownership policy | Broker execution evidence |
| Trading and Allocation | Order, execution, fill, allocation intent | Canonical cash or position balance |
| Cash Operations | Deposit, subscription, withdrawal, redemption workflow | Direct balance mutation |
| Accounting Ledger | Chart of accounts, journals, entries, posting rules | UI workflow state |
| Valuation and NAV | Valuation runs, snapshots, components, price selection | Ownership mutation |
| Fees and Performance | Rule versions, accruals, crystallization, return calculations | Market-data ingestion |
| Reconciliation | Imports, matching, breaks, and resolutions | Silent ledger adjustment |
| Compliance and Approval | Policies, checks, approvals, decision evidence | Domain calculation implementation |
| Reporting | Reproducible report and statement snapshots | Source-of-truth balances |
| Market Data | Price and FX observations, quality, selection policy | NAV finalization |
| Integrations | Provider adapters, cursors, raw evidence, delivery status | Provider-specific fields in core domain models |

Modules exchange commands, immutable identifiers, domain events, and read projections. Direct cross-module table mutation is prohibited.

## 5. Domain relationship model

```mermaid
erDiagram
  ORGANIZATION ||--o{ MEMBERSHIP : has
  USER ||--o{ MEMBERSHIP : joins
  ROLE ||--o{ MEMBERSHIP : grants
  ORGANIZATION ||--o{ PORTFOLIO : owns
  ORGANIZATION ||--o{ INVESTOR : serves
  INVESTOR ||--o{ INVESTOR_ACCOUNT : owns
  PORTFOLIO ||--o{ INVESTOR_ACCOUNT : includes
  PORTFOLIO ||--o{ ORDER : places
  ORDER ||--o{ EXECUTION : produces
  EXECUTION ||--o{ FILL : contains
  FILL ||--o{ ALLOCATION : allocates
  INVESTOR_ACCOUNT ||--o{ ALLOCATION : receives
  INSTRUMENT ||--o{ FILL : traded
  INVESTOR_ACCOUNT ||--o{ POSITION : derives
  POSITION ||--o{ TAX_LOT : comprises
  ORGANIZATION ||--o{ JOURNAL : posts
  JOURNAL ||--|{ LEDGER_ENTRY : contains
  PORTFOLIO ||--o{ NAV_SNAPSHOT : values
  NAV_SNAPSHOT ||--o{ VALUATION_COMPONENT : explains
  PRICE ||--o{ VALUATION_COMPONENT : supports
  FX_RATE ||--o{ VALUATION_COMPONENT : converts
  INVESTOR_ACCOUNT ||--o{ CASH_MOVEMENT : requests
  CASH_MOVEMENT ||--o{ APPROVAL : requires
  FEE_RULE ||--o{ FEE_ACCRUAL : calculates
  FEE_ACCRUAL ||--o{ FEE_CHARGE : crystallizes
  CUSTODY_ACCOUNT ||--o{ RECONCILIATION : compares
  RECONCILIATION ||--o{ RECONCILIATION_BREAK : finds
  ORGANIZATION ||--o{ AUDIT_EVENT : records
```

## 6. Core entities

### Identity and tenancy

- `Organization`: tenant boundary, base currency, time zone, cutoff policies, retention policy.
- `User`: human or service identity.
- `Membership`: user-to-organization relationship and status.
- `Role`, `Capability`, `RoleVersion`: versioned authorization model.
- `Session`, `MfaChallenge`, `ApiClient`: authenticated access and machine identity.

### Investors and ownership

- `Investor`: legal or natural party and controlled identity metadata.
- `InvestorAccount`: relationship between investor, portfolio, and accounting model.
- `BeneficialOwner`: KYC/AML ownership evidence.
- `UnitSeries`, `InvestorUnitLot`, `UnitMovement`: pooled ownership history.
- `BankDestination`: verified withdrawal destination with version and approval state.

### Portfolio and trading

- `Portfolio`, `Strategy`, `Instrument`, `Currency`.
- `Order`, `Execution`, `Fill`, `Allocation`.
- `Position`, `TaxLot`, `CorporateAction`.
- `BrokerAccount`, `CustodyAccount`, `BankAccount`, `Wallet`, `CashAccount`.

### Accounting and valuation

- `LedgerAccount`, `Journal`, `LedgerEntry`, `PostingRule`.
- `NAVRun`, `NAVSnapshot`, `ValuationComponent`.
- `PriceObservation`, `FXObservation`, `PriceSelection`.
- `FeeRule`, `FeeAccrual`, `FeeCharge`, `HighWaterMark`.

### Operations and evidence

- `CashMovement`, `Deposit`, `Subscription`, `Withdrawal`, `Redemption`.
- `Approval`, `PolicyCheck`, `Reconciliation`, `ReconciliationBreak`.
- `AuditEvent`, `Document`, `Statement`, `IntegrationRun`, `Notification`.

## 7. Persistence and schema rules

- Use UUIDv7 or ULID identifiers to improve locality without exposing business sequence.
- Every tenant-scoped row contains `organization_id`; row-level security or an equivalent enforced policy protects tenant boundaries.
- Mutable aggregates contain a monotonic `version` for optimistic concurrency.
- A broad storage type such as `numeric(38,18)` is acceptable, but application validation enforces currency and instrument precision.
- Store monetary values and quantities as decimals, never IEEE-754 floating point.
- Store `occurred_at`, `effective_at`, `trade_date`, `settlement_date`, `created_at`, `approved_at`, and `reconciled_at` separately when they carry different meaning.
- Use scoped uniqueness, for example `(organization_id, integration_id, external_transaction_id)`, `(portfolio_id, nav_date, version)`, and `(journal_id, line_no)`.
- Retain a content hash for each imported file and external evidence payload.
- Require an idempotency key for mutation commands that may be retried.
- Use database constraints for balance-critical properties in addition to application validation.
- Soft deletion is not a substitute for immutable financial history. Referential records become inactive or superseded; financial records remain durable.

## 8. Ledger model

### 8.1 Journal lifecycle

```text
draft → validated → pending_approval → posted
                      └──────────────→ rejected
posted → reversed_by(new journal)
```

A posted journal contains:

- organization and accounting book;
- journal type and source module;
- event, effective, and posting times;
- base and transaction-currency context;
- idempotency key and external references;
- calculation or policy version references;
- actor, approver, and correlation identifiers;
- at least two balanced entries.

### 8.2 Entry rules

Each `LedgerEntry` contains the ledger account, debit or credit side, decimal amount, currency, optional base-currency amount, FX reference, portfolio scope, investor-account scope where applicable, and reconciliation metadata.

Balance checks happen before posting and inside the database transaction. No partial journal can become visible.

### 8.3 Example: pooled subscription

For a cleared subscription of USD 100,000 before unit issuance:

| Account | Debit | Credit |
|---|---:|---:|
| Custody cash | 100,000.00 | — |
| Pending subscriptions | — | 100,000.00 |

After approval and unit issuance, the liability moves to investor capital or the selected equity classification:

| Account | Debit | Credit |
|---|---:|---:|
| Pending subscriptions | 100,000.00 | — |
| Investor capital | — | 100,000.00 |

The unit movement and journal share a correlation identifier. The exact account classification is configurable by accounting policy, but the posting remains balanced and traceable.

### 8.4 Corrections

- A reversal recreates the original economic effect with opposite debit and credit directions.
- An adjustment records the intended delta with a structured reason.
- The original, reversal, replacement, policy version, actors, and approval receipts remain linked.
- Backdated corrections identify all affected NAV, fee, statement, and investor-value snapshots and create impact tasks.

## 9. Market data and valuation

### 9.1 Price observations

Every price or FX observation includes:

- instrument or pair;
- value and decimal precision;
- source and provider record identifier;
- `observed_at` and business `as_of` time;
- price type such as close, last, bid, ask, mid, mark, or manual;
- market or venue where relevant;
- quality flags and freshness classification;
- immutable raw evidence reference.

### 9.2 Selection policy

A versioned policy selects the valid observation according to instrument class, source priority, market schedule, valuation time, fallback rules, maximum age, and allowed override behavior.

A manual override requires:

- explicit value, source, reason, and expiry;
- comparison with provider history;
- impact preview across affected NAVs, investors, and fees;
- independent approval;
- a new version rather than mutation of the original observation.

### 9.3 Valuation component

A component preserves:

```text
quantity
× selected price
× contract multiplier
= local market value
× selected FX rate
= base-currency value
```

It also links to source observations, price-selection policy, precision and rounding rules, calculation version, and warning flags.

## 10. NAV

### 10.1 Core equations

```text
Gross Asset Value = Cash + Market Value of Assets + Receivables

NAV = Gross Asset Value
    - Liabilities
    - Accrued Expenses
    - Accrued Fees

NAV per Unit = NAV / Units Outstanding
```

### 10.2 NAV run

A NAV run freezes a reproducible input set for a portfolio and valuation time:

1. Snapshot positions, units, and cash.
2. Select price and FX observations under a versioned policy.
3. Calculate assets, receivables, liabilities, expenses, and fee accruals.
4. Record every valuation component and rounding decision.
5. Classify missing, stale, overridden, and disputed inputs.
6. Compare against prior NAV and materiality thresholds.
7. Complete maker review and reconciliation gates.
8. Finalize through an independent checker.
9. Publish a durable snapshot and transactional outbox events.

### 10.3 Finalization

- Critical missing prices, unbalanced ledger conditions, or unresolved material reconciliation breaks block finalization.
- Noncritical exceptions require explicit acknowledgement according to policy.
- Finalization locks the input set and calculation version.
- Recalculation never overwrites a finalized snapshot.
- A historical replacement identifies affected subscriptions, redemptions, fees, statements, and reports.

## 11. Cash movements

### 11.1 Deposit and subscription

```text
initiated → evidence_received → matched → verified → approved
          → posted → units_issued → completed
```

- Bank or custody evidence is matched idempotently.
- Received date, effective date, cutoff, and applicable NAV remain explicit.
- Fee, units, and rounding are previewed before posting.
- Late or backdated flows require impact analysis.

### 11.2 Withdrawal and redemption

```text
draft → submitted → under_review → calculated → pending_approval
      → approved → funding → payment_pending → settled → completed
                         ├── returned
                         ├── rejected
                         └── cancelled
```

The workflow records eligibility, reserved units or cash, applicable NAV, fee versions, net payment, remaining value, verified destination, liquidity plan, approvals, payment evidence, settlement, journals, and any reversal.

Approval does not imply that cash has settled. Funding, payment initiation, and settlement are separate states.

## 12. Trading, fills, and allocation

- Imported orders and fills use provider-scoped identifiers and idempotency keys.
- Partial fills remain independent economic records.
- Fees paid in a third asset are recorded as separate effects with their own valuation.
- Allocation methods are explicit and versioned, for example pro rata, target weight, account order, or operator-entered allocation.
- The allocation preview exposes cash, quantity, limits, minimum lots, rounding, and residuals.
- Final allocation posts the applicable cash and position journals.
- Broker-reported positions are reconciliation evidence, not the canonical position balance.
- Settlement failures remain visible and do not silently roll into a completed state.

## 13. Fee engine

### 13.1 Supported rule dimensions

- Management, performance, subscription, redemption, custody, administration, fixed, minimum, maximum, and tiered fees.
- Portfolio, series, investor account, or investor-lot scope.
- Effective start and end dates.
- Daily or periodic accrual.
- Calendar or business-day basis and explicit day-count convention.
- Gross or net basis.
- High-water mark and hurdle rate.
- Crystallization schedule.
- Exemption, negotiated rate, override, and approval policy.

### 13.2 Calculation requirements

Every fee result retains:

- effective rule version;
- input values and source snapshots;
- calculation period;
- ordered formula steps;
- precision and rounding;
- accrued, due, charged, waived, and reversed amounts;
- HWM before and after crystallization;
- override and approval evidence;
- linked journal entries.

### 13.3 Performance-fee outline

```text
Eligible Gain = max(0, Value After Flows - Applicable HWM - Hurdle Amount)

Performance Fee = Eligible Gain × Effective Fee Rate
```

Actual implementation must account for the selected ownership model, cash-flow timing, series/equalization policy, loss carryforward, crystallization frequency, and fee-on-fee policy. These choices cannot be inferred at runtime.

## 14. Performance measurement

The system distinguishes portfolio performance from investor cash flows.

- **Realized P&L:** Result from closed or disposed positions under the configured cost-basis policy.
- **Unrealized P&L:** Current valuation less the applicable cost basis.
- **Gross return:** Performance before selected fees and expenses.
- **Net return:** Performance after the defined fee and expense set.
- **TWR:** Chain-linked return designed to neutralize external cash-flow timing.
- **MWR / IRR:** Investor-specific return sensitive to cash-flow amount and timing.
- **Drawdown:** Decline from a prior value peak.
- **Attribution:** Contribution by instrument, sector, strategy, currency, or configured dimension.

Every published metric identifies period, base currency, flow treatment, fee treatment, benchmark, valuation source, and calculation version.

## 15. Reconciliation

Reconciliation compares canonical book state with immutable external evidence.

```text
imported → normalized → auto_matched
                     └── break_open → investigated → resolution_proposed
                                                   → approved → rerun → resolved
```

A break records expected value, external value, difference, tolerance, category, severity, age, owner, evidence, candidate cause, and resolution.

Allowed resolutions include mapping correction, delayed-settlement recognition, duplicate suppression, provider correction, reversal, or approved ledger adjustment. Marking a break “resolved” without a specific resolution and rerun is prohibited.

## 16. Approval model

An approval policy can depend on command type, amount, portfolio, investor risk, override type, data sensitivity, and actor scope.

Each decision records:

- object and exact version reviewed;
- maker and checker identities;
- policy and checklist version;
- evidence available at decision time;
- decision, structured reason, and note;
- time, device/session context, and correlation identifier;
- next state and created task identifiers.

If the protected object changes, an old decision cannot be submitted. The reviewer must compare the new version and decide again.

## 17. API design

### 17.1 Command pattern

Use explicit domain commands rather than generic object updates:

```http
POST /v1/withdrawals/{withdrawalId}/submit
POST /v1/withdrawals/{withdrawalId}/calculate
POST /v1/withdrawals/{withdrawalId}/approve
POST /v1/withdrawals/{withdrawalId}/return
POST /v1/nav-runs/{navRunId}/finalize
POST /v1/journals/{journalId}/reverse
```

Mutation requests include:

- `Idempotency-Key`;
- expected aggregate version;
- structured command payload;
- decision reason where applicable.

The response includes the new version, state, receipt, warnings, correlation identifier, and links to created resources.

### 17.2 Query pattern

- Cursor pagination for high-volume chronological datasets.
- Stable filters, sort keys, and server-authorized saved views.
- Exact decimal values serialized as strings with currency and scale metadata.
- `calculated_at`, `as_of`, and freshness fields on derived values.
- Field masking and omission according to capability and sensitivity.
- Export jobs for large or sensitive datasets rather than unbounded synchronous responses.

### 17.3 Errors

Errors use stable machine codes and human-readable localized messages. A conflict response explains current version, submitted version, and the fields that changed. Financial validation errors identify the violated invariant and whether the action is blocked or requires approval.

## 18. Events and asynchronous processing

The transaction that changes durable state also writes an outbox record. A worker publishes the event and records delivery status.

Example events:

- `withdrawal.submitted.v1`
- `withdrawal.approved.v1`
- `cash_movement.settled.v1`
- `journal.posted.v1`
- `nav.finalized.v1`
- `price.overridden.v1`
- `reconciliation.break_opened.v1`
- `statement.published.v1`

Event requirements:

- globally unique event identifier;
- organization and aggregate identifiers;
- aggregate version;
- occurred and effective times;
- actor and correlation context;
- schema version;
- no secret or unnecessary PII payloads.

Consumers are idempotent. Events notify or build projections; they do not weaken the atomicity of core financial postings.

## 19. Edge-case policy matrix

| Condition | Required behavior |
|---|---|
| Duplicate import | Reject or return the previously created result using scoped idempotency |
| Partial fill | Preserve each fill and allocate only the executed quantity |
| Third-asset fee | Record fee quantity, value, source price, and accounting effect separately |
| Stale price | Warn or block according to instrument policy and materiality |
| Missing FX | Block affected canonical valuation unless an approved fallback exists |
| Manual price override | Require expiry, reason, impact preview, and independent approval |
| Backdated cash flow | Recalculate impact on NAV, units, fees, statements, and approvals |
| Negative cash | Display explicitly; block or escalate according to account policy |
| Insufficient liquidity | Keep approval, funding, payment, and settlement states separate |
| Redemption exceeds eligibility | Block submission and explain reserved and available amounts |
| Rounding residual | Post to a defined rounding or suspense account |
| Concurrent reviewer update | Reject stale decision and require a new review |
| Provider correction | Preserve both payloads and link the superseding evidence |
| Historical NAV correction | Create a new version and downstream impact tasks |
| Failed event delivery | Retry idempotently without repeating the financial command |
| Organization time-zone change | Apply prospectively unless an approved migration defines historical behavior |

## 20. Security and multi-tenancy

- Enforce tenant scope at API, service, query, database, cache-key, object-storage, job, and export boundaries.
- Apply least privilege and capability-based authorization on the server.
- Require MFA and step-up authentication for sensitive operations.
- Store secrets in a managed secret store; never return provider credentials to frontend code.
- Encrypt sensitive data in transit and at rest, with field-level protection where required.
- Hash imported evidence and published statement artifacts.
- Use short-lived sessions, rotation, revocation, and anti-replay protections.
- Rate-limit authentication, exports, and externally triggered mutations.
- Audit successful and denied sensitive actions without recording secrets.
- Separate support access from tenant membership and use an expiring break-glass process.
- Test object-level authorization and cross-tenant isolation continuously.

## 21. Auditability and observability

### Audit

Audit events capture actor, action, target, before/after operational diff, source, reason, policy, time, organization, session, and correlation identifier. Financial records rely on immutable linked events rather than a mutable before/after diff.

### Operational telemetry

Monitor:

- posting, NAV, fee, reconciliation, and integration success rates;
- unresolved exception count and age;
- stale-price and missing-FX exposure;
- outbox age and consumer lag;
- idempotency conflicts and reversal rates;
- approval queue age and self-approval denials;
- read-model freshness;
- cross-tenant authorization denials;
- statement generation and delivery failures.

Logs and traces use correlation identifiers and exclude secrets and unnecessary PII.

## 22. Testing strategy

### Unit and property tests

- Decimal arithmetic and rounding boundaries.
- Balanced journal generation.
- Fee, HWM, hurdle, NAV, unit, TWR, and IRR calculations.
- Allocation conservation and residual handling.
- State-transition guards.
- Localization-independent canonical parsing.
- Property tests such as total allocated quantity never exceeding fill quantity.

### Integration tests

- Database transaction atomicity and constraints.
- Tenant isolation and object authorization.
- Idempotency under retry and concurrent requests.
- Outbox publication and consumer deduplication.
- Import normalization and reconciliation matching.
- Reversal and historical-impact propagation.

### End-to-end tests

- Investor onboarding.
- Deposit through unit issuance.
- Trade import through allocation and settlement.
- NAV calculation and finalization.
- Fee accrual and crystallization.
- Withdrawal through approval, funding, settlement, and receipt.
- Reconciliation break through approved resolution.
- Manual price override and affected recalculation.
- Statement generation and controlled delivery.

### Non-functional tests

- Multi-million-line ledger query and projection performance.
- Concurrency around approval, allocation, and finalization.
- Backup restoration and read-model rebuild.
- Accessibility, responsive layouts, RTL/LTR, and text expansion.
- Penetration testing and cross-tenant data isolation.

## 23. Architecture decisions

| Decision | Why | Tradeoff |
|---|---|---|
| Modular monolith | Strong transactions and faster initial development | Less independent deployment at first |
| Append-only ledger | Auditable, valid correction history | Requires projections and snapshots for fast reads |
| Explicit hybrid ownership | Correct pooled and segregated behavior | More domain complexity |
| Versioned NAV finalization | Reproducibility and impact tracking | More storage and workflow states |
| PostgreSQL plus transactional outbox | Durable consistency between state and events | Idempotent worker infrastructure is required |
| Decimal values serialized as strings | Preserve exact financial precision | Client components need typed formatting helpers |
| Adapters around external providers | Keep provider models outside the core domain | Normalization and mapping layers require maintenance |
| Read models are disposable | Protect the ledger as source of truth | Rebuild procedures and freshness monitoring are mandatory |

