CREATE TABLE risk_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  portfolio_id uuid REFERENCES portfolios(id),
  code text NOT NULL,
  name text NOT NULL,
  metric text NOT NULL CHECK (metric IN ('exposure_percent', 'available_cash_percent', 'daily_loss_percent', 'stale_price_count', 'critical_break_count')),
  comparison text NOT NULL CHECK (comparison IN ('gt', 'gte', 'lt', 'lte')),
  threshold numeric(38,18) NOT NULL,
  severity text NOT NULL CHECK (severity IN ('warning', 'critical')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'inactive')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL,
  approved_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (organization_id, portfolio_id, code, version)
);

CREATE TABLE risk_breaches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  risk_limit_id uuid NOT NULL REFERENCES risk_limits(id),
  portfolio_id uuid REFERENCES portfolios(id),
  observed_value numeric(38,18) NOT NULL,
  threshold numeric(38,18) NOT NULL,
  severity text NOT NULL CHECK (severity IN ('warning', 'critical')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved', 'dismissed')),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  observed_at timestamptz NOT NULL,
  owner_id uuid,
  resolution_note text,
  resolved_by uuid,
  resolved_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE compliance_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  investor_id uuid REFERENCES investors(id),
  case_type text NOT NULL CHECK (case_type IN ('kyc_review', 'screening_alert', 'source_of_funds', 'transaction_review', 'other')),
  reference text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('information', 'warning', 'critical')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'pending_approval', 'resolved', 'closed')),
  summary text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  owner_id uuid,
  resolution_note text,
  resolved_by uuid,
  resolved_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, reference)
);

CREATE TABLE webhook_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  url text NOT NULL CHECK (url ~ '^https://'),
  secret_ciphertext text NOT NULL,
  event_types text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name)
);

CREATE TABLE webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  outbox_event_id uuid NOT NULL REFERENCES outbox_events(id),
  webhook_endpoint_id uuid NOT NULL REFERENCES webhook_endpoints(id),
  attempt integer NOT NULL DEFAULT 1 CHECK (attempt > 0),
  status text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  response_status integer,
  response_body text,
  error_message text,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz,
  UNIQUE (outbox_event_id, webhook_endpoint_id, attempt)
);

CREATE INDEX risk_limits_org_active_idx ON risk_limits (organization_id, portfolio_id, metric) WHERE status = 'active';
CREATE INDEX risk_breaches_org_open_idx ON risk_breaches (organization_id, severity, observed_at DESC) WHERE status IN ('open', 'acknowledged');
CREATE INDEX compliance_cases_org_open_idx ON compliance_cases (organization_id, severity, created_at DESC) WHERE status NOT IN ('resolved', 'closed');
CREATE INDEX webhook_deliveries_retry_idx ON webhook_deliveries (next_attempt_at) WHERE status = 'failed';

CREATE TRIGGER risk_limits_touch_updated_at BEFORE UPDATE ON risk_limits FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER compliance_cases_touch_updated_at BEFORE UPDATE ON compliance_cases FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER webhook_endpoints_touch_updated_at BEFORE UPDATE ON webhook_endpoints FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

DO $$
DECLARE
  table_name text;
  tenant_tables text[] := ARRAY['risk_limits', 'risk_breaches', 'compliance_cases', 'webhook_endpoints', 'webhook_deliveries'];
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
