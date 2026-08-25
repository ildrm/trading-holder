# Madar UX, Design System, and Screen Specification

**Status:** Baseline v0.2  
**Audience:** Product designers, product managers, frontend engineers, QA engineers, accessibility reviewers, and domain specialists  
**Scope:** Operator workspace, administration, controls, reports, and investor portal

This document defines the shared interaction contract, full screen inventory, priority workflows, responsive behavior, bidirectional layout rules, design tokens, accessibility requirements, and visual QA baseline for Madar.

## 1. Experience model

Madar has two related but intentionally different experiences:

- **Operator Workspace:** Dense, precise, and workflow-oriented for portfolio, trading, accounting, operations, compliance, and audit users.
- **Investor Portal:** Simplified, explanatory, and service-oriented for investors viewing value, performance, activity, statements, and requests.

Both experiences use the same financial definitions. They differ in vocabulary, information density, available actions, and disclosure scope.

## 2. Screen contract

Every operational screen must define or inherit the following elements:

1. Screen name and stable route.
2. Authorized roles and capabilities.
3. Primary user objective.
4. Questions the screen must answer.
5. Information hierarchy.
6. Workspace header and context.
7. Primary and secondary actions.
8. Filters, search, sort, and saved views.
9. KPI or summary values.
10. Table structure and column behavior.
11. Chart purpose, axes, tooltip, and fallback.
12. Tabs and contextual navigation.
13. Forms and field dependencies.
14. Drawers, dialogs, and interruption rules.
15. Validation and blocking conditions.
16. Loading behavior.
17. Empty behavior.
18. Error, stale, and partial-data behavior.
19. Permission and field-masking behavior.
20. Audit and calculation lineage.
21. Desktop, tablet, and mobile projections.
22. RTL and mixed-direction behavior.
23. Accessibility semantics.
24. Keyboard interactions.
25. Localization and text-expansion behavior.
26. Success receipt and next-step behavior.
27. Automated and visual acceptance criteria.

## 3. Shared interaction patterns

### `WorkspaceHeader`

Contains title, business context, data freshness, primary action, and a restrained overflow menu. It does not repeat navigation or fill space with descriptive marketing copy.

### `OperationalQueue`

Shows severity, item type, owner, age or SLA, status, and the next valid action. Critical system-controlled rows cannot be hidden by personalization.

### `FinancialDataGrid`

Supports saved views, filter builder, search, stable sorting, column pinning, density, exact precision, keyboard navigation, row expansion, controlled export, and virtualization where volume requires it.

### `FinancialValue`

Represents amount, quantity, price, percentage, or NAV with exact value, currency or unit, sign, precision policy, estimate/stale/override annotation, tabular numerals, and bidirectional isolation.

### `TransactionSummary`

Presents gross amount, fees, taxes if applicable, net amount, units, remaining balance or value, effective date, and settlement expectation.

### `CalculationBreakdown`

Presents ordered formula steps, values, source records, timestamps, calculation version, precision, rounding, warnings, and overrides.

### `ApprovalPanel`

Presents the exact object version, maker and checker, policy checklist, blockers, evidence, structured reason, explicit decisions, and durable receipt.

### `AuditTimeline`

Presents actor or source, event, time, version, reason, linked journal, linked reversal, and correlation identifier.

### `AsyncState`

- Loading never substitutes a real-looking financial zero.
- Empty states explain scope and offer a valid next action or filter reset.
- Errors identify impact, blocked actions, and retry behavior.
- Stale data displays its `as_of` time and source rather than appearing current.
- Partial failures remain regional when the rest of the screen is safe to use.

## 4. Screen inventory

