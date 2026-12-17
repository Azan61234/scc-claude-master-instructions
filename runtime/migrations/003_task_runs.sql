CREATE TABLE IF NOT EXISTS scc_task_runs (
  tenant_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  specialist_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
  attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  error_code TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ NULL,
  finished_at TIMESTAMPTZ NULL,
  PRIMARY KEY (tenant_id, project_id, plan_id, task_id)
);

CREATE INDEX IF NOT EXISTS idx_scc_task_runs_scope_status
  ON scc_task_runs (tenant_id, project_id, status, updated_at DESC);

ALTER TABLE scc_task_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE scc_task_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scc_task_runs_scope_policy ON scc_task_runs;
CREATE POLICY scc_task_runs_scope_policy ON scc_task_runs
  USING (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  )
  WITH CHECK (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  );

-- Apply using a dedicated non-owner, non-superuser, non-BYPASSRLS application role.
-- The table intentionally stores lifecycle metadata only, not prompts or model outputs.
