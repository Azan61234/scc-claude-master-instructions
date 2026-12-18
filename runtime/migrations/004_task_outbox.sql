CREATE TABLE IF NOT EXISTS scc_task_outbox (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status = 'pending'),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_by TEXT NULL,
  locked_until TIMESTAMPTZ NULL,
  published_at TIMESTAMPTZ NULL,
  UNIQUE (tenant_id, project_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_scc_task_outbox_pending
  ON scc_task_outbox (tenant_id, project_id, created_at)
  WHERE published_at IS NULL;

ALTER TABLE scc_task_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE scc_task_outbox FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scc_task_outbox_scope_policy ON scc_task_outbox;
CREATE POLICY scc_task_outbox_scope_policy ON scc_task_outbox
  USING (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  )
  WITH CHECK (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  );

-- Apply using a dedicated non-owner, non-superuser, non-BYPASSRLS role.
-- Outbox payloads intentionally store task references, not prompts or outputs.
