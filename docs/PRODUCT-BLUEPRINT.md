# Madar Product Blueprint

**Status:** Baseline v0.2  
**Product:** Madar Investment Operations Platform  
**Reference language:** English  
**Scope:** Multi-asset investment management, trading operations, portfolio and investor accounting, controls, audit, and reporting

This document defines what Madar is, who it serves, how its operating model is organized, and which capabilities belong in each delivery phase. Financial implementation rules are defined in [FINANCIAL-ARCHITECTURE.md](FINANCIAL-ARCHITECTURE.md). Screen-level behavior is defined in [UX-SCREEN-SPEC.md](UX-SCREEN-SPEC.md).

## 1. Product definition

Madar is a multi-tenant financial operations system for organizations that manage capital on behalf of investors. It is not a price-tracking dashboard, a consumer trading terminal, or a generic administration template.

The platform keeps four forms of truth consistent:

1. **Economic truth:** Which assets exist, and who owns the economic exposure?
2. **Accounting truth:** Which balanced entries and financial events created the current balances?
3. **Market truth:** Which prices, FX rates, timestamps, sources, and valuation policies produced each value?
4. **Operational truth:** Which requests are pending, approved, funded, settled, blocked, or under investigation?

The professional operator workspace and the simplified investor portal are separate experiences over the same domain model. Every material financial value must support drill-down from a summary to its composition, calculation inputs, source data, ledger entries, approvals, and corrections.

## 2. Product goals

- Give operators a reliable daily control surface for portfolios, investors, cash, trades, NAV, fees, and exceptions.
- Make sensitive financial actions explicit, reviewable, and auditable.
- Support pooled, segregated, and hybrid ownership models without hiding their accounting differences.
- Explain NAV, returns, fees, and redemption proceeds in terms that match each user's role.
- Preserve deterministic financial history through immutable postings and versioned calculations.
- Provide multilingual, direction-aware interfaces without forking the product by locale.
- Establish a modular foundation that can grow from a private investment manager to a larger institutional operation.

## 3. Non-goals for the initial product

- High-frequency or latency-sensitive exchange execution.
- A public brokerage, exchange, or retail self-directed trading experience.
- Automatic certification of legal or regulatory compliance in any jurisdiction.
- Full derivatives, margin, collateral, tax-lot, or consolidation coverage in the first release.
- Premature distribution of the accounting core across independently deployed microservices.
- Treating dashboards, caches, or imported broker balances as the financial source of truth.

## 4. Baseline assumptions

- The first production profile supports approximately 1–20 organizations, 8–50 portfolios, 127–10,000 investors, and potentially millions of ledger lines.
- Pooled, segregated, and hybrid portfolios may coexist. The accounting model is explicit on each portfolio and investor account.
- USD is the default base currency, but every canonical amount retains its own currency and precision.
- PostgreSQL is the transactional source of truth. Caches, search indexes, and dashboards are rebuildable read models.
- Canonical financial calculations use decimal arithmetic. Binary floating point is acceptable only for non-accounting visualization.
- Posted financial events are never overwritten or deleted. Corrections use reversals, adjustments, or compensating entries.
- NAV finalization, fee crystallization, and settlement are accounting boundaries that prevent direct mutation.
- Maker-checker approval is required for withdrawals, backdating, price overrides, fee overrides, ledger adjustments, NAV finalization, and credential changes.
- The compliance engine is configurable and does not claim jurisdiction-specific legal compliance without specialist review.
- Canonical instants use ISO 8601 and UTC. Organization and user time zones are presentation and business-policy metadata. Alternative calendars are presentation formats only.

## 5. Users and personas

| Persona | Primary objective | Time pressure | Dominant risk | Desired experience |
|---|---|---:|---|---|
| Portfolio Manager | Make investment decisions and control exposure and performance | High | Decisions based on stale prices or insufficient liquidity | Fast overview, attribution, and drill-down |
| Execution Trader | Record orders, fills, and allocations correctly | Very high | Partial-fill, allocation, settlement, or limit errors | Keyboard-first workflow with pre-submit warnings |
| Fund Accountant / Operations | Complete NAV, cash, fee, settlement, and reconciliation work | High | Incorrect posting or finalized mismatch | Explicit workflow, checklist, and traceability |
| Compliance Officer | Control KYC/AML, policy alerts, ownership changes, and approvals | Medium | Approval bypass or incomplete evidence | Severity-based queue and durable evidence |
| Investor Relations | Support investors, documents, statements, and service requests | Medium | Unauthorized disclosure | Permission-scoped investor 360 view |
| Auditor | Prove the source and history of every material value | Low urgency, very high accuracy | Audit gap or mutable history | Read-only exploration, export, and ledger links |
| Organization Administrator | Manage users, policies, integrations, and tenant configuration | Medium | Privilege or secret misconfiguration | Least privilege and impact preview |
| Investor | Understand value, returns, cash flows, fees, and requests | Low | Opaque fees or withdrawal outcomes | Plain language and transparent calculations |

