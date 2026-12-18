BEGIN;

-- Audited manual resolution for uncertain external side effects.
-- Reconciliation is a human-authorized statement based on downstream evidence.
-- A confirmed-not-executed operation becomes retryable, never auto-replayed by this migration.
ALTER TABLE scc_side_effect_operations
  DROP CONSTRAINT IF EXISTS scc_side_effect_operations_status_check;
ALTER TABLE scc_side_effect_operations
  ADD CONSTRAINT scc_side_effect_operations_status_check
  CHECK (status IN ('started', 'succeeded', 'indeterminate', 'retryable'));

CREATE TABLE IF NOT EXISTS scc_side_effect_reconciliation_events (
  tenant_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  resolution_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('confirmed_succeeded', 'confirmed_not_executed')),
  operator_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 12 AND 2000),
  evidence_reference TEXT NOT NULL,
  resolved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, project_id, resolution_id),
  FOREIGN KEY (tenant_id, project_id, tool_name, idempotency_key)
    REFERENCES scc_side_effect_operations (tenant_id, project_id, tool_name, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_scc_side_effect_operations_reconciliation_pending
  ON scc_side_effect_operations (tenant_id, project_id, created_at)
  WHERE status IN ('started', 'indeterminate');

CREATE INDEX IF NOT EXISTS idx_scc_side_effect_reconciliation_events_operation
  ON scc_side_effect_reconciliation_events
    (tenant_id, project_id, tool_name, idempotency_key, resolved_at DESC);

ALTER TABLE scc_side_effect_reconciliation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE scc_side_effect_reconciliation_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scc_side_effect_reconciliation_events_scope_policy
  ON scc_side_effect_reconciliation_events;
CREATE POLICY scc_side_effect_reconciliation_events_scope_policy
  ON scc_side_effect_reconciliation_events
  USING (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  )
  WITH CHECK (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  );

-- Provision the dedicated runtime role with SELECT/INSERT on the event table.
-- It must remain a non-owner, non-superuser role without BYPASSRLS.

COMMIT;