| Screen / route | Primary roles | Primary question | Primary action | Essential information |
|---|---|---|---|---|
| Login `/auth/login` | All users | How do I enter securely? | Sign in or SSO | Organization, identity, device trust |
| MFA `/auth/mfa` | All users | Is this challenge valid? | Verify or recover | Method, timeout, attempts |
| Operations Center `/overview` | PM, trader, operations | What changed and what needs action today? | Quick action or triage | KPI band, attribution, queue, portfolio grid |
| Investors `/investors` | Operations, IR, compliance | Which investor needs attention? | Create investor | Value, accounts, KYC, flows, fees, service state |
| Investor Detail `/investors/:id` | Operations, IR, auditor | How was this investor value produced? | Deposit, withdraw, or report | Portfolios, units, flows, fees, documents, audit |
| Create Investor `/investors/new` | IR, compliance | Is identity and KYC information complete? | Submit for review | Identity, tax, bank, risk, consent, ownership |
| Portfolios `/portfolios` | PM, operations | Which portfolio has a risk or close issue? | Create portfolio | NAV, P&L, cash, exposure, NAV and reconciliation state |
| Portfolio Detail `/portfolios/:id` | PM, operations | What is this portfolio's economic and operational state? | Place order or run NAV | Overview and contextual tabs |
| Holdings `/portfolios/:id/holdings` | PM, operations | Which assets, costs, and exposures exist? | Export or controlled adjustment | Quantity, price, market value, cost, P&L, source |
| Performance `/portfolios/:id/performance` | PM, analyst | What caused the return? | Compare or export | TWR, MWR, gross/net, attribution, drawdown |
| Orders `/trading/orders` | Trader, PM | Which orders are open, rejected, or filled? | Create order | Side, instrument, quantity, type, limit, fill, state |
| Order Entry `/trading/orders/new` | Trader | Is this order allowed and fundable? | Preview and submit | Venue, side, notional, limits, cash, warnings |
| Trade Detail `/trading/trades/:id` | Trader, operations | What happened during execution and settlement? | Allocate or correct | Fills, fees, sources, settlement, journals |
| Allocation `/trading/trades/:id/allocation` | Trader, operations | Is the allocation fair and reconcilable? | Preview and finalize | Method, account targets, cash, residual, breaches |
| Positions `/trading/positions` | PM, operations | What exposure and unsettled position exist? | Drill down or export | Quantity, cost, price, value, P&L, settlement |
| Cash Accounts `/cash/accounts` | Operations | Where is actual, available, and reserved cash? | Transfer or reconcile | Book/external/available/reserved amounts, currency, breaks |
| Deposits `/cash/deposits` | Operations, IR | Which cash-in item is at which stage? | Record deposit | Investor, amount, source, dates, state |
| Deposit Detail `/cash/deposits/:id` | Operations | Did cash convert to units or balance correctly? | Verify, approve, or reverse | Evidence, cutoff, NAV, fee, units, journal, audit |
| Withdrawals `/cash/withdrawals` | Operations, compliance | Which withdrawal requires review or funding? | Triage | Requested/net amount, stage, liquidity, SLA, owner |
| Withdrawal Detail `/cash/withdrawals/:id` | Operations, auditor | What will be paid and what will remain? | Calculate or submit | NAV, units, fees, destination, liquidity, documents |
| Withdrawal Approval `/cash/withdrawals/:id/approval` | Checker | Are calculation, controls, and funding acceptable? | Approve, return, or reject | Checklist, breakdown, liquidity plan, maker/checker |
| NAV Dashboard `/accounting/nav` | Accountant, PM | Which NAV is current, finalized, or blocked? | Run NAV | Portfolio, date, state, exceptions, reviewer |
| NAV Calculation `/accounting/nav/:id` | Accountant | Which inputs created this NAV? | Recalculate or submit | Assets, cash, liabilities, accruals, price flags |
| NAV Finalization `/accounting/nav/:id/finalize` | Checker | Is this close reproducible and clean? | Finalize or return | Exceptions, reconciliation, delta, approvals, locked inputs |
| Fees `/accounting/fees` | Accountant | Which fees are accrued, due, or charged? | Accrue or crystallize | Scope, type, basis, rate, accrued, due, state |
| Fee Rule Editor `/accounting/fees/rules/:id` | Admin, accountant | How will this effective-dated rule behave? | Preview and version | Basis, tiers, min/max, HWM, hurdle, dates |
| Fee Detail `/accounting/fees/:id` | Accountant, investor view | How was this fee calculated? | Post or reverse | Steps, inputs, rule version, HWM, journal |
| Ledger Explorer `/accounting/ledger` | Accountant, auditor | Which postings created this balance? | Filter or export | Account, journal, debit, credit, scope, source, reversal |
| Period Close `/accounting/close` | Accountant, checker | Which controls block period close? | Submit or close | Checklist, open items, NAV, reconciliation, approvals |
| Reconciliation `/controls/reconciliation` | Operations | Which account does not match? | Start or import | Expected, external, difference, severity, age, owner |
| Reconciliation Case `/controls/reconciliation/:id` | Operations, checker | What caused the break and how should it be fixed? | Propose or approve resolution | Evidence, candidates, timeline, adjustment impact |
| Market Data `/controls/market-data` | Operations, admin | Which price or FX rate is stale or overridden? | Retry or override | Provider, as-of, age, fallback, quality state |
| Risk `/controls/risk` | PM, compliance | Which limit is close to or beyond policy? | Acknowledge or escalate | Exposure, concentration, liquidity, drawdown, owner |
| Compliance `/controls/compliance` | Compliance | Which review or policy action is required? | Assign or resolve | KYC, screening, ownership, alert, evidence |
| Audit Explorer `/controls/audit` | Auditor | Who changed what, when, and why? | Filter or export | Actor, action, object, version, reason, source, time |
| Reports Center `/reports` | Operations, IR | Which report is ready or scheduled? | Generate or schedule | Type, period, locale, currency, state, recipients |
| Statement Viewer `/reports/statements/:id` | IR, investor | What period and policy does this statement represent? | Download or controlled share | Opening/closing value, flows, fees, holdings, policy |
| Integrations `/settings/integrations` | Admin | Is the connection healthy and properly scoped? | Connect or rotate | Provider, scope, sync cursor, health, last success |
| Users and Roles `/settings/access` | Admin | Who can do what? | Invite or assign | Membership, role, capability, scope, MFA, activity |
| Organization `/settings/organization` | Admin | Which business policies govern this tenant? | Submit change | Currency, time zone, cutoff, close, branding, notification |
| Localization `/settings/localization` | Admin | How are locale, calendar, and glossary configured? | Publish locale | Locale, direction, calendar, fallback, coverage |
| Notifications `/notifications` | All users | Which alert requires action? | Open, route, or mark read | Severity, object, action, time, read state |
| Portal Dashboard `/portal` | Investor | What do I own and what changed? | Deposit or withdraw | Current value, net return, flows, units, NAV, allocation |
| Portal Activity `/portal/activity` | Investor | Which flow, fee, or summarized activity occurred? | Filter or inspect | Date, type, gross, fee, net, state |
| Portal Performance `/portal/performance` | Investor | What is my return independent of cash-flow timing? | Select range or compare | Value, net return, cash flows, allocation |
| Portal Statements `/portal/statements` | Investor | Which documents are available? | Download | Period, locale, generated time, type |
| Portal Withdrawal `/portal/withdrawals/new` | Investor | How much can I withdraw and what will remain? | Preview and request | Eligibility, amount, estimated fees, units, net, remainder |

