# Madar Production Readiness

## 1. Current decision

**Status: deployable release candidate; not yet authorized for real-money production.**

The repository contains an end-to-end full-stack implementation of the core financial platform, hardened deployment artifacts, automated checks, and operating documentation. A production authorization still requires organization- and environment-specific evidence that cannot be created inside this source repository.

This distinction is intentional. Passing software tests is necessary, but it does not establish regulatory permission, vendor correctness, operational staffing, capacity, security attestation, or recoverability for a particular business.

## 2. Repository evidence

| Control area | Implemented evidence |
|---|---|
| Authentication | Scrypt passwords, lockout, opaque sessions, expiry, revocation, CSRF, optional TOTP MFA |
| Authorization | Capability checks, explicit portal mapping, portfolio scope, forced PostgreSQL RLS |
| Accounting | Double-entry validation, immutable posted journals/entries, reversals, decimal-safe math |
| Valuation | Versioned NAV runs, price/FX evidence, quality exceptions, hashes, immutable final NAV |
| Money movement | Deposit, subscription, withdrawal, receipt, approval, application/settlement state machines |
| Segregation of duties | Maker-checker checks, multi-stage approval, version conflict detection |
| Auditability | Append-only audit events, correlation IDs, before/after evidence, outbox evidence |
| Delivery | Immutable images, CI, migration-first deployment, ECS rollback, health verification |
| Infrastructure | Private ECS/RDS, TLS ALB, WAF, KMS, Secrets Manager, encrypted backups/storage, alarms |
| Recovery | RDS backup settings, portable backup/restore scripts, invariant checker, runbook |
| Quality | Lint, types, unit/component coverage, production builds, API smoke, browser QA, DB invariants |
| Localization | Ten locales, RTL/LTR, localized formatting, responsive desktop/mobile interface |

## 3. Mandatory launch gates

Every item below requires an owner, dated evidence link, reviewer, and explicit pass or risk acceptance.

### Product and financial controls

- [ ] The legal fund/account structure and pooled, segregated, or hybrid accounting policies are approved.
- [ ] Chart of accounts, currencies, decimal scales, rounding, cutoff, settlement, valuation, and calendar rules match the operating entity.
- [ ] NAV, subscription, redemption, management fee, performance fee, HWM, realized/unrealized P&L, TWR, and MWR results are independently reconciled against approved test cases.
- [ ] Opening balances and migration from any predecessor system are dual-controlled and reconciled.
- [ ] Statement content, disclosures, tax treatment, and financial-reporting policy are approved.
- [ ] Materiality thresholds and manual adjustment/override policies are documented.

### Regulation, compliance, and privacy

- [ ] Counsel confirms licenses, registrations, investor eligibility, custody, trading, reporting, sanctions, AML/KYC, and record-keeping obligations for every jurisdiction.
- [ ] A compliance owner approves KYC, sanctions, source-of-funds, transaction-monitoring, and escalation procedures.
- [ ] Privacy impact assessment, processing records, notices, consent/legal basis, retention, residency, data-subject rights, and breach notification are approved.
- [ ] Regulatory and auditor access/reporting requirements are mapped to capabilities and evidence retention.
- [ ] Terms of service, risk disclosures, complaints process, and support obligations are approved.

### Real integrations

- [ ] Contracted market-data and FX providers are implemented with source priority, timestamps, staleness, corrections, and licensing controls.
- [ ] Bank, broker, exchange, custodian, and wallet adapters are implemented with signed/mTLS authentication, replay protection, idempotency, limits, evidence, outage behavior, and reconciliation.
- [ ] KYC/sanctions provider callbacks and case handling are acceptance-tested.
- [ ] Object storage and PDF/report rendering are connected, malware-scanned where needed, access-controlled, and retention-tested.
- [ ] Email/SMS/push delivery, templates, opt-out rules, bounce handling, and sensitive-data policy are approved.
- [ ] Every webhook consumer verifies signatures/timestamps and deduplicates event IDs.

