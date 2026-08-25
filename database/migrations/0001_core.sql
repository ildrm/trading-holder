CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE SCHEMA IF NOT EXISTS app;

CREATE OR REPLACE FUNCTION app.current_organization_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT nullif(current_setting('app.organization_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.current_actor_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT nullif(current_setting('app.actor_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug citext NOT NULL UNIQUE,
  base_currency varchar(3) NOT NULL DEFAULT 'USD' CHECK (base_currency ~ '^[A-Z]{3}$'),
  timezone text NOT NULL DEFAULT 'UTC',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER organizations_touch_updated_at
BEFORE UPDATE ON organizations
FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  email citext NOT NULL,
  display_name text NOT NULL,
  password_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'locked', 'disabled')),
  locale varchar(10) NOT NULL DEFAULT 'en',
  timezone text NOT NULL DEFAULT 'UTC',
  mfa_enabled boolean NOT NULL DEFAULT false,
  mfa_secret_ciphertext text,
  failed_login_count integer NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  locked_until timestamptz,
  last_login_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, email)
);

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  code text NOT NULL,
  name text NOT NULL,
  is_system boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code, version)
);

CREATE TABLE role_capabilities (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  capability text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (role_id, capability)
);

CREATE TABLE memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  user_id uuid NOT NULL REFERENCES users(id),
  role_id uuid NOT NULL REFERENCES roles(id),
  portfolio_scope uuid[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id, role_id)
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash char(64) NOT NULL UNIQUE,
  csrf_token_hash char(64) NOT NULL,
  ip_hash char(64),
  user_agent_hash char(64),
  expires_at timestamptz NOT NULL,
  idle_expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE idempotency_keys (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  key text NOT NULL,
  command text NOT NULL,
  request_hash char(64) NOT NULL,
  response_status integer,
  response_body jsonb,
  locked_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, key)
);

CREATE TABLE portfolios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  code text NOT NULL,
  name text NOT NULL,
  strategy text NOT NULL,
  accounting_model text NOT NULL CHECK (accounting_model IN ('pooled', 'segregated', 'hybrid')),
  base_currency varchar(3) NOT NULL CHECK (base_currency ~ '^[A-Z]{3}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'closing', 'closed')),
  nav_frequency text NOT NULL DEFAULT 'daily' CHECK (nav_frequency IN ('daily', 'weekly', 'monthly', 'on_demand')),
  cutoff_time time NOT NULL DEFAULT '16:00:00',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);

CREATE TABLE investors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  reference text NOT NULL,
  display_name text NOT NULL,
  legal_name text NOT NULL,
  investor_type text NOT NULL CHECK (investor_type IN ('individual', 'company', 'trust', 'fund', 'other')),
  country_code varchar(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  email citext,
  kyc_status text NOT NULL DEFAULT 'pending' CHECK (kyc_status IN ('pending', 'in_review', 'verified', 'expired', 'rejected')),
  screening_status text NOT NULL DEFAULT 'pending' CHECK (screening_status IN ('pending', 'clear', 'review', 'blocked')),
  risk_rating text NOT NULL DEFAULT 'standard' CHECK (risk_rating IN ('low', 'standard', 'high', 'prohibited')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'restricted', 'closed')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, reference)
);

CREATE TABLE investor_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  investor_id uuid NOT NULL REFERENCES investors(id),
  portfolio_id uuid NOT NULL REFERENCES portfolios(id),
  reference text NOT NULL,
  accounting_model text NOT NULL CHECK (accounting_model IN ('pooled', 'segregated')),
  series_code text,
  base_currency varchar(3) NOT NULL CHECK (base_currency ~ '^[A-Z]{3}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active', 'restricted', 'closed')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, reference),
  UNIQUE (investor_id, portfolio_id, series_code)
);

