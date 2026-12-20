BEGIN;

-- Short-lived, one-time proof that a password was verified before MFA.
-- The browser receives only the opaque token; PostgreSQL stores its HMAC verifier.
CREATE TABLE IF NOT EXISTS scc_auth_challenges (
  challenge_hash CHAR(64) PRIMARY KEY CHECK (challenge_hash ~ '^[a-f0-9]{64}$'),
  key_id TEXT NOT NULL,
  principal_id TEXT NOT NULL REFERENCES scc_human_users(principal_id),
  purpose TEXT NOT NULL CHECK (purpose IN ('mfa_login')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NULL,
  CHECK (length(key_id) BETWEEN 1 AND 128),
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_scc_auth_challenges_principal_expiry
  ON scc_auth_challenges (principal_id, expires_at DESC)
  WHERE consumed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_scc_password_reset_tokens_expiry
  ON scc_password_reset_tokens (expires_at)
  WHERE consumed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_scc_email_verification_tokens_expiry
  ON scc_email_verification_tokens (expires_at)
  WHERE consumed_at IS NULL;

COMMIT;
