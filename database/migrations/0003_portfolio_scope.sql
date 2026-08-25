CREATE OR REPLACE FUNCTION app.current_portfolio_scope()
RETURNS uuid[]
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(nullif(current_setting('app.portfolio_scope', true), '')::uuid[], '{}'::uuid[])
$$;

CREATE OR REPLACE FUNCTION app.portfolio_allowed(portfolio uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT cardinality(app.current_portfolio_scope()) = 0 OR portfolio = ANY(app.current_portfolio_scope())
$$;

DO $$
DECLARE
  table_name text;
  portfolio_tables text[] := ARRAY[
    'investor_accounts', 'unit_lots', 'unit_movements', 'external_accounts', 'ledger_accounts',
    'journals', 'nav_runs', 'nav_snapshots', 'fee_rules', 'fee_accruals', 'orders', 'allocations',
    'positions', 'cash_movements', 'reconciliations', 'portfolio_daily_metrics', 'risk_limits', 'risk_breaches'
  ];
BEGIN
  CREATE POLICY portfolio_access ON portfolios AS RESTRICTIVE
    USING (app.portfolio_allowed(id)) WITH CHECK (app.portfolio_allowed(id));

  FOREACH table_name IN ARRAY portfolio_tables LOOP
    EXECUTE format(
      'CREATE POLICY portfolio_access ON %I AS RESTRICTIVE USING (app.portfolio_allowed(portfolio_id)) WITH CHECK (app.portfolio_allowed(portfolio_id))',
      table_name
    );
  END LOOP;
END;
$$;

CREATE POLICY portfolio_access ON ledger_entries AS RESTRICTIVE
USING (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM ledger_accounts account
    WHERE account.id = ledger_entries.ledger_account_id AND app.portfolio_allowed(account.portfolio_id)
  )
)
WITH CHECK (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM ledger_accounts account
    WHERE account.id = ledger_entries.ledger_account_id AND app.portfolio_allowed(account.portfolio_id)
  )
);

CREATE POLICY portfolio_access ON executions AS RESTRICTIVE
USING (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM orders item WHERE item.id = executions.order_id AND app.portfolio_allowed(item.portfolio_id)
  )
)
WITH CHECK (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM orders item WHERE item.id = executions.order_id AND app.portfolio_allowed(item.portfolio_id)
  )
);

CREATE POLICY portfolio_access ON fills AS RESTRICTIVE
USING (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM executions execution JOIN orders item ON item.id = execution.order_id
    WHERE execution.id = fills.execution_id AND app.portfolio_allowed(item.portfolio_id)
  )
)
WITH CHECK (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM executions execution JOIN orders item ON item.id = execution.order_id
    WHERE execution.id = fills.execution_id AND app.portfolio_allowed(item.portfolio_id)
  )
);

CREATE POLICY portfolio_access ON valuation_components AS RESTRICTIVE
USING (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM nav_snapshots snapshot
    WHERE snapshot.id = valuation_components.nav_snapshot_id AND app.portfolio_allowed(snapshot.portfolio_id)
  )
)
WITH CHECK (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM nav_snapshots snapshot
    WHERE snapshot.id = valuation_components.nav_snapshot_id AND app.portfolio_allowed(snapshot.portfolio_id)
  )
);

CREATE POLICY portfolio_access ON reconciliation_breaks AS RESTRICTIVE
USING (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM reconciliations reconciliation
    WHERE reconciliation.id = reconciliation_breaks.reconciliation_id AND app.portfolio_allowed(reconciliation.portfolio_id)
  )
)
WITH CHECK (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM reconciliations reconciliation
    WHERE reconciliation.id = reconciliation_breaks.reconciliation_id AND app.portfolio_allowed(reconciliation.portfolio_id)
  )
);

CREATE POLICY portfolio_access ON investors AS RESTRICTIVE
USING (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM investor_accounts account
    WHERE account.investor_id = investors.id AND app.portfolio_allowed(account.portfolio_id)
  )
)
WITH CHECK (cardinality(app.current_portfolio_scope()) = 0);

CREATE POLICY portfolio_access ON bank_destinations AS RESTRICTIVE
USING (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM investor_accounts account
    WHERE account.investor_id = bank_destinations.investor_id AND app.portfolio_allowed(account.portfolio_id)
  )
)
WITH CHECK (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM investor_accounts account
    WHERE account.investor_id = bank_destinations.investor_id AND app.portfolio_allowed(account.portfolio_id)
  )
);

CREATE POLICY portfolio_access ON statements AS RESTRICTIVE
USING (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM investor_accounts account
    WHERE account.id = statements.investor_account_id AND app.portfolio_allowed(account.portfolio_id)
  )
)
WITH CHECK (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM investor_accounts account
    WHERE account.id = statements.investor_account_id AND app.portfolio_allowed(account.portfolio_id)
  )
);

CREATE POLICY portfolio_access ON compliance_cases AS RESTRICTIVE
USING (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM investor_accounts account
    WHERE account.investor_id = compliance_cases.investor_id AND app.portfolio_allowed(account.portfolio_id)
  )
)
WITH CHECK (
  cardinality(app.current_portfolio_scope()) = 0 OR EXISTS (
    SELECT 1 FROM investor_accounts account
    WHERE account.investor_id = compliance_cases.investor_id AND app.portfolio_allowed(account.portfolio_id)
  )
);

CREATE POLICY portfolio_access ON approvals AS RESTRICTIVE
USING (
  cardinality(app.current_portfolio_scope()) = 0
  OR (object_type IN ('withdrawal', 'subscription') AND EXISTS (
    SELECT 1 FROM cash_movements movement WHERE movement.id = approvals.object_id AND app.portfolio_allowed(movement.portfolio_id)
  ))
  OR (object_type = 'risk_limit' AND EXISTS (
    SELECT 1 FROM risk_limits risk_limit WHERE risk_limit.id = approvals.object_id AND app.portfolio_allowed(risk_limit.portfolio_id)
  ))
  OR (object_type = 'fee_rule' AND EXISTS (
    SELECT 1 FROM fee_rules fee_rule WHERE fee_rule.id = approvals.object_id AND app.portfolio_allowed(fee_rule.portfolio_id)
  ))
  OR (object_type = 'nav_run' AND EXISTS (
    SELECT 1 FROM nav_runs nav_run WHERE nav_run.id = approvals.object_id AND app.portfolio_allowed(nav_run.portfolio_id)
  ))
)
WITH CHECK (cardinality(app.current_portfolio_scope()) = 0 OR maker_id = app.current_actor_id());