CREATE TABLE bank_destinations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  investor_id uuid NOT NULL REFERENCES investors(id),
  label text NOT NULL,
  account_holder text NOT NULL,
  account_identifier_ciphertext text NOT NULL,
  bank_name text NOT NULL,
  country_code varchar(2) NOT NULL,
  currency varchar(3) NOT NULL,
  verification_status text NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'verified', 'rejected', 'expired')),
  verified_at timestamptz,
  verified_by uuid,
  created_by uuid NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (investor_id, label, version)
);

CREATE TABLE unit_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  investor_account_id uuid NOT NULL REFERENCES investor_accounts(id),
  portfolio_id uuid NOT NULL REFERENCES portfolios(id),
  series_code text,
  issued_at timestamptz NOT NULL,
  nav_snapshot_id uuid,
  original_units numeric(38,18) NOT NULL CHECK (original_units > 0),
  current_units numeric(38,18) NOT NULL CHECK (current_units >= 0),
  issue_nav_per_unit numeric(38,18) NOT NULL CHECK (issue_nav_per_unit > 0),
  high_water_mark_per_unit numeric(38,18) NOT NULL CHECK (high_water_mark_per_unit >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'redeemed')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE unit_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  investor_account_id uuid NOT NULL REFERENCES investor_accounts(id),
  portfolio_id uuid NOT NULL REFERENCES portfolios(id),
  unit_lot_id uuid REFERENCES unit_lots(id),
  cash_movement_id uuid,
  movement_type text NOT NULL CHECK (movement_type IN ('issue', 'redeem', 'transfer_in', 'transfer_out', 'adjustment')),
  units numeric(38,18) NOT NULL CHECK (units <> 0),
  nav_per_unit numeric(38,18) NOT NULL CHECK (nav_per_unit > 0),
  effective_at timestamptz NOT NULL,
  journal_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE instruments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  symbol text NOT NULL,
  name text NOT NULL,
  asset_class text NOT NULL,
  quote_currency varchar(3) NOT NULL,
  quantity_scale smallint NOT NULL DEFAULT 8 CHECK (quantity_scale BETWEEN 0 AND 18),
  price_scale smallint NOT NULL DEFAULT 8 CHECK (price_scale BETWEEN 0 AND 18),
  contract_multiplier numeric(38,18) NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, symbol)
);

CREATE TABLE external_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  portfolio_id uuid REFERENCES portfolios(id),
  account_type text NOT NULL CHECK (account_type IN ('bank', 'broker', 'custody', 'exchange', 'wallet')),
  provider text NOT NULL,
  external_reference text NOT NULL,
  display_name text NOT NULL,
  currency varchar(3),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, provider, external_reference)
);

CREATE TABLE ledger_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  portfolio_id uuid REFERENCES portfolios(id),
  code text NOT NULL,
  name text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'income', 'expense', 'suspense')),
  currency varchar(3),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (organization_id, portfolio_id, code)
);

CREATE TABLE journals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  portfolio_id uuid REFERENCES portfolios(id),
  reference text NOT NULL,
  journal_type text NOT NULL,
  source_module text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'posted', 'rejected')),
  description text NOT NULL,
  occurred_at timestamptz NOT NULL,
  effective_at timestamptz NOT NULL,
  posted_at timestamptz,
  posted_by uuid,
  created_by uuid NOT NULL,
  reverses_journal_id uuid REFERENCES journals(id),
  external_reference text,
  idempotency_key text,
  calculation_version text,
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, reference),
  UNIQUE NULLS NOT DISTINCT (organization_id, source_module, external_reference)
);

CREATE TABLE ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  journal_id uuid NOT NULL REFERENCES journals(id),
  line_no integer NOT NULL CHECK (line_no > 0),
  ledger_account_id uuid NOT NULL REFERENCES ledger_accounts(id),
  investor_account_id uuid REFERENCES investor_accounts(id),
  instrument_id uuid REFERENCES instruments(id),
  debit numeric(38,18) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(38,18) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  currency varchar(3) NOT NULL,
  base_amount numeric(38,18),
  fx_observation_id uuid,
  memo text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0)),
  UNIQUE (journal_id, line_no)
);