## 5. Detailed specification: Operations Center

### Purpose and audience

- **Route:** `/overview`
- **Roles:** Portfolio manager, trader, operations, and permission-scoped compliance users.
- **Objective:** Answer within ten seconds: current AUM, today's movement, its cause, available cash, money movement, NAV freshness, reconciliation state, and outstanding approvals.

### Information hierarchy

1. Application and portfolio context.
2. Critical operational strip.
3. KPI comparison band.
4. AUM trend and P&L attribution.
5. Action queue.
6. Portfolio status grid.
7. Upcoming settlements.

### Header

The header contains the Operations Center title, last refresh time, selected portfolio context, filters or saved view, and one quick-action entry point.

### KPI band

Display AUM, today's P&L, available cash, and net capital flow. Each value includes exact amount, currency, comparison period, freshness, and source tooltip.

### AUM trend

- Purpose: show movement in base-currency AUM.
- Horizontal axis: execution or valuation time.
- Vertical axis: base-currency AUM.
- Ranges: 1D, 1W, 1M, and YTD.
- Tooltip: time, value, change, and source freshness.
- Accessibility: equivalent summary and data-table fallback.

### P&L attribution

Show leading contributors and detractors by amount and share. Selecting a row opens the relevant performance attribution context.

### Action queue

Include approvals, withdrawals requiring funding, stale prices, reconciliation breaks, and risk breaches. Every row shows severity, age, owner, portfolio, and next action.

### Portfolio grid

Columns:

- Portfolio.
- NAV and base currency.
- Today's P&L amount and percentage.
- Available cash.
- Exposure.
- NAV status.
- Price freshness.
- Reconciliation status.

Filters include portfolio, strategy, base currency, risk state, NAV state, and price freshness. Saved views and density settings are available.

### States and permissions

- Loading uses stable-width skeletons and never displays placeholder zeros.
- Empty queue means there is no action within the displayed scope and timestamp.
- Chart failure does not disable the rest of the page.
- A cached result is visibly labeled stale.
- Quick actions and queue rows are server-authorized.
- Sensitive amounts can be masked independently of row access.
- Viewing does not require a financial audit event, but export and mutation do.

