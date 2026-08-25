# Madar Investment Operations Platform

Madar is a multi-tenant, multi-asset investment operations and portfolio-accounting platform. It gives investment managers one controlled system for investor ownership, pooled and segregated accounts, cash movements, double-entry accounting, NAV, fees, trading operations, reconciliation, risk controls, statements, audit evidence, and an investor portal.

The repository contains a working full-stack product: a React operator workspace and investor portal, a Fastify API and asynchronous outbox worker, PostgreSQL migrations with row-level security and immutable accounting controls, production containers, CI/CD workflows, and AWS infrastructure as code.

> [!IMPORTANT]
> The software is deployable, but a production launch is not a source-code-only decision. Before handling real money or personal data, the deploying organization must complete the external controls in [Production Readiness](docs/PRODUCTION-READINESS.md): jurisdiction-specific legal and compliance approval, real identity/market/bank/custody integrations, penetration and load tests, incident ownership, alert routing, and a witnessed backup-restore exercise.

## Contents

- [Product scope](#product-scope)
- [Implemented capabilities](#implemented-capabilities)
- [Architecture](#architecture)
- [Financial model and invariants](#financial-model-and-invariants)
- [Security and tenancy](#security-and-tenancy)
- [Technology](#technology)
- [Quick start with Docker](#quick-start-with-docker)
- [Local development](#local-development)
- [Configuration](#configuration)
- [API conventions](#api-conventions)
- [Testing and quality gates](#testing-and-quality-gates)
- [Production deployment](#production-deployment)
- [Operations, observability, and recovery](#operations-observability-and-recovery)
- [Internationalization and accessibility](#internationalization-and-accessibility)
- [Repository map](#repository-map)
- [Documentation](#documentation)
- [Release boundaries](#release-boundaries)

## Product scope

Madar is designed for organizations that manage capital for many investors across cryptoassets, cash, equities, FX, ETFs, commodities, bonds, derivatives, and configurable instruments. It separates four kinds of truth:

1. Economic ownership: the investor accounts, units, positions, and allocations that determine who owns what.
2. Accounting truth: immutable posted journals and ledger entries that explain every financial state.
3. Market truth: approved price and FX observations, valuation timestamps, quality states, and calculation hashes.
4. Operational truth: approvals, settlements, exceptions, reconciliation breaks, risk breaches, notifications, and audit events.

The domain supports three ownership models:

- Pooled or unitized portfolios, with subscriptions, redemptions, units, NAV per unit, fee accruals, and high-water marks.
- Segregated investor accounts, with investor-level cash, positions, cost basis, P&L, trades, and fees.
- Hybrid portfolios that use either model at the portfolio or account boundary without changing the ledger foundation.

Primary users include organization administrators, portfolio managers, execution traders, fund accountants, operations teams, compliance officers, investor relations, independent checkers, auditors, analysts, and investors.

## Implemented capabilities

### Operator workspace

- Secure login, session lifecycle, optional TOTP MFA enrollment, password change, lockout after repeated failures, and logout.
- Capability-aware navigation and portfolio-scoped access.
- Live operations dashboard with AUM, P&L, available cash, net flow, trend data, attribution, action queues, settlement queues, and portfolio health.
- Investor, portfolio, instrument, cash, accounting, trade, control, report, notification, and administration workspaces backed by real API data.
- Detailed withdrawal review with locked calculation evidence, liquidity impact, fee breakdown, audit history, acknowledgment gates, and independent approval.
- Responsive desktop and mobile projections, keyboard command palette, light/dark themes, RTL/LTR layouts, and ten locales.

### Investor and cash operations

- Investor and investment-account registers.
- Encrypted bank destination identifiers and explicit bank verification.
- Deposit creation, idempotent receipt capture, partial and multiple receipts, source-of-funds verification, maker-checker approval, application, journal posting, and pooled-unit issuance.
- Subscription request, approval, settlement, journal posting, and unit issuance.
- Withdrawal request, calculation against a final NAV, fee and high-water-mark handling, multi-stage approval, funding plan, settlement, journal posting, and lot redemption.
- Investor portal with account value, contributed and withdrawn capital, P&L, return, activity, published statements, and controlled deposit/withdrawal requests.

### Accounting, valuation, performance, and fees

- Decimal-safe financial calculations; JavaScript binary floating-point is not used for persisted financial math.
- Double-entry journals balanced independently by currency.
- Database-enforced immutability for posted journals and their entries.
- Reversals and compensating journals instead of silent historical edits.
- NAV calculation from cash, priced positions, receivables, liabilities, expenses, and accrued fees.
- Final NAV immutability, maker-checker finalization, material-exception blocking, calculation versions, and SHA-256 calculation hashes.
- Pooled-unit accounting and investor high-water-mark records.
- Versioned management, performance, and redemption fee rules with approval, accrual, and posting.
- Time-weighted return, XIRR-based money-weighted return, net P&L, net return, volatility, and drawdown metrics.

### Trading, reconciliation, controls, and delivery

- Instrument registry and approved market-price observations.
- Order submission, execution/fill capture, and investor allocation.
- Reconciliation runs, break classification, ownership, evidence, and resolution.
- Versioned risk limits, evaluations, breach creation, and resolution.
- Compliance cases for KYC, screening, source of funds, and transaction review.
- Statements with controlled publication and authorized download.
- Append-only audit events and correlation IDs across sensitive operations.
- Transactional outbox, signed HTTPS webhooks, delivery evidence, retries with backoff, and an explicit hostname allowlist.
- Per-user operational notifications and read state.

### Platform and delivery

- PostgreSQL 17 schema migrations with checksums and an advisory migration lock.
- Tenant isolation and portfolio scope enforced through PostgreSQL row-level security.
- Restricted application database role separated from the migration owner.
- Production images that run as non-root users with read-only filesystems and dropped Linux capabilities.
- Health and readiness endpoints, protected Prometheus metrics, structured logs with secret redaction, request IDs, ALB/RDS alarms, and ECS deployment rollback.
- Docker Compose for a production-like local stack.
- Terraform for a two-AZ AWS deployment using VPC, private ECS/RDS subnets, ALB, WAF, ECR, KMS, Secrets Manager, S3, CloudWatch, and Route 53.
- GitHub Actions for validation and an OIDC-based, migration-first release workflow.

## Architecture

```text
Browser
  -> HTTPS ALB / WAF
      -> Nginx web container (React static application)
      -> Fastify API container
          -> PostgreSQL 17 (transactional source of truth)
          -> S3 (document/statement object storage boundary)
      -> Outbox worker
          -> allowlisted HTTPS webhook endpoints
```

The backend is a modular monolith. This keeps transactions, accounting constraints, and deployment simple while retaining explicit module boundaries. Components can be extracted later only when transaction and consistency requirements are understood.

The API uses synchronous transactions for state-changing financial workflows. Side effects are represented by outbox rows in the same transaction and delivered asynchronously. Caches and projections are rebuildable; PostgreSQL remains authoritative.

The deployment sequence is intentionally migration-first:

1. Build and push immutable images tagged with the Git commit SHA.
2. Apply infrastructure and register new ECS task definitions without changing running services.
3. Run the one-off migration task and require exit code zero.
4. Promote the exact API, worker, and web task definitions.
5. Wait for ECS stability and verify `/health/ready`.

ECS deployment circuit breakers automatically roll back unhealthy service deployments. Database migrations must therefore be backward-compatible expand/contract changes; application rollback does not reverse an applied database migration.

## Financial model and invariants

The canonical pooled formulas are:

```text
NAV = cash + assets + receivables - liabilities - accrued expenses - accrued fees
NAV per unit = NAV / units outstanding
subscription units = net subscription amount / applicable NAV per unit
gross redemption = redeemed units * applicable NAV per unit
net redemption = gross redemption - redemption fees - performance fees
valuation = quantity * market price * FX conversion * contract multiplier
```

The platform enforces these invariants in application code, database constraints/triggers, tests, and `pnpm db:check`:

- A posted journal has at least two lines and balances by currency.
- A posted journal and its entries cannot be updated or deleted.
- A final NAV snapshot cannot be updated or deleted.
- Finalization is blocked when material valuation exceptions remain.
- Debit and credit amounts are non-negative and a line has exactly one side.
- Units cannot be negative.
- A protected workflow cannot be approved by its maker.
- Optimistic versions prevent stale approvals and state transitions.
- Tenant and portfolio boundaries must agree across related records.
- Corrections are new reversal or adjustment events with reason, actor, time, version, and correlation evidence.

See [Financial Architecture](docs/FINANCIAL-ARCHITECTURE.md) for the domain model, timestamp semantics, ledger examples, valuation policy, fee model, reconciliation strategy, and performance definitions.

## Security and tenancy

Defense in depth is applied at the HTTP, application, database, container, and cloud layers:

- Opaque session tokens are stored only as SHA-256 hashes; cookies are `HttpOnly`, `SameSite=Strict`, and `Secure` in production.
- Mutating requests require a per-session CSRF token.
- Passwords use scrypt with a separate environment pepper; authentication uses a dummy hash to reduce account enumeration signals.
- TOTP secrets and bank identifiers use AES-256-GCM application encryption.
- Login lockouts and global request rate limits reduce abuse.
- Capabilities protect every domain route; portfolio scope is included in the authenticated context.
- RLS uses transaction-local organization, actor, and portfolio settings and is forced for the application role.
- Sensitive log paths are redacted and API errors use stable public codes.
- Webhooks require HTTPS, an allowlisted hostname, HMAC-SHA256 signatures, timestamps, and event IDs.
- AWS uses private application/database subnets, TLS at the ALB, WAF managed rules, KMS encryption, Secrets Manager, immutable scanned ECR images, and deletion protection for production stateful resources.

Read [Security](docs/SECURITY.md) before changing authentication, authorization, encryption, integrations, or infrastructure.

## Technology

| Layer | Technology |
|---|---|
| Web | React 19, TypeScript 6, Vite 8, Lucide, project-owned CSS design system |
| API | Node.js 22, Fastify 5, Zod, Decimal.js |
| Database | PostgreSQL 17, SQL migrations, RLS, triggers, `numeric(38,18)` |
| Async delivery | PostgreSQL transactional outbox and Node worker |
| Tests | Vitest, Testing Library, browser QA, API smoke suite |
| Local runtime | Docker Compose and hardened multi-stage images |
| Cloud | Terraform, AWS ECS Fargate, RDS, ALB, WAF, ECR, S3, KMS, Secrets Manager, CloudWatch |
| Delivery | GitHub Actions, AWS OIDC, immutable SHA-tagged images |

## Quick start with Docker

Prerequisites:

- Docker Engine with Compose v2
- 4 GB or more free memory
- Port `8080` available, or a different `HTTP_PORT`

Create a local environment file:

```bash
cp .env.example .env
```

Replace every example secret. One safe way to generate local values is:

```bash
openssl rand -base64 48
openssl rand -base64 32
```

`DATA_ENCRYPTION_KEY` must decode to exactly 32 bytes. Set these minimum values in `.env`:

```dotenv
POSTGRES_OWNER_PASSWORD=<strong-local-owner-password>
DATABASE_APP_PASSWORD=<different-strong-local-app-password>
PASSWORD_PEPPER=<at-least-32-random-characters>
DATA_ENCRYPTION_KEY=<32-random-bytes-in-base64>
METRICS_BEARER_TOKEN=<at-least-24-random-characters>
APP_ORIGIN=http://localhost:8080
BOOTSTRAP_ADMIN_PASSWORD=<strong-local-seed-password>
```

Build and start the stack:

```bash
docker compose up --build -d
docker compose ps
```

Load development-only demonstration data:

```bash
docker compose --profile seed run --rm seed
```

Open <http://localhost:8080>. Seeded users share `BOOTSTRAP_ADMIN_PASSWORD` and use organization slug `madar-dev`:

| Account | Purpose |
|---|---|
| `admin@example.test` | Organization administration and unrestricted demo access |
| `operator@example.test` | Fund operations and maker workflows |
| `checker@example.test` | Independent financial checker |
| `reviewer@example.test` | Second approval demonstration |
| `investor@example.test` | Investor portal only |

Never seed a production database. The seed is explicitly a development fixture and resets selected demo approval and notification records for deterministic testing.

Useful checks:

```bash
curl --fail http://localhost:8080/health/live
curl --fail http://localhost:8080/health/ready
docker compose logs --tail=200 api worker web
```

## Local development

Prerequisites:

- Node.js `>=20.19.0` (CI uses `22.22.0`)
- pnpm `10.28.2`
- PostgreSQL `17.x`

Install dependencies and prepare configuration:

```bash
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env
pnpm db:migrate
pnpm db:seed
pnpm dev
```

The Vite UI is available at <http://127.0.0.1:5173> by default and proxies API traffic to the API development server. The Fastify API listens on `API_PORT`, normally `4000`.

Available commands:

| Command | Purpose |
|---|---|
| `pnpm dev` | Run web and API watchers together |
| `pnpm dev:web` / `pnpm dev:api` | Run one development process |
| `pnpm build` | Build production web and API artifacts |
| `pnpm start:api` / `pnpm start:worker` | Run compiled backend processes |
| `pnpm db:migrate` | Apply checksum-protected migrations with an advisory lock |
| `pnpm db:seed` | Load deterministic development fixtures |
| `pnpm db:check` | Verify accounting and relationship invariants against a database |
| `pnpm lint` | Run ESLint |
| `pnpm typecheck` | Type-check web and API projects |
| `pnpm test` / `pnpm test:coverage` | Run automated tests |
| `pnpm test:smoke` | Run the authenticated API workflow smoke suite |
| `pnpm test:visual` | Run browser-based responsive and localization QA |
| `pnpm check` | Run lint, types, unit/component tests, and both builds |
| `pnpm infra:fmt` | Verify Terraform formatting |

## Configuration

All runtime configuration is validated at process startup. See [.env.example](.env.example) for the complete catalog.

Key rules:

- `DATABASE_URL` must use the restricted application role.
- `DATABASE_ADMIN_URL` is only for the separate migration/recovery process.
- `DATABASE_SSL=true` is required for RDS and verifies the server certificate.
- `APP_ORIGIN` must be the exact browser origin used for credentialed CORS.
- `TRUST_PROXY=true` is valid only behind a trusted load balancer or reverse proxy.
- `OPENAPI_ENABLED` should remain `false` on an internet-facing production API unless separately access-controlled.
- `WEBHOOK_ALLOWED_HOSTS` is a comma-separated list of exact HTTPS destinations; an empty value disables external delivery destinations.
- Password peppers and encryption keys require a planned, tested rotation procedure. Changing either without data migration can invalidate passwords or encrypted fields.

Do not commit `.env`, Terraform state, database dumps, access keys, or generated production secrets.

## API conventions

All business endpoints are under `/api/v1`. Successful responses use:

```json
{
  "data": {},
  "meta": {
    "requestId": "request-correlation-id",
    "timestamp": "2026-08-25T12:00:00.000Z"
  }
}
```

Errors use a stable code, a safe message, optional field details, and the same request metadata. State-changing requests require `X-CSRF-Token`; retryable commands use `Idempotency-Key`; stale financial commands carry `expectedVersion`.

OpenAPI UI is mounted at `/documentation` only when `OPENAPI_ENABLED=true`. Health endpoints are public. `/metrics` requires `Authorization: Bearer <METRICS_BEARER_TOKEN>`.

The endpoint inventory, workflow examples, capability rules, and webhook contract are in [API Guide](docs/API.md).

## Testing and quality gates

Pull requests run:

1. Frozen dependency installation and production dependency audit.
2. ESLint and TypeScript validation.
3. Unit/component tests with coverage.
4. Web and API production builds.
5. All database migrations against PostgreSQL 17.
6. Deterministic seed loading.
7. Authenticated API smoke tests covering RBAC/RLS, performance, deposit receipt and approval, journal/unit application, withdrawals, notifications, and portal isolation.
8. Direct database accounting-invariant checks.
9. API and web container builds.
10. Terraform formatting, initialization, and validation.

Before a release candidate:

```bash
pnpm check
pnpm audit --prod --audit-level high
pnpm db:check
BOOTSTRAP_ADMIN_PASSWORD=<seed-password> SMOKE_BASE_URL=http://127.0.0.1:8080 pnpm test:smoke
BOOTSTRAP_ADMIN_PASSWORD=<seed-password> VISUAL_BASE_URL=http://127.0.0.1:8080 pnpm test:visual
```

Financial tests should assert exact decimal strings and rounding policy. Do not replace them with approximate binary floating-point comparisons.

## Production deployment

The reference target is AWS. It creates a two-AZ network, private Fargate and RDS workloads, managed ingress, encrypted state, logs, alarms, and deployment protection. Full instructions, required GitHub environment variables/secrets, first deployment, rollback, and migration rules are in [Deployment Guide](docs/DEPLOYMENT.md).

The deployment workflow is manual and environment-protected:

```text
GitHub Actions -> AWS OIDC -> Terraform plan/apply -> migration task -> service promotion -> health verification
```

Required external setup includes an AWS account, Terraform state bucket, GitHub OIDC role, ACM certificate, DNS, approved alarm destination, and environment protection reviewers.

Do not use `docker compose` as the high-availability production topology. It is intended for local and single-host validation.

## Operations, observability, and recovery

- `/health/live` verifies process liveness.
- `/health/ready` verifies database readiness.
- `/metrics` exposes Node and request latency/error metrics behind a bearer token.
- JSON application logs include request IDs and redact authentication secrets.
- CloudWatch retains API/worker logs for 365 days and web logs for 90 days in production.
- CloudWatch alarms cover ALB 5xx errors, API p95 latency, RDS CPU, and RDS free storage. Configure `ALARM_NOTIFICATION_ARN`; an alarm without a routed human response is not production-ready.
- RDS automated backups retain 35 days in production and deletion protection is enabled.
- Versioned, KMS-encrypted S3 storage is provisioned for document boundaries.
- Portable `pg_dump` and guarded `pg_restore` scripts are available for additional recovery workflows.

Read [Operations Runbook](docs/OPERATIONS-RUNBOOK.md) for deployment verification, incident triage, outbox failures, migration failure handling, backup/restore, reconciliation escalation, and recovery validation.

## Internationalization and accessibility

The UI supports:

- English, Persian, Arabic, Turkish, Russian, Simplified Chinese, French, German, Spanish, and Italian.
- RTL layouts for Persian and Arabic and LTR layouts for all other supported locales.
- Locale-aware number, percent, currency, date, and time formatting.
- Direction-aware icons and layout primitives.
- Keyboard navigation, visible focus states, semantic landmarks, table headers, form labels, live/error states, and skip navigation.
- Responsive desktop and mobile information projections without horizontal page overflow.

Canonical API values and timestamps are locale-independent. Persisted financial decimals are base-10 strings and timestamps are UTC `timestamptz`; localization occurs only at presentation boundaries.

## Repository map

```text
apps/api/src/
  app.ts                    Fastify composition, middleware, health, metrics
  config.ts                 validated runtime configuration
  database/                 connection, migrations, seed, invariant checker
  modules/                  auth, admin, catalog, deposits, ledger, NAV,
                            fees, performance, portal, trading, risk,
                            reconciliation, reports, withdrawals, audit
  shared/                   decimal finance, encryption, errors, HTTP helpers
  worker.ts                 transactional outbox and signed webhook delivery
database/migrations/        append-only ordered PostgreSQL migrations
src/
  api/                      browser API client and response contracts
  auth/                     session provider and login
  components/               application shell and shared UI
  features/                 operator modules, dashboard, portal, approvals
  i18n/                     ten-locale catalog and direction management
  styles/                   design tokens, themes, responsive/RTL behavior
deploy/                     container files, Nginx, backup and restore scripts
deploy/terraform/           AWS infrastructure as code
.github/workflows/          CI and controlled deployment workflows
scripts/                    end-to-end API and browser QA
docs/                       product, financial, UX, API, security, deployment,
                            operations, and production-readiness documentation
```

## Documentation

- [Product Blueprint](docs/PRODUCT-BLUEPRINT.md) — goals, users, information architecture, phased scope, and product decisions.
- [Financial Architecture](docs/FINANCIAL-ARCHITECTURE.md) — ledger, ownership, NAV, valuation, fees, timestamps, performance, and reconciliation.
- [UX and Screen Specification](docs/UX-SCREEN-SPEC.md) — design system, operational interaction patterns, accessibility, responsive behavior, and screen inventory.
- [API Guide](docs/API.md) — API conventions, endpoint groups, authentication, idempotency, approvals, and webhooks.
- [Security](docs/SECURITY.md) — trust boundaries, controls, data protection, secrets, and security operations.
- [Deployment Guide](docs/DEPLOYMENT.md) — AWS prerequisites, variables, release sequence, verification, and rollback.
- [Operations Runbook](docs/OPERATIONS-RUNBOOK.md) — monitoring, incidents, migrations, recovery, and routine controls.
- [Production Readiness](docs/PRODUCTION-READINESS.md) — evidence already present and external gates that must be signed off before real use.

## Release boundaries

The repository implements the core accounting and operations platform and adapter boundaries. It does not ship credentials or contracts for third-party banks, brokers, exchanges, custodians, KYC/sanctions providers, market-data vendors, email/SMS services, or a PDF rendering vendor. These integrations are organization- and jurisdiction-specific and must be selected, contracted, implemented through the existing boundaries, and acceptance-tested with real counterparties.

Likewise, source code cannot provide regulatory authorization, a privacy impact assessment, tax policy, audited financial statements, a penetration-test attestation, capacity evidence for a specific portfolio count, or a recovery-time guarantee. Those are explicit launch gates, not hidden assumptions.

For that reason, “production-ready” in this repository means production-oriented architecture, automated build/deployment, hardened defaults, tested core workflows, and documented operations. Authorization to operate with real money requires the organizational sign-offs listed in [Production Readiness](docs/PRODUCTION-READINESS.md).
