-- Durable retry policy and database-authoritative dead-letter state.
ALTER TABLE scc_task_runs
  ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS failure_category TEXT NULL,
  ADD COLUMN IF NOT EXISTS dead_lettered_at TIMESTAMPTZ NULL;

ALTER TABLE scc_task_runs DROP CONSTRAINT IF EXISTS scc_task_runs_status_check;
ALTER TABLE scc_task_runs ADD CONSTRAINT scc_task_runs_status_check
  CHECK (status IN ('queued','running','succeeded','failed','cancelled','dead_lettered'));

CREATE INDEX IF NOT EXISTS idx_scc_task_runs_due_retry
  ON scc_task_runs (tenant_id, project_id, next_attempt_at)
  WHERE status = 'queued';

-- The task ledger remains authoritative; the outbox is only a durable dispatch signal.
