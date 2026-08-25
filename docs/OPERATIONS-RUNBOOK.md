# Madar Operations Runbook

This runbook defines the minimum operational response for the reference deployment. Replace role placeholders, escalation contacts, RTO/RPO, and vendor details with approved organization-specific values before production.

## 1. Ownership and severity

Every production period must have a named incident commander, application responder, database responder, security contact, financial-operations owner, and communications owner.

Suggested severity model:

| Severity | Examples | Initial response target |
|---|---|---|
| SEV-1 | Unauthorized access, cross-tenant exposure, incorrect posted accounting, duplicate/incorrect money movement, unavailable production | Immediate paging |
| SEV-2 | Material workflow blocked, outbox backlog threatening SLA, stale market data blocking NAV, degraded reconciliation | Urgent paging |
| SEV-3 | Limited feature degradation, recoverable integration failure, non-material report issue | Business-hours response |
| SEV-4 | Cosmetic defect or low-risk operational request | Planned work |

Do not infer regulatory notification deadlines from this table. Legal, privacy, and compliance owners must define them for each operating jurisdiction.

## 2. Standard health checks

Public checks:

```bash
curl --fail --show-error https://<domain>/health/live
curl --fail --show-error https://<domain>/health/ready
```

AWS checks:

```bash
aws ecs describe-services --cluster <cluster> --services api worker web
aws elbv2 describe-target-health --target-group-arn <api-target-group-arn>
aws logs tail /ecs/<environment-name>/api --since 30m
aws logs tail /ecs/<environment-name>/worker --since 30m
```

Inspect:

- ECS desired, pending, and running counts;
- service deployment events and rollback status;
- ALB healthy targets, 5xx count, and p95 latency;
- RDS CPU, free storage, connections, failover, and slow queries;
- API structured errors grouped by `requestId` and error code;
- outbox age, claim age, attempts, and last error;
- open critical reconciliation breaks and risk breaches;
- market-price freshness before NAV cutoffs.

## 3. Deployment verification

After every release:

1. Record the Git SHA and task-definition ARNs.
2. Confirm the migration task exit code is zero.
3. Confirm API, worker, and web services are stable.
4. Verify liveness and readiness over public HTTPS.
5. Authenticate with a dedicated synthetic account and test one authorized read.
6. Confirm an unauthorized portfolio and an operator endpoint from a portal identity return `403` or no data.
7. Confirm metrics and logs are arriving.
8. Confirm the outbox is processing.
9. Review alarms for 15 minutes or the organization-approved observation window.

Do not use a privileged human administrator as an automated synthetic user.

## 4. API unavailable or elevated 5xx

1. Acknowledge the alarm and open an incident record.
2. Check ALB target health and ECS service events.
3. Correlate CloudWatch errors by deployment ID and `requestId`.
4. Check RDS availability, connections, CPU, storage, and recent events.
5. Determine whether the issue began with a release, migration, provider outage, or traffic change.
6. If the new tasks are unhealthy and the schema remains backward-compatible, roll services back to last known-good task definitions.
7. If database integrity is uncertain, disable financial mutations at the ingress or application release level while preserving read/evidence access.
8. Verify health and critical workflows after mitigation.

Never resolve a financial integrity incident by editing posted journal rows.

## 5. Database saturation or storage alarm

1. Confirm the metric and rule out a monitoring error.
2. Inspect connection count, long transactions, locks, slow queries, storage growth, and autovacuum health.
3. Stop or throttle non-essential batch work and statement/report generation.
4. Do not terminate a financial transaction without understanding whether the client will safely retry with idempotency.
5. Scale storage or compute through a reviewed Terraform change when required.
6. Run `pnpm db:check` after stability is restored.
7. Record the queries, actors, and data volume that caused the condition.

## 6. Failed migration

The migration task holds a PostgreSQL advisory lock and each migration runs in a transaction.

1. Do not promote new service task definitions.
2. Read the migration task log and identify the failing migration and SQL state.
3. Confirm whether the migration transaction rolled back.
4. Do not edit a migration that appears in `schema_migrations`; checksum validation will reject it.
5. Fix an unapplied migration in the same release branch or add a new forward migration when any environment has applied the prior file.
6. Re-run in staging with a production-representative snapshot and lock-duration monitoring.
7. Resume the deployment only after migration and invariant checks pass.

## 7. Outbox or webhook backlog

Indicators include old unpublished events, increasing `attempt_count`, stale `claimed_at`, and repeated delivery errors.

Owner-level diagnostic query:

```sql
SELECT event_type,
       count(*) AS pending,
       min(occurred_at) AS oldest,
       max(attempt_count) AS max_attempts,
       max(last_error) AS sample_error
FROM outbox_events
WHERE published_at IS NULL
GROUP BY event_type
ORDER BY oldest;
```

Response:

1. Confirm the worker service is running and can reach its configured endpoints.
2. Check endpoint DNS/TLS, hostname allowlist, provider availability, and rate limiting.
3. Disable a failing webhook endpoint if retries are harming service health; preserve the backlog.
4. Scale workers only after confirming the receiving provider can accept additional traffic.
5. Do not mark events published manually. Repair delivery and let the worker persist success evidence.
6. Notify downstream owners that consumers must deduplicate event IDs.

Events with no matching active endpoint are intentionally considered delivered. Integration onboarding must therefore include an event-routing acceptance test.

## 8. Reconciliation or valuation incident