CREATE TABLE price_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  instrument_id uuid NOT NULL REFERENCES instruments(id),
  value numeric(38,18) NOT NULL CHECK (value >= 0),
  currency varchar(3) NOT NULL,
  price_type text NOT NULL CHECK (price_type IN ('close', 'last', 'bid', 'ask', 'mid', 'mark', 'manual')),
  source text NOT NULL,
  provider_reference text,
  observed_at timestamptz NOT NULL,
  as_of timestamptz NOT NULL,
  quality_status text NOT NULL DEFAULT 'fresh' CHECK (quality_status IN ('fresh', 'stale', 'invalid', 'overridden')),
  approval_status text NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  override_reason text,
  expires_at timestamptz,
  evidence_hash char(64),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (organization_id, source, provider_reference)
);

CREATE TABLE fx_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  base_currency varchar(3) NOT NULL,
  quote_currency varchar(3) NOT NULL,
  rate numeric(38,18) NOT NULL CHECK (rate > 0),
  source text NOT NULL,
  provider_reference text,
  observed_at timestamptz NOT NULL,
  as_of timestamptz NOT NULL,
  quality_status text NOT NULL DEFAULT 'fresh' CHECK (quality_status IN ('fresh', 'stale', 'invalid', 'overridden')),
  approval_status text NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  override_reason text,
  expires_at timestamptz,
  evidence_hash char(64),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (base_currency <> quote_currency),
  UNIQUE NULLS NOT DISTINCT (organization_id, source, provider_reference)
);

ALTER TABLE ledger_entries
  ADD CONSTRAINT ledger_entries_fx_observation_fk
  FOREIGN KEY (fx_observation_id) REFERENCES fx_observations(id);

CREATE TABLE nav_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  portfolio_id uuid NOT NULL REFERENCES portfolios(id),
  valuation_at timestamptz NOT NULL,
  nav_date date NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'calculating', 'review', 'pending_approval', 'finalized', 'failed', 'superseded')),
  input_version text NOT NULL,
  policy_version text NOT NULL,
  exception_count integer NOT NULL DEFAULT 0 CHECK (exception_count >= 0),
  material_exception_count integer NOT NULL DEFAULT 0 CHECK (material_exception_count >= 0),
  initiated_by uuid NOT NULL,
  reviewed_by uuid,
  finalized_by uuid,
  finalized_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (portfolio_id, nav_date, version)
);

CREATE TABLE nav_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  nav_run_id uuid NOT NULL UNIQUE REFERENCES nav_runs(id),
  portfolio_id uuid NOT NULL REFERENCES portfolios(id),
  nav_date date NOT NULL,
  currency varchar(3) NOT NULL,
  cash numeric(38,18) NOT NULL,
  assets numeric(38,18) NOT NULL,
  receivables numeric(38,18) NOT NULL,
  liabilities numeric(38,18) NOT NULL,
  accrued_expenses numeric(38,18) NOT NULL,
  accrued_fees numeric(38,18) NOT NULL,
  nav numeric(38,18) NOT NULL,
  units_outstanding numeric(38,18),
  nav_per_unit numeric(38,18),
  is_final boolean NOT NULL DEFAULT false,
  calculation_hash char(64) NOT NULL,
  finalized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((units_outstanding IS NULL AND nav_per_unit IS NULL) OR (units_outstanding > 0 AND nav_per_unit IS NOT NULL))
);

ALTER TABLE unit_lots
  ADD CONSTRAINT unit_lots_nav_snapshot_fk FOREIGN KEY (nav_snapshot_id) REFERENCES nav_snapshots(id) NOT VALID;

