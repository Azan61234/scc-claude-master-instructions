BEGIN;

-- SCC-owned identity core. Human identities are global principals; authorization
-- scope is granted only through tenant/project memberships and database RLS.
CREATE TABLE IF NOT EXISTS scc_principals (
  principal_id TEXT PRIMARY KEY,
  principal_type TEXT NOT NULL CHECK (principal_type IN ('human', 'service')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (length(principal_id) BETWEEN 1 AND 128)
);

CREATE TABLE IF NOT EXISTS scc_human_users (
  principal_id TEXT PRIMARY KEY REFERENCES scc_principals(principal_id),
  email_normalized TEXT NOT NULL UNIQUE,
  password_hash TEXT NULL,
  email_verified_at TIMESTAMPTZ NULL,
  password_changed_at TIMESTAMPTZ NULL,
  mfa_required BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (email_normalized = lower(btrim(email_normalized))),
  CHECK (length(email_normalized) BETWEEN 3 AND 320),
  CHECK (password_hash IS NULL OR length(password_hash) BETWEEN 20 AND 512)
);

CREATE TABLE IF NOT EXISTS scc_tenants (
  tenant_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (length(tenant_id) BETWEEN 1 AND 128),
  CHECK (length(display_name) BETWEEN 1 AND 200)
);

CREATE TABLE IF NOT EXISTS scc_projects (
  tenant_id TEXT NOT NULL REFERENCES scc_tenants(tenant_id),
  project_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, project_id),
  CHECK (length(project_id) BETWEEN 1 AND 128),
  CHECK (length(display_name) BETWEEN 1 AND 200)
);

CREATE TABLE IF NOT EXISTS scc_roles (
  role_id TEXT PRIMARY KEY,
  role_name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  CHECK (length(role_id) BETWEEN 1 AND 128),
  CHECK (length(role_name) BETWEEN 1 AND 128)
);

CREATE TABLE IF NOT EXISTS scc_permissions (
  permission_id TEXT PRIMARY KEY,
  description TEXT NOT NULL DEFAULT '',
  CHECK (length(permission_id) BETWEEN 1 AND 128)
);

