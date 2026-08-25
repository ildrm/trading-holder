ALTER TABLE cash_movements
  DROP CONSTRAINT cash_movements_state_check,
  ADD COLUMN source_cash_movement_id uuid REFERENCES cash_movements(id),
  ADD CONSTRAINT cash_movements_state_check CHECK (state IN (
    'draft', 'submitted', 'under_review', 'received', 'verified', 'calculated',
    'pending_approval', 'approved', 'returned', 'rejected', 'cancelled', 'funding',
    'payment_pending', 'settled', 'effective', 'completed', 'failed',
    'partially_processed', 'reversed'
  ));

CREATE UNIQUE INDEX cash_movements_subscription_source_unique
ON cash_movements (source_cash_movement_id)
WHERE source_cash_movement_id IS NOT NULL AND movement_type = 'subscription';

CREATE TABLE investor_user_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  investor_id uuid NOT NULL REFERENCES investors(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id, investor_id)
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  severity text NOT NULL CHECK (severity IN ('information', 'operational', 'warning', 'critical')),
  event_type text NOT NULL,
  title text NOT NULL,
  message text NOT NULL,
  object_type text,
  object_id text,
  correlation_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX investor_user_access_user_idx
ON investor_user_access (organization_id, user_id)
WHERE status = 'active';

CREATE INDEX notifications_user_unread_idx
ON notifications (organization_id, user_id, occurred_at DESC)
WHERE read_at IS NULL;

CREATE TRIGGER investor_user_access_touch_updated_at
BEFORE UPDATE ON investor_user_access
FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE investor_user_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE investor_user_access FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON investor_user_access
USING (organization_id = app.current_organization_id())
WITH CHECK (organization_id = app.current_organization_id());

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notifications
USING (organization_id = app.current_organization_id())
WITH CHECK (organization_id = app.current_organization_id());
CREATE POLICY user_notification_read ON notifications AS RESTRICTIVE FOR SELECT
USING (
  user_id IS NULL OR user_id = app.current_actor_id()
  OR app.current_actor_id() = '00000000-0000-0000-0000-000000000000'::uuid
)
;
CREATE POLICY user_notification_insert ON notifications AS RESTRICTIVE FOR INSERT
WITH CHECK (true);
CREATE POLICY user_notification_update ON notifications AS RESTRICTIVE FOR UPDATE
USING (
  user_id = app.current_actor_id()
  OR app.current_actor_id() = '00000000-0000-0000-0000-000000000000'::uuid
)
WITH CHECK (
  user_id = app.current_actor_id()
  OR app.current_actor_id() = '00000000-0000-0000-0000-000000000000'::uuid
);
CREATE POLICY user_notification_delete ON notifications AS RESTRICTIVE FOR DELETE
USING (app.current_actor_id() = '00000000-0000-0000-0000-000000000000'::uuid);

DROP POLICY portfolio_access ON approvals;
CREATE POLICY portfolio_access ON approvals AS RESTRICTIVE
USING (
  cardinality(app.current_portfolio_scope()) = 0
  OR (object_type IN ('deposit', 'withdrawal', 'subscription') AND EXISTS (
    SELECT 1 FROM cash_movements movement
    WHERE movement.id = approvals.object_id AND app.portfolio_allowed(movement.portfolio_id)
  ))
  OR (object_type = 'risk_limit' AND EXISTS (
    SELECT 1 FROM risk_limits risk_limit
    WHERE risk_limit.id = approvals.object_id AND app.portfolio_allowed(risk_limit.portfolio_id)
  ))
  OR (object_type = 'fee_rule' AND EXISTS (
    SELECT 1 FROM fee_rules fee_rule
    WHERE fee_rule.id = approvals.object_id AND app.portfolio_allowed(fee_rule.portfolio_id)
  ))
  OR (object_type = 'nav_run' AND EXISTS (
    SELECT 1 FROM nav_runs nav_run
    WHERE nav_run.id = approvals.object_id AND app.portfolio_allowed(nav_run.portfolio_id)
  ))
)
WITH CHECK (cardinality(app.current_portfolio_scope()) = 0 OR maker_id = app.current_actor_id());