CREATE TABLE valuation_components (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  nav_snapshot_id uuid NOT NULL REFERENCES nav_snapshots(id),
  component_type text NOT NULL CHECK (component_type IN ('cash', 'asset', 'receivable', 'liability', 'expense', 'fee')),
  instrument_id uuid REFERENCES instruments(id),
  ledger_account_id uuid REFERENCES ledger_accounts(id),
  quantity numeric(38,18),
  price numeric(38,18),
  price_observation_id uuid REFERENCES price_observations(id),
  local_currency varchar(3) NOT NULL,
  local_value numeric(38,18) NOT NULL,
  fx_rate numeric(38,18) NOT NULL DEFAULT 1,
  fx_observation_id uuid REFERENCES fx_observations(id),
  base_value numeric(38,18) NOT NULL,
  quality_status text NOT NULL CHECK (quality_status IN ('fresh', 'stale', 'missing', 'overridden', 'not_applicable')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE fee_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  portfolio_id uuid NOT NULL REFERENCES portfolios(id),
  name text NOT NULL,
  fee_type text NOT NULL CHECK (fee_type IN ('management', 'performance', 'subscription', 'redemption', 'custody', 'administration', 'fixed')),
  basis text NOT NULL,
  rate numeric(38,18) NOT NULL DEFAULT 0 CHECK (rate >= 0),
  hurdle_rate numeric(38,18),
  high_water_mark_enabled boolean NOT NULL DEFAULT false,
  crystallization_frequency text,
  minimum_amount numeric(38,18),
  maximum_amount numeric(38,18),
  effective_from date NOT NULL,
  effective_to date,
  configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'superseded', 'inactive')),
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  approved_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  UNIQUE (portfolio_id, name, version)
);

CREATE TABLE fee_accruals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  fee_rule_id uuid NOT NULL REFERENCES fee_rules(id),
  portfolio_id uuid NOT NULL REFERENCES portfolios(id),
  investor_account_id uuid REFERENCES investor_accounts(id),
  period_start date NOT NULL,
  period_end date NOT NULL,
  basis_amount numeric(38,18) NOT NULL,
  fee_amount numeric(38,18) NOT NULL,
  currency varchar(3) NOT NULL,
  status text NOT NULL DEFAULT 'calculated' CHECK (status IN ('calculated', 'approved', 'posted', 'reversed')),
  calculation jsonb NOT NULL,
  journal_id uuid REFERENCES journals(id),
  created_by uuid NOT NULL,
  approved_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start)
);

CREATE TABLE high_water_marks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  portfolio_id uuid NOT NULL REFERENCES portfolios(id),
  investor_account_id uuid REFERENCES investor_accounts(id),
  series_code text,
  effective_date date NOT NULL,
  value numeric(38,18) NOT NULL,
  currency varchar(3) NOT NULL,
  source_fee_accrual_id uuid REFERENCES fee_accruals(id),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (portfolio_id, investor_account_id, series_code, effective_date, version)
);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  portfolio_id uuid NOT NULL REFERENCES portfolios(id),
  instrument_id uuid NOT NULL REFERENCES instruments(id),
  reference text NOT NULL,
  side text NOT NULL CHECK (side IN ('buy', 'sell')),
  order_type text NOT NULL CHECK (order_type IN ('market', 'limit', 'stop', 'stop_limit')),
  quantity numeric(38,18) NOT NULL CHECK (quantity > 0),
  limit_price numeric(38,18),
  currency varchar(3) NOT NULL,
  venue text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'partially_filled', 'filled', 'cancelled', 'rejected')),
  placed_by uuid NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, reference)
);

CREATE TABLE executions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  provider text NOT NULL,
  external_reference text NOT NULL,
  executed_at timestamptz NOT NULL,
  settlement_date date,
  raw_evidence_hash char(64),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, provider, external_reference)
);