### Responsive projection

- Desktop uses a sidebar, dual analytical region, queue, and full data grid.
- Tablet condenses the analytical region and permits horizontal table control.
- Mobile replaces the sidebar with bottom navigation, preserves one dominant AUM value, pairs supporting metrics, converts the table to expandable ledger rows, and keeps critical warnings visible.

### Keyboard behavior

- `/` focuses search.
- `Command/Ctrl + K` opens the command palette.
- `F` opens filters when focus is not in an editable control.
- Arrow keys and Enter navigate the grid.
- Escape closes the active drawer or palette and restores focus.

## 6. Detailed specification: Withdrawal Approval

### Purpose and audience

- **Route:** `/cash/withdrawals/:id/approval`
- **Role:** An authorized checker within portfolio and amount thresholds.
- **Objective:** Decide whether eligibility, calculation, destination controls, liquidity, and evidence support approval.

### Required questions

- Is the investor eligible to redeem the requested value or units?
- Is the applicable NAV current, valid, and correctly selected?
- Are units, fees, net proceeds, and remaining value correct?
- Is the payment destination verified and unchanged?
- Is sufficient cash available, or is the funding plan credible?
- Is the maker different from the checker?
- Are KYC, screening, and required evidence current?

### Hierarchy

```text
Case context
→ Transaction summary
→ Calculation breakdown
→ Liquidity impact and funding plan
→ Approval checklist and blockers
→ Audit and linked accounting records
```

### Transaction calculation

The exact calculation region includes:

- Current NAV.
- Applicable NAV per unit.
- Units to redeem.
- Redemption fee.
- Performance fee where applicable.
- Net payment.
- Remaining units.
- Remaining value.
- Calculation and fee-rule versions.

### Liquidity plan

Show available cash, required cash, shortfall, proposed funding rows, asset notional, portfolio share, expected settlement, and blocking dependencies. Approval can create funding tasks; it must not imply completed settlement.

### Decisions

- `Approve Withdrawal`
- `Return for Correction`
- `Reject Request`

Each decision has its own structured reason schema and receipt. The decision note and required acknowledgements must be complete. Self-approval, stale versions, destination changes, eligibility failure, and unresolved critical overrides block approval.

### Concurrency

If the withdrawal or its calculation changes during review, the decision endpoint rejects the stale version. The UI presents a comparison, refreshes the protected evidence, and requires a new review.

### Success receipt

After a decision, replace action controls with a durable summary containing decision, actor, time, submitted object version, next state, correlation identifier, and created funding or payment task identifiers.

### Mobile projection

Order the content as transaction summary, blockers, net and remaining value, checklist, liquidity, calculation details, and audit. Use accordions for long explanations and sticky explicit actions, while ensuring the checklist appears before those actions in reading and focus order.

## 7. Core workflow specifications

### 7.1 Investor onboarding

Investor relations creates a draft, records identity, contact and tax data, attaches ownership and KYC evidence, runs duplicate and screening checks, submits for compliance review, and activates the investor and account after approval.

Duplicate candidates, missing consent, incomplete beneficial ownership, and failed screening are explicit audited outcomes.

### 7.2 Deposit to pooled units

An integration or operator records evidence, the system matches pending cash, an operator verifies the receipt, the workflow selects the applicable NAV under cutoff policy, previews net amount, fees, units, and rounding, obtains independent approval, posts journals, issues a unit lot, and produces a receipt or statement event.

Late and backdated deposits require downstream impact simulation.

### 7.3 Trade to allocation

The system creates or imports an order idempotently, validates instrument, venue, time and limits, records independent fills and third-asset fees, previews the allocation method, shows cash, policy and rounding issues, finalizes allocations, posts settlement and position journals, and reconciles against external evidence.

### 7.4 NAV calculation and finalization

The system snapshots positions and cash, resolves prices and FX, calculates components and accruals, classifies exceptions, completes maker review and reconciliation gates, obtains checker finalization, stores an immutable snapshot, and publishes an outbox event.

Missing critical prices and material unresolved reconciliation breaks block finalization.

### 7.5 Management and performance fees

The system selects an effective rule version, determines period, day count, HWM and hurdle, previews formula steps, routes exceptions or overrides for approval, accrues or crystallizes the result, posts the journal, updates HWM only when policy requires it, and exposes the explanation.

### 7.6 Withdrawal