CREATE TABLE IF NOT EXISTS scc_role_permissions (
  role_id TEXT NOT NULL REFERENCES scc_roles(role_id),
  permission_id TEXT NOT NULL REFERENCES scc_permissions(permission_id),
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS scc_tenant_memberships (
  tenant_id TEXT NOT NULL REFERENCES scc_tenants(tenant_id),
  project_id TEXT NOT NULL,
  principal_id TEXT NOT NULL REFERENCES scc_principals(principal_id),
  role_id TEXT NOT NULL REFERENCES scc_roles(role_id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, project_id, principal_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES scc_projects(tenant_id, project_id)
);
CREATE INDEX IF NOT EXISTS idx_scc_memberships_principal
  ON scc_tenant_memberships (principal_id, status);

-- Store only an HMAC-SHA-256 verifier of the opaque session token. The HMAC
-- pepper is held outside PostgreSQL; key_id supports controlled pepper rotation.
CREATE TABLE IF NOT EXISTS scc_auth_sessions (
  session_hash CHAR(64) PRIMARY KEY CHECK (session_hash ~ '^[a-f0-9]{64}$'),
  key_id TEXT NOT NULL,
  principal_id TEXT NOT NULL REFERENCES scc_principals(principal_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  rotated_from CHAR(64) NULL,
  CHECK (length(key_id) BETWEEN 1 AND 128),
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_scc_auth_sessions_principal
  ON scc_auth_sessions (principal_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_scc_auth_sessions_expiry
  ON scc_auth_sessions (expires_at) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS scc_password_reset_tokens (
  token_hash CHAR(64) PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  key_id TEXT NOT NULL,
  principal_id TEXT NOT NULL REFERENCES scc_human_users(principal_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NULL,
  CHECK (expires_at > created_at)
);

CREATE TABLE IF NOT EXISTS scc_email_verification_tokens (
  token_hash CHAR(64) PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  key_id TEXT NOT NULL,
  principal_id TEXT NOT NULL REFERENCES scc_human_users(principal_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NULL,
  CHECK (expires_at > created_at)
);

-- TOTP seeds must be decryptable for verification, therefore they are encrypted
-- with an external key-encryption key; they must never be stored as plain hashes.
CREATE TABLE IF NOT EXISTS scc_mfa_factors (
  factor_id TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL REFERENCES scc_human_users(principal_id),
  factor_type TEXT NOT NULL CHECK (factor_type IN ('totp')),
  secret_ciphertext BYTEA NOT NULL,
  encryption_key_id TEXT NOT NULL,
  verified_at TIMESTAMPTZ NULL,
  last_totp_step BIGINT NULL CHECK (last_totp_step IS NULL OR last_totp_step >= 0),
  disabled_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (length(factor_id) BETWEEN 1 AND 128),
  CHECK (length(encryption_key_id) BETWEEN 1 AND 128),
  CHECK (octet_length(secret_ciphertext) >= 28)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_scc_mfa_one_active_totp
  ON scc_mfa_factors (principal_id, factor_type)
  WHERE disabled_at IS NULL;

CREATE TABLE IF NOT EXISTS scc_mfa_recovery_codes (
  recovery_code_hash CHAR(64) PRIMARY KEY CHECK (recovery_code_hash ~ '^[a-f0-9]{64}$'),
  key_id TEXT NOT NULL,
  principal_id TEXT NOT NULL REFERENCES scc_human_users(principal_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  consumed_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_scc_mfa_recovery_principal
  ON scc_mfa_recovery_codes (principal_id) WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS scc_service_identities (
  principal_id TEXT PRIMARY KEY REFERENCES scc_principals(principal_id),
  tenant_id TEXT NOT NULL REFERENCES scc_tenants(tenant_id),
  display_name TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES scc_principals(principal_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  disabled_at TIMESTAMPTZ NULL,
  CHECK (length(display_name) BETWEEN 1 AND 200)
);

CREATE TABLE IF NOT EXISTS scc_service_credentials (
  credential_hash CHAR(64) PRIMARY KEY CHECK (credential_hash ~ '^[a-f0-9]{64}$'),
  key_id TEXT NOT NULL,
  principal_id TEXT NOT NULL REFERENCES scc_service_identities(principal_id),
  scopes TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ NULL,
  revoked_at TIMESTAMPTZ NULL,
  rotated_from CHAR(64) NULL,
  CHECK (length(key_id) BETWEEN 1 AND 128),
  CHECK (cardinality(scopes) <= 100),
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_scc_service_credentials_principal
  ON scc_service_credentials (principal_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS scc_security_audit_events (
  event_id TEXT PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_principal_id TEXT NULL,
  tenant_id TEXT NULL,
  project_id TEXT NULL,
  event_type TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'denied', 'failure')),
  correlation_id TEXT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  CHECK (length(event_id) BETWEEN 1 AND 128),
  CHECK (length(event_type) BETWEEN 1 AND 128),
  CHECK (octet_length(metadata::text) <= 8192)
);
CREATE INDEX IF NOT EXISTS idx_scc_security_audit_tenant_time
  ON scc_security_audit_events (tenant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_scc_security_audit_actor_time
  ON scc_security_audit_events (actor_principal_id, occurred_at DESC);

-- Tenant/project data is protected even when application code has a scope bug.
ALTER TABLE scc_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE scc_projects FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scc_projects_scope_policy ON scc_projects;
CREATE POLICY scc_projects_scope_policy ON scc_projects
  USING (tenant_id = current_setting('scc.tenant_id', true)
     AND project_id = current_setting('scc.project_id', true))
  WITH CHECK (tenant_id = current_setting('scc.tenant_id', true)
     AND project_id = current_setting('scc.project_id', true));

ALTER TABLE scc_tenant_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE scc_tenant_memberships FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scc_memberships_scope_policy ON scc_tenant_memberships;
CREATE POLICY scc_memberships_scope_policy ON scc_tenant_memberships
  USING (tenant_id = current_setting('scc.tenant_id', true)
     AND project_id = current_setting('scc.project_id', true))
  WITH CHECK (tenant_id = current_setting('scc.tenant_id', true)
     AND project_id = current_setting('scc.project_id', true));

-- Security events are append-only, including for privileged application roles.
CREATE OR REPLACE FUNCTION scc_reject_security_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'security audit events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS scc_security_audit_append_only ON scc_security_audit_events;
CREATE TRIGGER scc_security_audit_append_only
  BEFORE UPDATE OR DELETE ON scc_security_audit_events
  FOR EACH ROW EXECUTE FUNCTION scc_reject_security_audit_mutation();

COMMIT;
),
  key_id TEXT NOT NULL,
  principal_id TEXT NOT NULL REFERENCES scc_human_users(principal_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  consumed_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_scc_mfa_recovery_principal
  ON scc_mfa_recovery_codes (principal_id) WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS scc_service_identities (
  principal_id TEXT PRIMARY KEY REFERENCES scc_principals(principal_id),
  tenant_id TEXT NOT NULL REFERENCES scc_tenants(tenant_id),
  display_name TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES scc_principals(principal_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  disabled_at TIMESTAMPTZ NULL,
  CHECK (length(display_name) BETWEEN 1 AND 200)
);

CREATE TABLE IF NOT EXISTS scc_service_credentials (
  credential_hash CHAR(64) PRIMARY KEY CHECK (credential_hash ~ '^[a-f0-9]{64}$'),
  key_id TEXT NOT NULL,
  principal_id TEXT NOT NULL REFERENCES scc_service_identities(principal_id),
  scopes TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ NULL,
  revoked_at TIMESTAMPTZ NULL,
  rotated_from CHAR(64) NULL,
  CHECK (length(key_id) BETWEEN 1 AND 128),
  CHECK (cardinality(scopes) <= 100),
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_scc_service_credentials_principal
  ON scc_service_credentials (principal_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS scc_security_audit_events (
  event_id TEXT PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_principal_id TEXT NULL,
  tenant_id TEXT NULL,
  project_id TEXT NULL,
  event_type TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'denied', 'failure')),
  correlation_id TEXT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  CHECK (length(event_id) BETWEEN 1 AND 128),
  CHECK (length(event_type) BETWEEN 1 AND 128),
  CHECK (octet_length(metadata::text) <= 8192)
);
CREATE INDEX IF NOT EXISTS idx_scc_security_audit_tenant_time
  ON scc_security_audit_events (tenant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_scc_security_audit_actor_time
  ON scc_security_audit_events (actor_principal_id, occurred_at DESC);

-- Tenant/project data is protected even when application code has a scope bug.
ALTER TABLE scc_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE scc_projects FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scc_projects_scope_policy ON scc_projects;
CREATE POLICY scc_projects_scope_policy ON scc_projects
  USING (tenant_id = current_setting('scc.tenant_id', true)
     AND project_id = current_setting('scc.project_id', true))
  WITH CHECK (tenant_id = current_setting('scc.tenant_id', true)
     AND project_id = current_setting('scc.project_id', true));

ALTER TABLE scc_tenant_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE scc_tenant_memberships FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scc_memberships_scope_policy ON scc_tenant_memberships;
CREATE POLICY scc_memberships_scope_policy ON scc_tenant_memberships
  USING (tenant_id = current_setting('scc.tenant_id', true)
     AND project_id = current_setting('scc.project_id', true))
  WITH CHECK (tenant_id = current_setting('scc.tenant_id', true)
     AND project_id = current_setting('scc.project_id', true));

-- Security events are append-only, including for privileged application roles.
CREATE OR REPLACE FUNCTION scc_reject_security_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'security audit events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS scc_security_audit_append_only ON scc_security_audit_events;
CREATE TRIGGER scc_security_audit_append_only
  BEFORE UPDATE OR DELETE ON scc_security_audit_events
  FOR EACH ROW EXECUTE FUNCTION scc_reject_security_audit_mutation();

COMMIT;