The repository supplies data models, workflow controls, statement records, external-account records, integration configuration, and signed outbound webhooks. Provider-specific adapters and vendor credentials are deliberately not embedded.

### Security

- [ ] Independent penetration test of the deployed environment is complete and findings are closed or formally accepted.
- [ ] Threat model covers tenant escape, IDOR, approval abuse, duplicate money movement, session theft, CSRF, webhook SSRF/replay, cloud IAM, secrets, and owner-role database access.
- [ ] MFA is mandatory for privileged and financial-approval roles, with recovery and offboarding controls.
- [ ] Production access uses SSO or an approved workforce identity policy if required by the organization.
- [ ] Secrets, KMS, Terraform state, CloudTrail, break-glass access, rotation, and recovery procedures pass review.
- [ ] Dependency and container findings meet the organization's severity SLA.
- [ ] A vulnerability disclosure contact and response process are published.

### Reliability, performance, and recovery

- [ ] Expected investor, portfolio, instrument, transaction, journal, price, and concurrent-user volumes are documented.
- [ ] Load, stress, soak, and concurrency tests meet approved latency/error SLOs with database and connection headroom.
- [ ] RTO and RPO are approved by business, financial operations, compliance, and technology owners.
- [ ] A witnessed restore from an encrypted backup succeeds in an isolated environment and passes accounting invariants.
- [ ] RDS failover, ECS rollback, provider outage, webhook backlog, stale price, and reconciliation-break exercises are completed.
- [ ] Capacity, quotas, budgets, cost alarms, and scaling limits are approved.

### Operations

- [ ] Production and staging use separate accounts/state/secrets/data/integrations.
- [ ] CloudWatch alarms route to a tested 24/7 responder; escalation contacts and incident roles are current.
- [ ] Dashboards cover availability, latency, errors, database capacity, failed authentication, privileged changes, outbox age, stale prices, risk, and reconciliation.
- [ ] Daily, weekly, monthly, and quarterly control procedures in the operations runbook have named owners.
- [ ] Release, rollback, migration, incident, reconciliation, correction, and communications runbooks have been rehearsed.
- [ ] Support, investor service, audit, and change-management processes are staffed.

### Deployment evidence

- [ ] Terraform initializes and validates using the approved provider registry and lock file.
- [ ] A reviewed Terraform plan succeeds in the target AWS account and region.
- [ ] Certificate, DNS, OIDC role, remote state, KMS, Secrets Manager, RDS, ECS, WAF, alarms, and backups are verified in staging.
- [ ] The migration-first workflow is exercised, including a deliberately failed migration and an unhealthy service rollback.
- [ ] Production environment protection requires independent reviewers.
- [ ] The released Git SHA, images, task definitions, migrations, and verification results are recorded.

## 4. Release acceptance evidence

Attach or link the following to each release candidate:

```text
Commit SHA:
API image digest:
Web image digest:
API/worker/web task-definition ARNs:
Applied migrations and checksums:
CI run:
Dependency/container scan:
Terraform plan:
API smoke result:
Database invariant result:
Browser/RTL/LTR result:
Load-test result:
Penetration-test status:
Backup ID and restore-exercise result:
Known exceptions and expiry dates:
Approvers and timestamp:
```

## 5. Go/no-go rule

A production launch is a **no-go** if any of these conditions is true:

- financial calculations or opening balances are not independently reconciled;
- tenant isolation, maker-checker, idempotency, or immutable-ledger tests fail;
- a critical/high security finding is open without formally approved exceptional risk treatment;
- alarm routing or incident ownership is missing;
- no successful restore exercise exists within the approved recency window;
- real counterparties or market data have not passed end-to-end acceptance tests;
- required legal, regulatory, privacy, compliance, finance, security, operations, and product owners have not signed off.

## 6. Residual boundaries after launch

Even after sign-off, production readiness is temporary evidence, not a permanent property. Reassess after material changes to accounting rules, instruments, jurisdictions, integrations, identity, encryption, infrastructure, data volume, or availability objectives. Monitor actual results and reconcile external truth continuously.