CREATE TABLE fills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  execution_id uuid NOT NULL REFERENCES executions(id),
  instrument_id uuid NOT NULL REFERENCES instruments(id),
  quantity numeric(38,18) NOT NULL CHECK (quantity > 0),
  price numeric(38,18) NOT NULL CHECK (price >= 0),
  currency varchar(3) NOT NULL,
  fee_amount numeric(38,18) NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  fee_currency varchar(3),
  fee_instrument_id uuid REFERENCES instruments(id),
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  fill_id uuid NOT NULL REFERENCES fills(id),
  investor_account_id uuid REFERENCES investor_accounts(id),
  portfolio_id uuid NOT NULL REFERENCES portfolios(id),
  quantity numeric(38,18) NOT NULL CHECK (quantity > 0),
  method text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'finalized', 'reversed')),
  journal_id uuid REFERENCES journals(id),
  created_by uuid NOT NULL,
  finalized_by uuid,
  finalized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE positions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  portfolio_id uuid NOT NULL REFERENCES portfolios(id),
  investor_account_id uuid REFERENCES investor_accounts(id),
  instrument_id uuid NOT NULL REFERENCES instruments(id),
  quantity numeric(38,18) NOT NULL,
  average_cost numeric(38,18) NOT NULL,
  cost_currency varchar(3) NOT NULL,
  as_of timestamptz NOT NULL,
  source_version bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (portfolio_id, investor_account_id, instrument_id)
);

CREATE TABLE cash_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  investor_account_id uuid NOT NULL REFERENCES investor_accounts(id),
  portfolio_id uuid NOT NULL REFERENCES portfolios(id),
  bank_destination_id uuid REFERENCES bank_destinations(id),
  reference text NOT NULL,
  movement_type text NOT NULL CHECK (movement_type IN ('deposit', 'subscription', 'withdrawal', 'redemption', 'transfer')),
  requested_amount numeric(38,18) NOT NULL CHECK (requested_amount > 0),
  currency varchar(3) NOT NULL,
  requested_units numeric(38,18),
  applicable_nav_snapshot_id uuid REFERENCES nav_snapshots(id),
  applicable_nav_per_unit numeric(38,18),
  redemption_fee numeric(38,18) NOT NULL DEFAULT 0,
  performance_fee numeric(38,18) NOT NULL DEFAULT 0,
  net_amount numeric(38,18),
  remaining_units numeric(38,18),
  remaining_value numeric(38,18),
  available_cash numeric(38,18),
  liquidity_shortfall numeric(38,18),
  funding_plan jsonb NOT NULL DEFAULT '[]'::jsonb,
  state text NOT NULL DEFAULT 'draft' CHECK (state IN (
    'draft', 'submitted', 'under_review', 'calculated', 'pending_approval', 'approved',
    'returned', 'rejected', 'cancelled', 'funding', 'payment_pending', 'settled', 'completed', 'reversed'
  )),
  current_approval_stage smallint NOT NULL DEFAULT 0 CHECK (current_approval_stage BETWEEN 0 AND 3),
  calculation_version integer NOT NULL DEFAULT 0,
  requested_at timestamptz,
  effective_at timestamptz,
  settled_at timestamptz,
  created_by uuid NOT NULL,
  version integer NOT NULL DEFAULT 1,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, reference)
);

ALTER TABLE unit_movements
  ADD CONSTRAINT unit_movements_cash_movement_fk FOREIGN KEY (cash_movement_id) REFERENCES cash_movements(id),
  ADD CONSTRAINT unit_movements_journal_fk FOREIGN KEY (journal_id) REFERENCES journals(id);
ALTER TABLE unit_lots VALIDATE CONSTRAINT unit_lots_nav_snapshot_fk;

CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  object_type text NOT NULL,
  object_id uuid NOT NULL,
  object_version integer NOT NULL,
  stage smallint NOT NULL CHECK (stage BETWEEN 1 AND 3),
  maker_id uuid NOT NULL,
  checker_id uuid,
  decision text NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'approved', 'returned', 'rejected')),
  policy_version text NOT NULL,
  checklist jsonb NOT NULL DEFAULT '[]'::jsonb,
  reason_code text,
  decision_note text,
  decided_at timestamptz,
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (checker_id IS NULL OR checker_id <> maker_id),
  UNIQUE (organization_id, object_type, object_id, object_version, stage)
);

