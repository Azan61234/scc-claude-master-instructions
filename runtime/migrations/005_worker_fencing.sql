ALTER TABLE scc_task_runs
  ADD COLUMN IF NOT EXISTS worker_lease_owner TEXT NULL,
  ADD COLUMN IF NOT EXISTS worker_lease_until TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS fencing_token BIGINT NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_scc_task_runs_expired_worker_lease
  ON scc_task_runs (tenant_id, project_id, worker_lease_until)
  WHERE status = 'running';