For a material reconciliation break:

1. Freeze dependent settlement, NAV finalization, or withdrawal processing according to policy.
2. Identify internal ledger balance, external statement balance, currency/instrument, timestamp, and source version.
3. Preserve imported evidence and provider responses.
4. Classify the break as timing, mapping, missing transaction, duplicate transaction, price/FX, fee, or unexplained.
5. Resolve through import correction, mapping correction, reversal, or approved adjustment—not direct ledger mutation.
6. Require independent review for material corrections.
7. Re-run reconciliation and attach the result to the incident.

For stale/missing prices or FX:

- do not silently substitute zero or an unapproved price;
- preserve quality status and source evidence;
- block final NAV when a material exception exists;
- route manual overrides through approval with a reason and evidence.

## 9. Suspected security incident

1. Page security and declare the appropriate severity.
2. Preserve CloudTrail, WAF, ALB, ECS, RDS, application, audit, and Secrets Manager evidence.
3. Contain access with the narrowest safe action: revoke sessions/users, disable an integration, restrict ingress, or rotate a specific credential.
4. Avoid broad destructive actions that erase forensic evidence.
5. Determine affected tenants, portfolios, users, records, time window, and financial workflows.
6. Verify immutable journal, NAV, audit, and outbox controls for tampering.
7. Rotate exposed secrets and keys using tested procedures; understand data decryption consequences before rotating encryption keys.
8. Follow approved legal, privacy, regulator, counterparty, and customer notification procedures.
9. Complete a post-incident review with corrective actions and verification owners.

## 10. Backup procedure

RDS automated backups are the primary point-in-time recovery mechanism in the AWS topology. `deploy/backup-postgres.sh` creates an additional portable custom-format dump and SHA-256 sidecar.

Requirements:

- PostgreSQL client tools compatible with server version 17;
- an owner/recovery connection string;
- an encrypted backup directory with adequate capacity;
- retention and off-site replication approved by policy.

```bash
export DATABASE_ADMIN_URL='postgresql://<recovery-user>:<password>@<host>:5432/madar?sslmode=require'
export BACKUP_DIRECTORY='/approved/encrypted/madar-backups'
export BACKUP_RETENTION_DAYS='30'
./deploy/backup-postgres.sh
```

The script uses restrictive file permissions, `pg_dump --format=custom`, SHA-256 evidence, and deletes only matching dumps older than the configured retention inside the explicit backup directory.

Validate each backup by checking the sidecar, listing archive contents, and restoring into an isolated environment. A successful `pg_dump` command alone does not prove recoverability.

## 11. Restore exercise

`deploy/restore-postgres.sh` is destructive to the target database because it uses `pg_restore --clean --if-exists`. It requires an explicit confirmation string.

Always restore into a newly created isolated recovery database or environment first:

```bash
export DATABASE_ADMIN_URL='postgresql://<recovery-user>:<password>@<isolated-host>:5432/madar_restore_test?sslmode=require'
export RESTORE_FILE='/approved/encrypted/madar-backups/madar-<timestamp>.dump'
export CONFIRM_RESTORE='restore-madar'
./deploy/restore-postgres.sh
```

After restore:

1. Verify the checksum and restore exit code.
2. Run the application migrations; they should be no-ops or apply approved forward migrations.
3. Run `pnpm db:check` against the restored database.
4. Compare organization, user, journal, ledger-entry, NAV, cash-movement, audit-event, and outbox counts to the source backup manifest.
5. Verify recent posted journal hashes/evidence and final NAV calculation hashes.
6. Start isolated API/worker tasks and execute read-only smoke tests.
7. Record achieved restore time and recovery point.
8. Destroy the isolated recovery environment only after evidence has been reviewed and retained according to policy.

Production recovery requires incident commander, database owner, security, and financial-operations approval. Never point the restore script at production as an exploratory test.

## 12. Accounting integrity check

Run after restore, database incident, data repair, and before a high-risk release:

```bash
DATABASE_ADMIN_URL='<owner-connection>' \
DATABASE_URL='<application-connection>' \
PASSWORD_PEPPER='<configured-value>' \
DATA_ENCRYPTION_KEY='<configured-value>' \
METRICS_BEARER_TOKEN='<configured-value>' \
pnpm db:check
```

The checker fails on unbalanced posted journals, cross-organization ledger relationships, invalid NAV formulas, incomplete finalization evidence, negative units, or cash-movement ownership mismatches. Investigate failures as potential accounting incidents; do not “fix” the checker to match unexplained data.

## 13. Routine operational controls

Daily:

- review critical alarms, reconciliation breaks, risk breaches, stale prices, pending approvals, settlement deadlines, and outbox age;
- confirm backup completion and monitoring freshness;
- review privileged/security events.

Weekly:

- review failed/retried integrations, storage and connection trends, WAF/rate-limit activity, inactive accounts, and access exceptions;
- sample approval and reversal evidence.

Monthly or policy-defined:

- review user roles and portfolio scope;
- test a backup checksum and scheduled restore sample;
- review secret/key age, dependency findings, image findings, and outstanding security risks;
- reconcile retention settings with legal policy;
- review capacity against forecast and load evidence.

Quarterly or after material architecture change:

- perform a witnessed disaster-recovery exercise;
- test region/AZ and provider outage procedures;
- review the threat model, runbook contacts, RTO/RPO, and production-readiness sign-offs.