## 6. Roles and authorization model

Built-in roles provide usable defaults, while versioned custom roles allow an organization to combine capabilities within policy constraints.

| Role identifier | Responsibility boundary |
|---|---|
| `platform.super_admin` | Platform tenant and security operations under a break-glass policy |
| `organization.admin` | Memberships, portfolios, policies, and integrations without accounting bypass |
| `portfolio.manager` | Investment analysis, order intent, portfolio controls, and authorized approvals |
| `execution.trader` | Orders, executions, and fills without NAV finalization or ledger adjustment |
| `fund.accountant` | NAV, cash, fees, settlement, ledger operations, and reconciliation |
| `compliance.officer` | KYC/AML, ownership changes, policy cases, and independent approval |
| `investor.relations` | Investor records, documents, statements, and non-trading requests |
| `auditor` | Controlled read-only access and export |
| `investor` | Authorized personal data and self-service actions |
| `analyst.read_only` | Analytics without mutation permissions or unrestricted PII |

Capabilities are scoped verbs such as `withdrawal.request`, `withdrawal.review`, `withdrawal.approve`, `nav.calculate`, `nav.finalize`, `ledger.adjust`, `price.override`, and `report.export_pii`.

Authorization rules:

- The server is the source of truth for authorization; the UI only reflects server decisions.
- A maker cannot check or approve the same protected object.
- Permissions can be constrained by organization, portfolio, account, amount threshold, and data sensitivity.
- Role and capability changes are versioned and audited.
- Sensitive exports and credential changes can require step-up authentication and second approval.

## 7. Product architecture

The recommended starting point is a modular monolith with explicit domain boundaries:

```text
Web applications
├── Operator Workspace
└── Investor Portal
          │ BFF / Application API
          ▼
Modular application
├── Identity and Tenant
├── Investor Management
├── Portfolio and Ownership
├── Trading and Allocation
├── Cash Operations
├── Accounting Ledger
├── Valuation and NAV
├── Fees and Performance
├── Reconciliation
├── Compliance and Approval
├── Reporting
├── Market Data
└── Integrations and Notifications
          │
          ├── PostgreSQL
          ├── Transactional outbox and workers
          ├── Object storage
          └── Rebuildable cache, search, and read models
```

Module boundaries are enforced in code, schemas, transactions, and APIs even while the first deployment remains unified. Market-data ingestion, report generation, notifications, search projections, and high-volume integration workers are the first candidates for later extraction.

## 8. Information architecture

Navigation follows operational work rather than exposing a flat list of entities.

```text
Operations Center (/overview)
Investors (/investors)
├── Directory and onboarding
└── Investor detail, requests, and statements
Portfolios (/portfolios)
├── Overview, holdings, performance, investors, and cash
└── Orders, trades, fees, NAV, risk, reconciliation, and audit
Trading (/trading)
├── Orders
├── Trades and executions
└── Allocations and positions
Cash Operations (/cash)
├── Cash accounts
├── Deposits and subscriptions
└── Withdrawals and redemptions
Accounting (/accounting)
├── NAV and valuation
├── Fees
└── Ledger explorer and period close
Controls (/controls)
├── Reconciliation
├── Market-data health
├── Risk
├── Compliance
└── Audit and approvals
Reports (/reports)
├── Reports center
├── Statements
└── Schedules
Administration (/settings)
├── Integrations
├── Users and roles
├── Organization and localization
└── System settings
```

Navigation behavior:

- The portfolio switcher changes context without discarding route, filters, or draft state.
- Detail workflows use stable routes and restore the previous list state on return.
- Drawers provide previews; multi-step or financially sensitive work uses dedicated pages.
- The command palette exposes only actions currently authorized by the server.
- Breadcrumbs appear for nested contexts and financial cases where the identifier matters.

## 9. Operator workspace principles

- **Operational first:** Outstanding actions and exceptions remain visible beside performance.
- **One comparison band:** Primary KPIs form a coherent strip instead of an arbitrary grid of cards.
- **Trace every number:** AUM, P&L, NAV, cash, and fees link to their components and sources.
- **Dense but calm:** Real tables, restrained decoration, regular spacing, and clear hierarchy.
- **Preview before commitment:** Show liquidity, fee, unit, settlement, and policy effects before transition.
- **Explicit verbs:** Use actions such as “Submit for approval,” “Finalize NAV,” “Return for correction,” and “Reverse.”
- **Keyboard support:** Navigation and common actions are efficient without compromising guardrails.
- **No false zero:** Loading states never display a financial zero that could be mistaken for real data.

## 10. Investor portal principles

- Use investor vocabulary: current value, deposits, withdrawals, net return, units, NAV, fees, and statements.
- Hide internal breaks, allocation mechanics, ledger operations, and maker-checker implementation details.
- Present one primary action per context.
- Before a withdrawal request, explain estimated net proceeds, fees, redeemable units, remaining value, cutoff, and settlement timing.
- Provide plain-language calculation details without disclosing information outside the investor's scope.
- Separate document/profile permissions from trading or cash-movement permissions.

