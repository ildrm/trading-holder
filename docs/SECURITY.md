# Madar Security Guide

This document defines the implemented security model and the operating requirements that surround it. It should be reviewed whenever authentication, authorization, financial workflows, cryptography, integrations, infrastructure, or data retention changes.

## 1. Security objectives

Madar is designed to protect:

- tenant and portfolio confidentiality;
- investor personal and bank information;
- the integrity and completeness of accounting records;
- the authenticity of approvals and operator actions;
- application and database availability;
- evidence required for incident response, reconciliation, and audit.

The principal failure modes are cross-tenant disclosure, unauthorized money movement, silent modification of financial history, compromised credentials, forged integration messages, leaked secrets, and recovery without validated accounting integrity.

## 2. Trust boundaries

1. The public browser reaches only the HTTPS load balancer.
2. WAF and ALB terminate public ingress and forward to private ECS tasks.
3. Nginx serves immutable web assets and proxies API requests.
4. The API authenticates the user, validates CSRF and capabilities, and opens a scoped database transaction.
5. PostgreSQL independently enforces organization and portfolio RLS.
6. The migration task alone receives owner credentials.
7. The outbox worker initiates HTTPS calls only to configured allowlisted hosts.
8. RDS and application tasks are not publicly addressable.

## 3. Authentication controls

- Passwords are hashed with scrypt and a separate environment pepper.
- Login for an unknown account still verifies a dummy hash to reduce timing-based enumeration.
- Five failed attempts lock the account for 15 minutes.
- Optional TOTP MFA secrets are encrypted at rest with AES-256-GCM.
- Sessions use high-entropy opaque tokens. Only token hashes are stored.
- Session cookies are `HttpOnly`, `SameSite=Strict`, path-scoped to `/`, and `Secure` in production.
- Sessions have absolute and sliding idle expiration and can be revoked by logout or password change.
- Mutating requests require a session-specific CSRF token in `X-CSRF-Token`.
- Browser requests are limited to the exact configured credentialed CORS origin.

Production policy should require MFA for administrators, financial approvers, and support users with PII access. The application supports MFA, but organization-level enforcement and enrollment governance must be configured before launch.

## 4. Authorization and isolation

Authorization has three layers:

1. Route capability, such as `ledger.post`, `withdrawal.approve`, or `portal.read`.
2. Authenticated portfolio scope from active memberships.
3. PostgreSQL RLS using transaction-local `app.organization_id`, `app.actor_id`, and `app.portfolio_scope` settings.

RLS is enabled and forced on tenant tables. The application role has no superuser, database-creation, role-creation, or inheritance privilege. It cannot bypass RLS. The owner credential is not supplied to the API or worker.

Investor portal access additionally requires an active explicit user-to-investor mapping. Tenant membership alone does not grant access to investor records.

Maker-checker policies reject self-approval for protected financial operations. Optimistic versions prevent a checker from approving evidence that changed after review.

## 5. Financial integrity controls

- PostgreSQL triggers reject update or deletion of posted journals.
- Entries belonging to a posted journal are immutable.
- Journal posting checks at least two entries and debit/credit equality by currency.
- Final NAV snapshots are immutable.
- Audit events are append-only.
- Financial corrections use reversals or compensating entries.
- Decimal values use `numeric(38,18)` and Decimal.js; binary floating point is excluded from persisted calculations.
- State transitions execute inside database transactions with row locks where concurrency matters.
- Sensitive commands record actor, object/version, source, correlation ID, time, reason, and before/after evidence where applicable.
- `pnpm db:check` directly verifies accounting and relationship invariants.

Database owner access can bypass ordinary application controls and must therefore be limited to controlled migration and recovery roles with audited, time-bound access.

## 6. Data protection

- Bank account identifiers and TOTP secrets are encrypted with AES-256-GCM and authenticated associated metadata supplied by the crypto helper.
- TLS is required at public ingress and forced by the RDS parameter group in the AWS topology.
- RDS, ECR, Secrets Manager, and document S3 data use encryption at rest; application resources use a rotating KMS key where configured.
- S3 public access is blocked and versioning is enabled.
- Log redaction covers authorization, cookies, passwords, MFA codes, and account identifiers.
- API errors avoid SQL, stack, and secret disclosure.
- IP and user-agent evidence is hashed before session/audit storage.

