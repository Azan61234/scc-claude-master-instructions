-- Durable idempotency ledger for external side effects.
-- Started operations are never automatically replayed: after a crash their outcome
-- may be unknown. Reconciliation must be performed against the downstream system.
CREATE TABLE IF NOT EXISTS scc_side_effect_operations (
  tenant_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash CHAR(64) NOT NULL,
  plan_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  fencing_token BIGINT NOT NULL CHECK (fencing_token > 0),
  status TEXT NOT NULL DEFAULT 'started'
    CHECK (status IN ('started', 'succeeded', 'indeterminate')),
  result_reference TEXT NULL,
  error_code TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ NULL,
  PRIMARY KEY (tenant_id, project_id, tool_name, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_scc_side_effect_operations_task
  ON scc_side_effect_operations (tenant_id, project_id, task_id, created_at DESC);

ALTER TABLE scc_side_effect_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE scc_side_effect_operations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scc_side_effect_operations_scope_policy ON scc_side_effect_operations;
CREATE POLICY scc_side_effect_operations_scope_policy ON scc_side_effect_operations
  USING (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  )
  WITH CHECK (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  );

-- Grant only required table privileges to the dedicated runtime role during
-- environment provisioning. Never run the application as table owner or BYPASSRLS.