## 11. Localization, direction, and time

Required locales are English, Persian, Arabic, Turkish, Russian, Simplified Chinese, French, German, Spanish, and Italian.

- Translation keys are domain-based, for example `nav.*`, `withdrawal.*`, `status.*`, and `validation.*`.
- User-facing strings are not hard-coded in components.
- The document root owns `lang` and `dir`; components use logical CSS properties.
- Tickers, ISINs, currency pairs, amounts, and identifiers remain directionally isolated.
- `Intl` formats numbers, currencies, percentages, dates, and times.
- Canonical amounts and instants are never stored in localized form.
- Language switching preserves the route, selected portfolio, filters, and form drafts.
- Standard symbols such as `BTC`, `AAPL`, and `EUR/USD` are never translated.
- Glossary changes are controlled product changes, not ad hoc translator decisions.

## 12. Delivery priorities

### Wave 1: daily control and money movement

1. Authentication, MFA, application shell, and command palette.
2. Trader operations dashboard.
3. Withdrawal list, detail, calculation, and approval.
4. Portfolio overview, holdings, and performance.
5. NAV calculation, review, and finalization.
6. Reconciliation dashboard and case resolution.
7. Investor directory, detail, and onboarding.

### Wave 2: trading and accounting completeness

1. Orders, order entry, trade detail, allocation, and positions.
2. Deposits, subscriptions, and cash management.
3. Fee rules, accrual, crystallization, and calculation explanation.
4. Market-data health, risk, compliance, and audit explorer.
5. Reports center and statement viewer.

### Wave 3: administration and investor service

1. Integrations, access control, organization settings, localization, and notifications.
2. Investor dashboard, activity, performance, statements, and withdrawal request.

## 13. Release scope

### MVP

- Tenant boundaries, RBAC, and maker-checker controls.
- Investor, portfolio, and account foundations.
- Base pooled and segregated accounting models.
- Immutable double-entry ledger.
- Manual and CSV-assisted trading and cash operations.
- Valuation and NAV.
- Simple management and performance fees with HWM.
- Complete withdrawal workflow.
- Manual/imported reconciliation.
- One market-data adapter.
- Base statements and reporting.
- Infrastructure for all ten locales, with validated coverage before public release.

### Phase 2

- Multiple broker, exchange, bank, wallet, and custody integrations.
- Configurable allocation strategies and corporate actions.
- Advanced reports and schedules.
- Risk limits and richer attribute-based access control.
- Expanded investor self-service.

### Advanced / institutional

- Series accounting and equalization.
- Derivatives, margin, and collateral.
- Advanced tax-lot accounting.
- Multi-entity consolidation.
- Near-real-time reconciliation and an analytical warehouse.
- Jurisdiction-specific policy packs after legal and regulatory review.

## 14. Success measures

Product metrics must distinguish operating efficiency from financial correctness.

| Category | Example measures |
|---|---|
| Control | Unresolved critical exceptions, stale-price exposure, unbalanced-posting attempts |
| Operations | Time to review a withdrawal, reconciliation-break age, NAV close duration |
| Quality | Reversal rate, manual override rate, duplicate-import prevention rate |
| Explainability | Percentage of material values with complete source and calculation lineage |
| Service | Investor-request turnaround time, statement delivery success |
| Reliability | Calculation reproducibility, job success, read-model freshness, recovery time |

Volume or click-through metrics must never encourage bypassing controls.

## 15. Definition of done for a financial workflow

A workflow is complete only when it includes:

- happy path and documented failure paths;
- server-side permission and scope enforcement;
- input and cross-field validation;
- calculation and operational impact preview;
- maker-checker controls where required;
- explicit state transitions and concurrency protection;
- idempotent commands and retry behavior;
- immutable audit evidence and decision receipts;
- reversal or correction strategy;
- loading, empty, stale, partial, and error states;
- desktop, tablet, mobile, RTL, and LTR behavior;
- accessible keyboard and assistive-technology behavior;
- localization coverage;
- unit, integration, state-machine, and end-to-end tests appropriate to the risk.

A form followed by a generic status update does not satisfy this definition.

## 16. Product decisions

| Decision | Reason | Consequence |
|---|---|---|
| Use a modular monolith first | Preserve transactional clarity and delivery speed | Independent deployment comes later where justified |
| Use an append-only ledger | Maintain valid history and correction semantics | Read models and snapshots are required for efficient queries |
| Make ownership models explicit | Support pooled and segregated operations correctly | Write paths must remain accounting-model aware |
| Version and finalize NAV | Ensure reproducibility | Historical corrections create new versions and approval work |
| Use PostgreSQL plus an outbox | Couple durable state changes to event publication | Workers must be idempotent |
| Build direction-aware layouts | Treat RTL as architecture | Component authors must use logical properties consistently |
| Prefer tables for operations | Improve scanning and comparison | Mobile requires purpose-built row projections |