The deploying organization must define data classification, legal basis, retention, residency, subject-rights handling, and secure deletion. S3 lifecycle and log retention defaults are technical baselines, not a complete privacy policy.

## 7. Secrets and key management

Production secrets are generated and stored in AWS Secrets Manager. Terraform state also contains generated secret material and must use an encrypted, access-controlled S3 backend with locking, access logging, versioning, and narrowly scoped operator access.

Required practices:

- Never store `.env`, dumps, state files, access keys, or recovery codes in Git.
- Use GitHub OIDC instead of long-lived AWS credentials.
- Separate production and staging state, secrets, roles, databases, and domains.
- Route secret access and KMS use to the organization's security logging platform.
- Test password-pepper and data-encryption-key rotation before scheduling either rotation.
- Treat loss of an encryption key as data loss and suspected exposure as an incident.
- Revoke sessions and rotate affected secrets after credential compromise.

## 8. Network and application hardening

- Public traffic is HTTPS-only; HTTP redirects to HTTPS.
- The ALB drops invalid headers and uses a TLS 1.2/1.3 security policy.
- AWS WAF enables common and known-bad-input managed rules plus an IP rate rule.
- API rate limiting is applied again at the application layer.
- Request bodies are limited to 1 MiB and request execution to 30 seconds.
- ECS and Compose containers run as non-root, use read-only roots, drop Linux capabilities, and enable `no-new-privileges`.
- Only the ALB security group can reach application ports; only ECS can reach PostgreSQL.
- Webhooks require HTTPS and exact allowlisted hostnames to reduce SSRF risk.

Before production, tune WAF and application rate limits with representative load tests. Add organization-specific controls for corporate VPN, private administration endpoints, or IP restrictions if required by policy.

## 9. Integration authenticity

Outbound webhooks include an event ID, timestamp, correlation ID, and HMAC-SHA256 signature. Delivery attempts and bounded response evidence are persisted. Consumers must validate the exact request bytes, reject stale timestamps, and deduplicate event IDs.

Inbound bank, broker, custody, exchange, KYC, or market-data adapters must add provider-specific controls before launch:

- signed callbacks or mutually authenticated TLS;
- nonce/event replay prevention;
- account/provider allowlists;
- schema validation and amount limits;
- evidence retention;
- reconciliation against authoritative statements;
- circuit breakers and dead-letter handling;
- vendor key rotation and outage procedures.

## 10. Logging, monitoring, and response

Application logs are structured, include request IDs, and distinguish rejected requests from internal failures. Prometheus metrics expose request latency and error counts behind a bearer token. CloudWatch alarms cover public 5xx errors, API p95 latency, database CPU, and database free storage.

Production requires:

- a tested alarm destination and named 24/7 responder;
- centralized, access-controlled log search;
- alerts for repeated login failures, privileged changes, RLS/permission anomalies, WAF blocks, secret access, and outbox exhaustion;
- an incident classification and evidence-preservation process;
- defined regulatory and customer notification paths.

Follow [Operations Runbook](OPERATIONS-RUNBOOK.md) during an incident.

## 11. Secure development requirements

Every change must preserve these gates:

- frozen dependency installation;
- production dependency vulnerability audit;
- lint and strict type checks;
- unit, component, financial, API smoke, and database invariant tests;
- container builds;
- Terraform formatting and validation;
- migration checksum validation.

Security-sensitive changes require a threat review and tests for unauthorized, cross-tenant, stale-version, replay, malformed-input, and self-approval cases. Never weaken a database trigger or RLS policy only to simplify an API operation.

## 12. Vulnerability reporting and production sign-off

This repository does not define a public disclosure mailbox. The deploying organization must publish a security contact, severity model, response targets, and coordinated-disclosure process.

Before real-money launch, obtain an independent penetration test that covers the deployed environment, tenant isolation, authentication/MFA, CSRF, IDOR, financial workflow abuse, webhook SSRF/signature behavior, cloud IAM, secret access, and recovery paths. Track every finding to verified closure or formally accepted residual risk.
