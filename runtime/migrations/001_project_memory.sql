-- PostgreSQL reference schema for the SCC project-memory adapter.
-- Apply through the deployment migration process; this file is not auto-executed.
CREATE TABLE IF NOT EXISTS scc_project_memory (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  memory_key TEXT NOT NULL,
  value_text TEXT NOT NULL,
  classification TEXT NOT NULL CHECK (classification IN ('project', 'internal', 'public')),
  source_type TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  source_observed_at TIMESTAMPTZ NOT NULL,
  confidence DOUBLE PRECISION NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  status TEXT NOT NULL CHECK (status IN ('active', 'superseded')),
  supersedes UUID NULL REFERENCES scc_project_memory(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS idx_scc_memory_scope_key_fresh
  ON scc_project_memory (tenant_id, project_id, memory_key, created_at DESC)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_scc_memory_scope_expiry
  ON scc_project_memory (tenant_id, project_id, expires_at);

-- Production adapter requirements:
-- 1. Every SELECT/INSERT must bind tenant_id and project_id from authenticated context.
-- 2. Enable PostgreSQL row-level security and set policies for tenant isolation.
-- 3. Never accept tenant_id from an untrusted model-generated tool payload.
-- 4. Use parameterized queries, encryption at rest, retention jobs and audited access.
-- 5. Keep writes append-only; supersede old records in a transaction after policy checks.