CREATE TABLE reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  external_account_id uuid NOT NULL REFERENCES external_accounts(id),
  portfolio_id uuid REFERENCES portfolios(id),
  reference text NOT NULL,
  as_of timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'imported' CHECK (status IN ('imported', 'matching', 'review', 'resolved', 'failed')),
  source_hash char(64) NOT NULL,
  expected_total numeric(38,18),
  external_total numeric(38,18),
  difference numeric(38,18),
  currency varchar(3),
  initiated_by uuid NOT NULL,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, reference),
  UNIQUE (organization_id, external_account_id, source_hash)
);

CREATE TABLE reconciliation_breaks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  reconciliation_id uuid NOT NULL REFERENCES reconciliations(id),
  category text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('information', 'warning', 'critical')),
  expected_value numeric(38,18),
  external_value numeric(38,18),
  difference numeric(38,18),
  currency varchar(3),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'pending_approval', 'resolved', 'dismissed')),
  owner_id uuid,
  cause text,
  resolution_type text,
  resolution_note text,
  resolved_by uuid,
  resolved_at timestamptz,
  adjustment_journal_id uuid REFERENCES journals(id),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  investor_id uuid REFERENCES investors(id),
  document_type text NOT NULL,
  storage_key text NOT NULL,
  content_type text NOT NULL,
  content_length bigint NOT NULL CHECK (content_length >= 0),
  content_hash char(64) NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'quarantined', 'deleted_by_policy')),
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, storage_key, version)
);

CREATE TABLE statements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  investor_id uuid NOT NULL REFERENCES investors(id),
  investor_account_id uuid REFERENCES investor_accounts(id),
  period_start date NOT NULL,
  period_end date NOT NULL,
  locale varchar(10) NOT NULL,
  currency varchar(3) NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'generating', 'review', 'published', 'failed', 'superseded')),
  snapshot jsonb,
  document_id uuid REFERENCES documents(id),
  generated_at timestamptz,
  published_at timestamptz,
  published_by uuid,
  created_by uuid NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  UNIQUE NULLS NOT DISTINCT (investor_id, investor_account_id, period_start, period_end, locale, version)
);

CREATE TABLE integration_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  provider text NOT NULL,
  integration_type text NOT NULL CHECK (integration_type IN ('market_data', 'broker', 'exchange', 'bank', 'custody', 'wallet', 'kyc', 'notification')),
  display_name text NOT NULL,
  credential_ciphertext text NOT NULL,
  scopes text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'degraded', 'disabled')),
  cursor jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, provider, display_name)
);

CREATE TABLE audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  actor_id uuid,
  action text NOT NULL,
  object_type text NOT NULL,
  object_id text NOT NULL,
  object_version integer,
  reason text,
  source text NOT NULL,
  ip_hash char(64),
  correlation_id uuid NOT NULL,
  before_state jsonb,
  after_state jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  aggregate_version integer NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  correlation_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  available_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  published_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0,
  last_error text
);

CREATE TABLE portfolio_daily_metrics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  portfolio_id uuid NOT NULL REFERENCES portfolios(id),
  metric_date date NOT NULL,
  nav numeric(38,18) NOT NULL,
  pnl_amount numeric(38,18) NOT NULL,
  pnl_percent numeric(38,18) NOT NULL,
  available_cash numeric(38,18) NOT NULL,
  exposure_percent numeric(38,18) NOT NULL,
  nav_status text NOT NULL,
  price_status text NOT NULL,
  reconciliation_status text NOT NULL,
  currency varchar(3) NOT NULL,
  calculated_at timestamptz NOT NULL,
  UNIQUE (portfolio_id, metric_date)
);