An investor or operator submits a request, the system verifies eligibility and reserves value or units, calculates NAV, fees, units, net payment and remainder, checks liquidity, obtains the required approvals, creates funding tasks if needed, initiates payment, records settlement evidence, cancels units or posts balance effects, and publishes a completion receipt.

Cancellation, rejection, return, payment failure, retry, and reversal remain explicit states.

### 7.7 Reconciliation break

The system imports an immutable snapshot, normalizes and auto-matches records, opens a break with expected and external values, assigns severity and owner, collects evidence and candidate causes, proposes a resolution, obtains approval where required, corrects mapping or posts a reversal/adjustment, reruns matching, and creates a resolution receipt.

### 7.8 Manual price override

An operator identifies a blocked valuation, compares provider history, enters value, source, reason, and expiry, reviews the impact across NAV, investors, and fees, obtains a second approval, creates a new price version, and reruns affected calculations.

### 7.9 Statement publication

An authorized user selects investor, period, locale, and currency; the system verifies finalized NAV and ledger completeness, generates a deterministic snapshot, supports controlled review, publishes an immutable document version, and records delivery or download events.

## 8. Navigation and context behavior

- The application shell contains global organization and portfolio context, navigation, search, locale, theme, and identity controls.
- Route changes preserve safe list filters and saved-view state.
- Opening and closing a preview drawer restores keyboard focus to the triggering control.
- A dedicated route is required for multi-step, approval, reconciliation, close, and financial correction work.
- Browser Back returns to the prior meaningful context, not an empty default list.
- Deep links verify context and authorization before rendering protected values.
- Unsaved drafts display a navigation guard without blocking safe read-only context changes.

## 9. Responsive behavior

Responsive design uses purpose-built projections rather than shrinking desktop layouts.

| Range | Navigation | Data presentation | Actions |
|---|---|---|---|
| Wide desktop | Persistent sidebar | Full grid, side-by-side analysis, pinned context | Header and inline row actions |
| Desktop / tablet landscape | Compact sidebar | Reduced columns, expandable detail | Header and controlled overflow |
| Tablet portrait | Collapsible navigation | Stacked analysis, scroll-managed grid | Contextual sticky action where needed |
| Mobile | Bottom navigation and compact header | Ledger rows, summaries, accordions | One clear primary action with guarded secondary menu |

Do not hide critical blockers, change semantic reading order, or reduce displayed financial precision solely to fit a viewport.

## 10. Bidirectional and locale behavior

- Set `lang` and `dir` on the document root.
- Use logical properties such as inline start/end and block start/end.
- Mirror navigation, disclosure controls, and spatial progress where direction changes meaning.
- Keep time-series axes, tickers, ISINs, currency pairs, IDs, and canonical amounts directionally isolated.
- Use `Intl` for display formatting and retain exact canonical data separately.
- Do not concatenate translated fragments to create sentences.
- Validate at least 35% pseudo-expansion for labels and actions.
- Preserve route, filters, selected context, form draft, and open record when language changes.
- Font fallbacks must cover Latin, Arabic-script, Cyrillic, and CJK glyphs while retaining tabular financial numerals.

## 11. Design tokens

### Color

```text
canvas             #F7F9FC
surface            #FFFFFF
sidebar            #062A4B
sidebar-strong     #031D35
text-strong        #10233D
text               #263B55
text-muted         #6A7A90
border             #D8E0EA
border-strong      #B9C6D6
accent             #0B5BE7
accent-hover       #0848B9
positive           #0B8F5A
negative           #C83E4D
warning            #C87800
critical           #B42318
information        #1769CF
focus              #70A5FF
```

State meaning never relies on color alone. Combine color with text, iconography, shape, and optional pattern. Light and dark themes share semantic token names.

### Spacing and shape

- Spacing scale: `4, 8, 12, 16, 20, 24, 32, 40`.
- Radius scale: `2, 4, 6, 10`; controls default to 6 and tables/panels default to 4.
- Control heights: compact 32, default 40, touch target at least 44.
- Shadows are reserved for overlays; normal hierarchy uses border, background, and space.

### Typography

- Display financial value: `32/40`.
- Page title: `28/36`.
- Section title: `16/24`, semibold.
- Body: `14/22`.
- Label: `12/18`.
- Financial values use tabular lining numerals and bidirectional isolation.

## 12. Component families

