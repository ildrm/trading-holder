# Madar Deployment Guide

This guide covers the reference AWS production topology and the GitHub Actions release process. It assumes familiarity with AWS IAM, DNS, TLS certificates, Terraform state, ECS, and PostgreSQL operations.

## 1. Reference topology

Terraform provisions:

- one VPC across two availability zones;
- two public subnets for the ALB and NAT gateways;
- two private subnets for ECS Fargate and RDS;
- separate ALB, ECS, and database security groups;
- an HTTPS ALB, HTTP redirect, Route 53 alias when configured, and AWS WAF;
- immutable, scan-on-push API and web ECR repositories;
- API, web, worker, and one-off migration ECS task definitions;
- ECS services with health checks, deployment circuit breakers, rollback, and API autoscaling;
- PostgreSQL 17 RDS with encryption, automated backups, logs, and production deletion protection;
- KMS, Secrets Manager, versioned/private document S3 storage, CloudWatch logs, and alarms.

Production RDS is Multi-AZ. Application and database workloads do not receive public IP addresses.

## 2. External prerequisites

Create these resources before the first deployment:

1. An AWS account with service quotas suitable for two NAT gateways, an ALB, ECS Fargate, RDS, WAF, ECR, KMS, Secrets Manager, S3, and CloudWatch.
2. An S3 Terraform-state bucket with versioning, encryption, public access blocked, access logging, and lifecycle/retention policy.
3. A GitHub OIDC provider and a narrowly scoped deploy role trusted only by the intended repository and protected environments.
4. An ACM certificate in the deployment region for the application domain.
5. DNS authority for the application domain, optionally represented by a Route 53 hosted-zone ID.
6. An SNS topic or equivalent CloudWatch alarm action with confirmed subscriptions.
7. GitHub environments named `staging` and `production`, with required reviewers for production.

Confirm that the configured PostgreSQL engine version is available in the selected AWS region before applying. Change the pinned version through a reviewed infrastructure change if the region does not offer it.

## 3. GitHub environment configuration

Set these environment variables:

| Variable | Required | Meaning |
|---|---:|---|
| `AWS_REGION` | Yes | AWS region, for example `eu-central-1` |
| `DOMAIN_NAME` | Yes | Public application hostname |
| `ROUTE53_ZONE_ID` | No | Hosted zone for an automatically managed alias |
| `WEBHOOK_ALLOWED_HOSTS` | No | Comma-separated exact outbound webhook hostnames |
| `ALARM_NOTIFICATION_ARN` | Production | SNS or compatible alarm action ARN |

Set these encrypted environment secrets:

| Secret | Meaning |
|---|---|
| `AWS_DEPLOY_ROLE_ARN` | OIDC-assumable deployment role |
| `TF_STATE_BUCKET` | Pre-created Terraform state bucket |
| `CERTIFICATE_ARN` | ACM certificate for `DOMAIN_NAME` |

The workflow does not use static AWS access keys.

The deploy role needs only the operations represented by `deploy/terraform`, ECR image push, ECS task execution/service update, and access to the selected state prefix. Restrict its trust condition to the repository and environment claims.

## 4. State security

Terraform generates database passwords, the password pepper, the application encryption key, and the metrics token. Those values are copied to Secrets Manager, but they also exist in Terraform state.

The state bucket is therefore a secrets boundary. Require:

- server-side encryption with a controlled KMS key;
- versioning and object lock when organizational policy requires it;
- no public access;
- least-privilege state-prefix permissions;
- CloudTrail data events or equivalent access auditing;
- lockfile support to prevent concurrent applies;
- tested state recovery.

Never download production state to a developer workstation unless a controlled recovery procedure explicitly requires it.

## 5. Local Terraform validation

```bash
cd deploy/terraform
terraform fmt -check -recursive
terraform init -backend=false
terraform validate
```

Provider initialization requires access to `registry.terraform.io`. CI repeats these checks on every pull request.

For an operator-generated plan, initialize the real backend and provide reviewed variable values:

```bash
terraform init \
  -backend-config="bucket=<state-bucket>" \
  -backend-config="key=madar/staging/terraform.tfstate" \
  -backend-config="region=<aws-region>"

terraform plan \
  -var="environment=staging" \
  -var="domain_name=<staging-domain>" \
  -var="certificate_arn=<certificate-arn>" \
  -var="api_image=<immutable-api-image>" \
  -var="web_image=<immutable-web-image>"
```

