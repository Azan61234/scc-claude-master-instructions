BEGIN;

CREATE TABLE IF NOT EXISTS scc_approval_requests (
  tenant_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  payload_hash CHAR(64) NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  requester_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'denied', 'expired', 'consumed')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ NULL,
  consumed_at TIMESTAMPTZ NULL,
  PRIMARY KEY (tenant_id, project_id, request_id),
  CHECK (length(request_id) BETWEEN 1 AND 128),
  CHECK (length(action) BETWEEN 1 AND 128),
  CHECK (length(target) BETWEEN 1 AND 512),
  CHECK (length(requester_id) BETWEEN 1 AND 128)
);

CREATE INDEX IF NOT EXISTS idx_scc_approval_requests_pending
  ON scc_approval_requests (tenant_id, project_id, expires_at)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_scc_approval_requests_approved
  ON scc_approval_requests (tenant_id, project_id, expires_at)
  WHERE status = 'approved';

CREATE TABLE IF NOT EXISTS scc_approval_events (
  tenant_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  event_type TEXT NOT NULL
    CHECK (event_type IN ('requested', 'approved', 'denied', 'expired', 'consumed')),
  actor_id TEXT NOT NULL,
  reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, project_id, event_id),
  FOREIGN KEY (tenant_id, project_id, request_id)
    REFERENCES scc_approval_requests (tenant_id, project_id, request_id),
  CHECK (length(actor_id) BETWEEN 1 AND 128),
  CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 1000)
);

CREATE INDEX IF NOT EXISTS idx_scc_approval_events_request
  ON scc_approval_events (tenant_id, project_id, request_id, created_at);

ALTER TABLE scc_approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE scc_approval_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scc_approval_requests_scope_policy ON scc_approval_requests;
CREATE POLICY scc_approval_requests_scope_policy ON scc_approval_requests
  USING (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  )
  WITH CHECK (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  );

ALTER TABLE scc_approval_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE scc_approval_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scc_approval_events_scope_policy ON scc_approval_events;
CREATE POLICY scc_approval_events_scope_policy ON scc_approval_events
  USING (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  )
  WITH CHECK (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  );

CREATE OR REPLACE FUNCTION scc_guard_approval_request_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'approval requests cannot be deleted';
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.request_id IS DISTINCT FROM OLD.request_id
     OR NEW.action IS DISTINCT FROM OLD.action
     OR NEW.target IS DISTINCT FROM OLD.target
     OR NEW.payload_hash IS DISTINCT FROM OLD.payload_hash
     OR NEW.requester_id IS DISTINCT FROM OLD.requester_id
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'approval request identity and binding fields are immutable';
  END IF;
  IF OLD.decided_at IS NOT NULL AND NEW.decided_at IS DISTINCT FROM OLD.decided_at THEN
    RAISE EXCEPTION 'approval decision timestamp is immutable';
  END IF;
  IF OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS DISTINCT FROM OLD.consumed_at THEN
    RAISE EXCEPTION 'approval consumption timestamp is immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status = 'pending' AND NEW.status IN ('approved', 'denied', 'expired'))
    OR (OLD.status = 'approved' AND NEW.status IN ('consumed', 'expired'))
  ) THEN
    RAISE EXCEPTION 'invalid approval state transition';
  END IF;
  IF NEW.status IN ('approved', 'denied', 'expired') AND NEW.decided_at IS NULL THEN
    RAISE EXCEPTION 'approval decision timestamp is required';
  END IF;
  IF NEW.status = 'consumed' AND NEW.consumed_at IS NULL THEN
    RAISE EXCEPTION 'approval consumption timestamp is required';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS scc_approval_request_mutation_guard ON scc_approval_requests;
CREATE TRIGGER scc_approval_request_mutation_guard
  BEFORE UPDATE OR DELETE ON scc_approval_requests
  FOR EACH ROW EXECUTE FUNCTION scc_guard_approval_request_mutation();

CREATE OR REPLACE FUNCTION scc_reject_approval_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'approval audit events are append-only';
END;
$$;

DROP TRIGGER IF EXISTS scc_approval_event_append_only ON scc_approval_events;
CREATE TRIGGER scc_approval_event_append_only
  BEFORE UPDATE OR DELETE ON scc_approval_events
  FOR EACH ROW EXECUTE FUNCTION scc_reject_approval_event_mutation();

-- Provision the dedicated runtime role with SELECT/INSERT/UPDATE on requests
-- and SELECT/INSERT on events. Never grant DELETE; both tables enforce RLS.
COMMIT;