- **Button:** Primary, secondary, quiet, and danger variants; compact and default sizes; loading behavior; permission-denied actions are omitted or explained according to policy.
- **Status Indicator:** Neutral, information, pending, success, warning, critical, and rejected states with text and icon.
- **Financial Value:** Amount, quantity, price, percent, and NAV; exact and compact display; annotation support.
- **Data Grid:** Density, pinning, grouping, row expansion, keyboard navigation, export, and virtualization contract.
- **Chart Container:** Stated purpose, controls, visualization, accessible summary/table, and async states.
- **Money / Quantity / Percent Input:** Locale-aware parsing into a validated canonical decimal string with precision preview.
- **Approval Panel:** Policy, checklist, blockers, maker/checker, decisions, and receipt.
- **Transaction Summary:** Gross, fees, net, units, remaining balance, and settlement.
- **Calculation Breakdown:** Formula, inputs, source, time, version, and rounding.
- **Audit Timeline:** Actor/source, event, version, linked financial record, and correction chain.

## 13. Content design

- Use explicit domain verbs rather than generic “Save” for consequential actions.
- Include amount, currency, effective date, and object identifier in confirmation language where useful.
- State whether an action creates a request, approval, funding task, posting, settlement, or final result.
- Explain why an action is blocked and what can resolve it.
- Avoid celebratory language for routine financial operations.
- Do not translate standardized asset symbols or identifiers.
- Keep compliance wording factual; do not imply legal approval beyond recorded checks.
- All repository documentation and code comments are written in English. Localized UI copy remains in the translation catalog.

## 14. Accessibility

The target is WCAG 2.2 AA.

- Provide visible focus, skip links, landmarks, and ordered headings.
- Expose grid row and column context to assistive technology.
- Provide chart summaries and equivalent data tables.
- Trap focus within dialogs and restore it after dialogs and drawers close.
- Do not use toast messages as the only record of success or failure.
- Pair validation summaries with inline field errors and correction guidance.
- Ensure statuses and trends do not depend on color alone.
- Support reduced motion; animation communicates state or continuity only.
- Keep touch targets at least 44 by 44 CSS pixels where practical.
- Announce asynchronous state changes without repeatedly interrupting the user.
- Preserve a logical reading and focus order in both LTR and RTL.

## 15. Visual concepts and verified renders

Concept images establish the intended direction; verified renders record the implemented output.

### Concepts

- `docs/design/concepts/trader-dashboard-fa-desktop.png`
- `docs/design/concepts/withdrawal-approval-fa-desktop.png`
- `docs/design/concepts/trader-dashboard-fa-mobile.png`

### Current implementation renders

- `docs/design/renders/dashboard-fa-desktop.png`
- `docs/design/renders/withdrawal-approval-fa-desktop.png`
- `docs/design/renders/dashboard-fa-mobile.png`

Locale codes in image filenames identify the rendered UI locale; the documentation around those artifacts remains English.

## 16. QA matrix

### Viewports

- 1600 × 1000.
- 1440 × 900.
- 1024 × 768.
- 430 × 932.
- 390 × 844.

### Locales

- Test all ten supported locales.
- Fully verify RTL composition in Persian and Arabic.
- Verify Cyrillic and CJK font fallback.
- Test at least 35% pseudo-expansion.
- Test mixed ticker, identifier, amount, and date content.

### Interaction and state

- Keyboard-only navigation.
- Screen-reader names, roles, states, and grid context.
- Focus restoration after overlays.
- Loading, empty, stale, partial, offline, and error states.
- Permission-hidden, permission-disabled, and masked fields.
- Concurrent update and stale approval.
- Decimal precision and long values.
- Browser zoom and system text scaling.
- Reduced-motion preference.

### Financial acceptance

- Every material value exposes the correct currency, date, freshness, and source.
- Totals reconcile with visible components or provide a clear link to the full breakdown.
- Approvals operate on an exact object version.
- Success receipts identify the committed outcome and next state.
- No action label overstates the financial state reached.
- Finalized and posted records expose corrections as linked events, not silent edits.

## 17. Implementation status

The current frontend slice implements:

- responsive application shell;
- organization/portfolio context;
- global search and command palette;
- locale and theme controls;
- Operations Center dashboard;
- financial KPI band and AUM trend;
- P&L attribution and operational queue;
- portfolio status desktop grid and mobile projection;
- withdrawal review and second-approval workspace;
- calculation breakdown and liquidity shortfall plan;
- maker-checker, acknowledgement, decision-note, and stale-state guard presentation;
- decision receipt presentation;
- ten-locale catalog and RTL/LTR switching;
- automated unit/component tests and browser visual QA.

All other screens in the inventory remain specified target behavior until implemented and verified.