Do not apply from a workstation for routine releases. Use the protected workflow so the artifact identity, approvals, migration, service rollout, and health evidence are captured together.

## 6. First deployment

1. Merge a commit that passes CI.
2. Open the `Deploy` GitHub Actions workflow.
3. Select `staging`.
4. Review and approve the environment deployment.
5. Wait for the repository bootstrap, image push, Terraform plan/apply, migration task, service promotion, ECS stabilization, and readiness check.
6. Verify DNS, certificate chain, `/health/live`, `/health/ready`, login, one read-only domain route, metrics collection, log delivery, and alarm routing.
7. Run staging smoke, tenant-isolation, financial-invariant, and recovery tests.
8. Promote the same reviewed commit to `production` through the protected production environment.

The initial targeted Terraform apply creates only ECR repositories so the workflow can push real immutable images. The subsequent full plan creates services using those images.

## 7. Release sequence and migration safety

The workflow uses the following order:

```text
checkout
  -> assume AWS role with OIDC
  -> format/init/validate Terraform
  -> ensure ECR repositories
  -> build and push <repository>:<git-sha>
  -> Terraform plan and apply infrastructure/task definitions
  -> run migration task and require exit code 0
  -> update services to the exact new task-definition ARNs
  -> wait for API, worker, and web stability
  -> verify HTTPS readiness
```

Terraform ignores task-definition drift on the three long-running services. This is deliberate: registering a task definition must not deploy application code before its migration succeeds. The workflow is the release authority that promotes task definitions after migration.

Migration rules:

- Never edit an applied migration; the migrator verifies SHA-256 checksums.
- Add a new numerically ordered SQL file.
- Use backward-compatible expand/contract changes.
- Avoid long table locks and unbounded data rewrites in a release migration.
- Run expensive backfills as separately monitored, restartable jobs.
- Preserve old columns and behavior until all old tasks are drained.
- Never implement rollback by deleting financial data or reversing a schema migration blindly.

## 8. Verification after deployment

At minimum verify:

```bash
curl --fail --show-error https://<domain>/health/live
curl --fail --show-error https://<domain>/health/ready
```

Then confirm:

- all ECS services are stable and use the task definitions from the release;
- target groups contain only healthy targets;
- the migration task stopped with exit code zero;
- no new API/worker error burst is present in CloudWatch;
- ALB 5xx and latency alarms are normal;
- RDS CPU, storage, and connection levels are normal;
- authenticated login and CSRF-protected mutation behavior work;
- tenant/portfolio isolation and accounting invariant checks pass in a non-destructive verification context;
- the outbox is processing and webhook errors are bounded;
- dashboard and investor portal render in RTL, LTR, desktop, and mobile smoke paths.

Record the Git SHA, task-definition ARNs, migration list, verification result, reviewer, time, and any accepted exception in the release record.

## 9. Rollback

ECS circuit breakers automatically roll back a deployment that cannot become healthy. For a manual application rollback:

1. Stop new deployments and assess whether the applied migration is backward-compatible.
2. Identify the last known-good API, worker, and web task-definition ARNs.
3. Update each ECS service to the compatible prior task definition.
4. Wait for services to stabilize and verify health and financial read paths.
5. Preserve logs, task events, request IDs, and migration evidence.

Do not roll back a database migration automatically. If a migration changed data or removed compatibility, follow an approved forward-fix or recovery plan with database and accounting owners.

## 10. Production sizing and scaling

Defaults are a starting point, not a capacity claim:

- API: 0.5 vCPU, 1 GiB, two tasks, CPU target tracking up to eight tasks.
- Web: 0.25 vCPU, 0.5 GiB, two tasks.
- Worker: 0.25 vCPU, 0.5 GiB, one task.
- RDS: `db.t4g.medium`, 100 GiB gp3 with autoscaling to 1 TiB.
- API database pool: 20 connections per task.

Size from measured workload. Load tests must cover login/session writes, dashboard reads, NAV calculation, ledger posting, deposit/withdrawal concurrency, statement queries, outbox backlog recovery, and failover. Ensure maximum pool demand stays below RDS connection capacity with operational headroom.

## 11. Environment separation

Production and staging must use separate:

- Terraform state keys and preferably separate AWS accounts;
- VPCs, RDS instances, secrets, KMS keys, buckets, domains, certificates, and alarm channels;
- integration credentials and counterparty sandbox/production accounts;
- operator memberships and data.

Never copy unredacted production investor data into staging or development.