CREATE INDEX users_org_status_idx ON users (organization_id, status);
CREATE INDEX sessions_org_user_active_idx ON sessions (organization_id, user_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX memberships_org_user_idx ON memberships (organization_id, user_id) WHERE status = 'active';
CREATE INDEX portfolios_org_status_idx ON portfolios (organization_id, status);
CREATE INDEX investors_org_status_idx ON investors (organization_id, status, kyc_status);
CREATE INDEX investor_accounts_org_portfolio_idx ON investor_accounts (organization_id, portfolio_id, status);
CREATE INDEX unit_lots_account_active_idx ON unit_lots (organization_id, investor_account_id, issued_at) WHERE current_units > 0;
CREATE INDEX unit_movements_account_time_idx ON unit_movements (organization_id, investor_account_id, effective_at DESC);
CREATE INDEX ledger_accounts_org_portfolio_idx ON ledger_accounts (organization_id, portfolio_id, code);
CREATE INDEX journals_org_effective_idx ON journals (organization_id, effective_at DESC, id);
CREATE INDEX journals_org_status_idx ON journals (organization_id, status, created_at DESC);
CREATE INDEX ledger_entries_org_account_idx ON ledger_entries (organization_id, ledger_account_id, created_at, id);
CREATE INDEX ledger_entries_org_investor_idx ON ledger_entries (organization_id, investor_account_id, created_at) WHERE investor_account_id IS NOT NULL;
CREATE INDEX prices_org_instrument_asof_idx ON price_observations (organization_id, instrument_id, as_of DESC);
CREATE INDEX fx_org_pair_asof_idx ON fx_observations (organization_id, base_currency, quote_currency, as_of DESC);
CREATE INDEX nav_runs_org_portfolio_date_idx ON nav_runs (organization_id, portfolio_id, nav_date DESC);
CREATE INDEX fee_rules_org_portfolio_active_idx ON fee_rules (organization_id, portfolio_id, effective_from DESC) WHERE status = 'active';
CREATE INDEX orders_org_status_idx ON orders (organization_id, status, created_at DESC);
CREATE INDEX cash_movements_org_state_idx ON cash_movements (organization_id, movement_type, state, created_at DESC);
CREATE INDEX approvals_org_pending_idx ON approvals (organization_id, decision, created_at) WHERE decision = 'pending';
CREATE INDEX reconciliation_breaks_org_open_idx ON reconciliation_breaks (organization_id, severity, created_at) WHERE status <> 'resolved';
CREATE INDEX audit_events_org_time_idx ON audit_events (organization_id, occurred_at DESC, id);
CREATE INDEX audit_events_object_idx ON audit_events (organization_id, object_type, object_id, occurred_at DESC);
CREATE INDEX outbox_available_idx ON outbox_events (available_at, occurred_at) WHERE published_at IS NULL;
CREATE INDEX metrics_org_date_idx ON portfolio_daily_metrics (organization_id, metric_date DESC);

CREATE TRIGGER users_touch_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER roles_touch_updated_at BEFORE UPDATE ON roles FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER memberships_touch_updated_at BEFORE UPDATE ON memberships FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER portfolios_touch_updated_at BEFORE UPDATE ON portfolios FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER investors_touch_updated_at BEFORE UPDATE ON investors FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER investor_accounts_touch_updated_at BEFORE UPDATE ON investor_accounts FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER bank_destinations_touch_updated_at BEFORE UPDATE ON bank_destinations FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER instruments_touch_updated_at BEFORE UPDATE ON instruments FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER external_accounts_touch_updated_at BEFORE UPDATE ON external_accounts FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER ledger_accounts_touch_updated_at BEFORE UPDATE ON ledger_accounts FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER journals_touch_updated_at BEFORE UPDATE ON journals FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER nav_runs_touch_updated_at BEFORE UPDATE ON nav_runs FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER fee_rules_touch_updated_at BEFORE UPDATE ON fee_rules FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER fee_accruals_touch_updated_at BEFORE UPDATE ON fee_accruals FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER orders_touch_updated_at BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER positions_touch_updated_at BEFORE UPDATE ON positions FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER cash_movements_touch_updated_at BEFORE UPDATE ON cash_movements FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER reconciliations_touch_updated_at BEFORE UPDATE ON reconciliations FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER reconciliation_breaks_touch_updated_at BEFORE UPDATE ON reconciliation_breaks FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER integration_connections_touch_updated_at BEFORE UPDATE ON integration_connections FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE OR REPLACE FUNCTION app.protect_posted_journal()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  invalid_currency text;
  entry_count integer;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.status = 'posted' THEN
    RAISE EXCEPTION 'Posted journal % is immutable', OLD.id USING ERRCODE = '23000';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  IF NEW.status = 'posted' THEN
    SELECT count(*) INTO entry_count FROM ledger_entries WHERE journal_id = NEW.id;
    IF entry_count < 2 THEN
      RAISE EXCEPTION 'Journal % requires at least two entries', NEW.id USING ERRCODE = '23514';
    END IF;

    SELECT currency INTO invalid_currency
    FROM ledger_entries
    WHERE journal_id = NEW.id
    GROUP BY currency
    HAVING sum(debit) <> sum(credit)
    LIMIT 1;

    IF invalid_currency IS NOT NULL THEN
      RAISE EXCEPTION 'Journal % is unbalanced in %', NEW.id, invalid_currency USING ERRCODE = '23514';
    END IF;

    IF NEW.posted_at IS NULL OR NEW.posted_by IS NULL THEN
      RAISE EXCEPTION 'Posted journal requires posted_at and posted_by' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER journals_protect_posted
BEFORE INSERT OR UPDATE OR DELETE ON journals
FOR EACH ROW EXECUTE FUNCTION app.protect_posted_journal();

CREATE OR REPLACE FUNCTION app.protect_posted_entry()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_status text;
BEGIN
  SELECT status INTO parent_status FROM journals WHERE id = COALESCE(NEW.journal_id, OLD.journal_id);
  IF parent_status = 'posted' THEN
    RAISE EXCEPTION 'Entries of a posted journal are immutable' USING ERRCODE = '23000';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER ledger_entries_protect_posted
BEFORE INSERT OR UPDATE OR DELETE ON ledger_entries
FOR EACH ROW EXECUTE FUNCTION app.protect_posted_entry();

CREATE OR REPLACE FUNCTION app.protect_final_nav()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.is_final THEN
    RAISE EXCEPTION 'Finalized NAV snapshot % is immutable', OLD.id USING ERRCODE = '23000';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER nav_snapshots_protect_final
BEFORE UPDATE OR DELETE ON nav_snapshots
FOR EACH ROW EXECUTE FUNCTION app.protect_final_nav();

CREATE OR REPLACE FUNCTION app.reject_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '23000';
END;
$$;

CREATE TRIGGER audit_events_append_only
BEFORE UPDATE OR DELETE ON audit_events
FOR EACH ROW EXECUTE FUNCTION app.reject_mutation();

DO $$
DECLARE
  table_name text;
  tenant_tables text[] := ARRAY[
    'users', 'roles', 'role_capabilities', 'memberships', 'sessions', 'idempotency_keys',
    'portfolios', 'investors', 'investor_accounts', 'bank_destinations', 'unit_lots', 'unit_movements', 'instruments',
    'external_accounts', 'ledger_accounts', 'journals', 'ledger_entries', 'price_observations',
    'fx_observations', 'nav_runs', 'nav_snapshots', 'valuation_components', 'fee_rules',
    'fee_accruals', 'high_water_marks', 'orders', 'executions', 'fills', 'allocations',
    'positions', 'cash_movements', 'approvals', 'reconciliations', 'reconciliation_breaks',
    'documents', 'statements', 'integration_connections', 'audit_events', 'outbox_events',
    'portfolio_daily_metrics'
  ];
BEGIN
  FOREACH table_name IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (organization_id = app.current_organization_id()) WITH CHECK (organization_id = app.current_organization_id())',
      table_name
    );
  END LOOP;
END;
$$;
