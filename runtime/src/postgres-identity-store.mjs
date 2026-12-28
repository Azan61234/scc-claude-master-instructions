import { randomUUID } from "node:crypto";
function requiredText(value, name, max = 256) {
  if (typeof value !== "string" || value.trim().length < 1 || value.length > max) {
    throw new TypeError(name + " must be a non-empty string of at most " + max + " characters");
  }
  return value.trim();
}

function validDigest(value, name) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
    throw new TypeError(name + " must be a lowercase SHA-256 HMAC hex digest");
  }
  return value;
}

function validDate(value, name) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError(name + " must be a valid date");
  return date;
}

function validEmail(value) {
  const email = requiredText(value, "email", 320).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new TypeError("email must be a valid address");
  return email;
}

async function transaction(pool, operation) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ }
    throw error;
  } finally {
    client.release();
  }
}

async function scopedTransaction(pool, { tenantId, projectId }, operation) {
  const tenant = requiredText(tenantId, "tenantId", 128);
  const project = requiredText(projectId, "projectId", 128);
  return transaction(pool, async client => {
    await client.query(
      "SELECT set_config('scc.tenant_id', $1, true), set_config('scc.project_id', $2, true)",
      [tenant, project]
    );
    return operation(client, { tenantId: tenant, projectId: project });
  });
}

/**
 * PostgreSQL repository for SCC-owned human principals, sessions and memberships.
 *
 * Token creation, HMAC verification, password hashing, cookies, email delivery and
 * MFA cryptography deliberately remain in higher-level services. This repository
 * accepts only precomputed keyed digests/ciphertext and never receives raw secrets.
 */
export function createPostgresIdentityStore({ pool } = {}) {
  if (!pool || typeof pool.connect !== "function") {
    throw new TypeError("A pg-compatible pool is required");
  }

  async function insertPasswordToken(kind, { tokenHash, keyId, principalId, expiresAt } = {}) {
    const digest = validDigest(tokenHash, "tokenHash");
    const key = requiredText(keyId, "keyId", 128);
    const principal = requiredText(principalId, "principalId", 128);
    const expiry = validDate(expiresAt, "expiresAt");
    return transaction(pool, async client => {
      await client.query(
        "UPDATE scc_password_reset_tokens SET consumed_at = NOW() WHERE principal_id = $1 AND consumed_at IS NULL",
        [principal]
      );
      const condition = kind === "verified"
        ? "u.email_verified_at IS NOT NULL"
        : "u.password_hash IS NULL";
      const result = await client.query(
        "INSERT INTO scc_password_reset_tokens (token_hash, key_id, principal_id, expires_at) " +
        "SELECT $1, $2, u.principal_id, $4 FROM scc_human_users u " +
        "JOIN scc_principals p ON p.principal_id = u.principal_id " +
        "WHERE u.principal_id = $3 AND " + condition + " AND p.status = 'active' RETURNING token_hash",
        [digest, key, principal, expiry]
      );
      return result.rowCount === 1;
    });
  }

  return Object.freeze({
    async createHumanIdentity({ principalId, email, passwordHash = null, mfaRequired = false } = {}) {
      const principal = requiredText(principalId, "principalId", 128);
      const normalizedEmail = validEmail(email);
      if (passwordHash !== null &&
          (typeof passwordHash !== "string" || !passwordHash.startsWith("$argon2id$") ||
           passwordHash.length < 20 || passwordHash.length > 512)) {
        throw new TypeError("passwordHash must be an Argon2id encoded hash or null");
      }
      if (typeof mfaRequired !== "boolean") throw new TypeError("mfaRequired must be a boolean");

      return transaction(pool, async client => {
        await client.query(
          "INSERT INTO scc_principals (principal_id, principal_type) VALUES ($1, 'human')",
          [principal]
        );
        await client.query(
          `INSERT INTO scc_human_users
             (principal_id, email_normalized, password_hash, mfa_required)
           VALUES ($1, $2, $3, $4)`,
          [principal, normalizedEmail, passwordHash, mfaRequired]
        );
        return { principalId: principal, email: normalizedEmail };
      });
    },

    async findHumanByEmail(email) {
      const normalizedEmail = validEmail(email);
      const result = await pool.query(
        `SELECT u.principal_id, u.email_normalized, u.password_hash,
                u.email_verified_at, u.mfa_required, p.status
           FROM scc_human_users u
           JOIN scc_principals p ON p.principal_id = u.principal_id
          WHERE u.email_normalized = $1
          LIMIT 1`,
        [normalizedEmail]
      );
      const row = result.rows[0];
      if (!row) return null;
      return Object.freeze({
        principalId: row.principal_id,
        email: row.email_normalized,
        passwordHash: row.password_hash,
        emailVerifiedAt: row.email_verified_at,
        mfaRequired: row.mfa_required === true,
        status: row.status
      });
    },

    async findHumanByPrincipalId({ principalId } = {}) {
      const principal = requiredText(principalId, "principalId", 128);
      const result = await pool.query(
        "SELECT u.principal_id, u.email_normalized, u.password_hash, " +
        "u.email_verified_at, u.mfa_required, p.status " +
        "FROM scc_human_users u JOIN scc_principals p ON p.principal_id = u.principal_id " +
        "WHERE u.principal_id = $1 LIMIT 1",
        [principal]
      );
      const row = result.rows[0];
      if (!row) return null;
      return Object.freeze({
        principalId: row.principal_id,
        email: row.email_normalized,
        passwordHash: row.password_hash,
        emailVerifiedAt: row.email_verified_at,
        mfaRequired: row.mfa_required,
        status: row.status
      });
    },

    async createInvitedHuman({
      principalId, email, tenantId, projectId, roleId, createdBy
    } = {}) {
      const requestedPrincipal = requiredText(principalId, "principalId", 128);
      const normalizedEmail = requiredText(email, "email", 320).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) throw new TypeError("email is invalid");
      const tenant = requiredText(tenantId, "tenantId", 128);
      const project = requiredText(projectId, "projectId", 128);
      const role = requiredText(roleId, "roleId", 128);
      const actor = requiredText(createdBy, "createdBy", 128);
      return scopedTransaction(pool, { tenantId: tenant, projectId: project }, async client => {
        // Serialize invitations for the same normalized email to make retries
        // idempotent even when mail delivery failed after account creation.
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [normalizedEmail]);
        const actorPermissions = await client.query(
          "SELECT rp.permission_id FROM scc_tenant_memberships m " +
          "JOIN scc_principals p ON p.principal_id = m.principal_id " +
          "JOIN scc_human_users hu ON hu.principal_id = m.principal_id " +
          "JOIN scc_role_permissions rp ON rp.role_id = m.role_id " +
          "WHERE m.principal_id = $1 AND m.tenant_id = $2 AND m.project_id = $3 " +
          "AND m.status = 'active' AND p.status = 'active' FOR SHARE OF m",
          [actor, tenant, project]
        );
        const granted = new Set(actorPermissions.rows.map(row => row.permission_id));
        if (!granted.has("identity:invite")) return null;
        const targetPermissions = await client.query(
          "SELECT permission_id FROM scc_role_permissions WHERE role_id = $1",
          [role]
        );
        if (targetPermissions.rowCount < 1 ||
            targetPermissions.rows.some(row => !granted.has(row.permission_id))) return null;

        const existing = await client.query(
          "SELECT u.principal_id, u.password_hash, u.email_verified_at, p.status " +
          "FROM scc_human_users u JOIN scc_principals p ON p.principal_id = u.principal_id " +
          "WHERE u.email_normalized = $1 FOR UPDATE OF u, p",
          [normalizedEmail]
        );
        let actualPrincipal = requestedPrincipal;
        let emailVerified = false;
        let reused = false;
        if (existing.rowCount === 1) {
          const row = existing.rows[0];
          if (row.password_hash !== null || row.status !== "active") return null;
          actualPrincipal = row.principal_id;
          emailVerified = row.email_verified_at !== null;
          const membership = await client.query(
            "SELECT role_id, status FROM scc_tenant_memberships " +
            "WHERE tenant_id = $1 AND project_id = $2 AND principal_id = $3 FOR UPDATE",
            [tenant, project, actualPrincipal]
          );
          if (membership.rowCount === 1) {
            if (membership.rows[0].role_id !== role || membership.rows[0].status !== "active") return null;
          } else {
            await client.query(
              "INSERT INTO scc_tenant_memberships (tenant_id, project_id, principal_id, role_id) " +
              "VALUES ($1, $2, $3, $4)",
              [tenant, project, actualPrincipal, role]
            );
          }
          reused = true;
        } else {
          await client.query(
            "INSERT INTO scc_principals (principal_id, principal_type) VALUES ($1, 'human')",
            [actualPrincipal]
          );
          await client.query(
            "INSERT INTO scc_human_users (principal_id, email_normalized, password_hash, mfa_required) " +
            "VALUES ($1, $2, NULL, FALSE)",
            [actualPrincipal, normalizedEmail]
          );
          await client.query(
            "INSERT INTO scc_tenant_memberships (tenant_id, project_id, principal_id, role_id) " +
            "VALUES ($1, $2, $3, $4)",
            [tenant, project, actualPrincipal, role]
          );
        }
        await client.query(
          "INSERT INTO scc_security_audit_events " +
          "(event_id, actor_principal_id, tenant_id, project_id, event_type, outcome, metadata) " +
          "VALUES ($1, $2, $3, $4, $5, 'success', $6::jsonb)",
          ["human-invite-" + randomUUID(), actor, tenant, project,
            reused ? "identity.human.invitation_resent" : "identity.human.invited",
            JSON.stringify({ principalId: actualPrincipal, roleId: role, reused })]
        );
        return Object.freeze({
          principalId: actualPrincipal, email: normalizedEmail,
          tenantId: tenant, projectId: project, roleId: role,
          status: "invited", emailVerified, reused
        });
      });
    },

    async setMfaRequiredForProject({
      principalId, required, updatedBy, tenantId, projectId, updatedAt = new Date()
    } = {}) {
      const target = requiredText(principalId, "principalId", 128);
      const actor = requiredText(updatedBy, "updatedBy", 128);
      const tenant = requiredText(tenantId, "tenantId", 128);
      const project = requiredText(projectId, "projectId", 128);
      if (typeof required !== "boolean") throw new TypeError("required must be a boolean");
      const at = validDate(updatedAt, "updatedAt");
      return scopedTransaction(pool, { tenantId: tenant, projectId: project }, async client => {
        const authorized = await client.query(
          "SELECT 1 FROM scc_tenant_memberships m " +
          "JOIN scc_principals p ON p.principal_id = m.principal_id " +
          "JOIN scc_human_users hu ON hu.principal_id = m.principal_id " +
          "JOIN scc_role_permissions rp ON rp.role_id = m.role_id " +
          "WHERE m.principal_id = $1 AND m.tenant_id = $2 AND m.project_id = $3 " +
          "AND m.status = 'active' AND p.status = 'active' " +
          "AND rp.permission_id = 'identity:manage' LIMIT 1 FOR SHARE OF m",
          [actor, tenant, project]
        );
        if (authorized.rowCount !== 1) return false;
        const updated = await client.query(
          "UPDATE scc_human_users u SET mfa_required = $2 " +
          "WHERE u.principal_id = $1 AND EXISTS (" +
          "SELECT 1 FROM scc_tenant_memberships m WHERE m.principal_id = u.principal_id " +
          "AND m.tenant_id = $3 AND m.project_id = $4 AND m.status = 'active') " +
          "AND ($2 = FALSE OR EXISTS (SELECT 1 FROM scc_mfa_factors f " +
          "WHERE f.principal_id = u.principal_id AND f.factor_type = 'totp' " +
          "AND f.verified_at IS NOT NULL AND f.disabled_at IS NULL)) RETURNING u.principal_id",
          [target, required, tenant, project]
        );
        if (updated.rowCount !== 1) return false;
        await client.query(
          "UPDATE scc_auth_sessions SET revoked_at = $2 WHERE principal_id = $1 AND revoked_at IS NULL",
          [target, at]
        );
        await client.query(
          "INSERT INTO scc_security_audit_events " +
          "(event_id, actor_principal_id, tenant_id, project_id, event_type, outcome, metadata) " +
          "VALUES ($1, $2, $3, $4, 'identity.mfa.policy_changed', 'success', $5::jsonb)",
          ["mfa-policy-" + randomUUID(), actor, tenant, project,
            JSON.stringify({ principalId: target, required })]
        );
        return true;
      });
    },

    async createEmailVerificationToken({ tokenHash, keyId, principalId, expiresAt } = {}) {
      const digest = validDigest(tokenHash, "tokenHash");
      const key = requiredText(keyId, "keyId", 128);
      const principal = requiredText(principalId, "principalId", 128);
      const expiry = validDate(expiresAt, "expiresAt");
      return transaction(pool, async client => {
        await client.query(
          "UPDATE scc_email_verification_tokens SET consumed_at = NOW() WHERE principal_id = $1 AND consumed_at IS NULL",
          [principal]
        );
        const result = await client.query(
          "INSERT INTO scc_email_verification_tokens (token_hash, key_id, principal_id, expires_at) " +
          "SELECT $1, $2, u.principal_id, $4 FROM scc_human_users u " +
          "JOIN scc_principals p ON p.principal_id = u.principal_id " +
          "WHERE u.principal_id = $3 AND u.email_verified_at IS NULL AND p.status = 'active' RETURNING token_hash",
          [digest, key, principal, expiry]
        );
        return result.rowCount === 1;
      });
    },

    async consumeEmailVerificationToken({ tokenHash, keyId, now = new Date() } = {}) {
      const digest = validDigest(tokenHash, "tokenHash");
      const key = requiredText(keyId, "keyId", 128);
      const at = validDate(now, "now");
      return transaction(pool, async client => {
        const selected = await client.query(
          "SELECT t.principal_id FROM scc_email_verification_tokens t " +
          "JOIN scc_principals p ON p.principal_id = t.principal_id " +
          "WHERE t.token_hash = $1 AND t.key_id = $2 AND t.consumed_at IS NULL " +
          "AND t.expires_at > $3 AND p.status = 'active' FOR UPDATE OF t",
          [digest, key, at]
        );
        if (selected.rowCount !== 1) return false;
        const principal = selected.rows[0].principal_id;
        const consumed = await client.query(
          "UPDATE scc_email_verification_tokens SET consumed_at = $3 " +
          "WHERE token_hash = $1 AND key_id = $2 AND consumed_at IS NULL RETURNING token_hash",
          [digest, key, at]
        );
        if (consumed.rowCount !== 1) return false;
        await client.query(
          "UPDATE scc_human_users SET email_verified_at = COALESCE(email_verified_at, $2) WHERE principal_id = $1",
          [principal, at]
        );
        return true;
      });
    },

    async createPasswordResetToken(input = {}) {
      return insertPasswordToken("verified", input);
    },

    async createPasswordSetupToken(input = {}) {
      return insertPasswordToken("setup", input);
    },

    async findActivePasswordResetToken({ tokenHash, keyId, now = new Date() } = {}) {
      const digest = validDigest(tokenHash, "tokenHash");
      const key = requiredText(keyId, "keyId", 128);
      const at = validDate(now, "now");
      const result = await pool.query(
        "SELECT t.principal_id FROM scc_password_reset_tokens t " +
        "JOIN scc_principals p ON p.principal_id = t.principal_id " +
        "WHERE t.token_hash = $1 AND t.key_id = $2 AND t.consumed_at IS NULL " +
        "AND t.expires_at > $3 AND p.status = 'active' LIMIT 1",
        [digest, key, at]
      );
      return result.rows[0] ? { principalId: result.rows[0].principal_id } : null;
    },

    async consumePasswordResetToken({ tokenHash, keyId, passwordHash, now = new Date() } = {}) {
      const digest = validDigest(tokenHash, "tokenHash");
      const key = requiredText(keyId, "keyId", 128);
      if (typeof passwordHash !== "string" || !passwordHash.startsWith("$argon2id$") ||
          passwordHash.length < 20 || passwordHash.length > 512) {
        throw new TypeError("passwordHash must be an Argon2id encoded hash");
      }
      const at = validDate(now, "now");
      return transaction(pool, async client => {
        const selected = await client.query(
          "SELECT t.principal_id FROM scc_password_reset_tokens t " +
          "JOIN scc_principals p ON p.principal_id = t.principal_id " +
          "WHERE t.token_hash = $1 AND t.key_id = $2 AND t.consumed_at IS NULL " +
          "AND t.expires_at > $3 AND p.status = 'active' FOR UPDATE OF t",
          [digest, key, at]
        );
        if (selected.rowCount !== 1) return false;
        const principal = selected.rows[0].principal_id;
        const consumed = await client.query(
          "UPDATE scc_password_reset_tokens SET consumed_at = $3 " +
          "WHERE token_hash = $1 AND key_id = $2 AND consumed_at IS NULL RETURNING token_hash",
          [digest, key, at]
        );
        if (consumed.rowCount !== 1) return false;
        await client.query(
          "UPDATE scc_human_users SET password_hash = $2, password_changed_at = $3 WHERE principal_id = $1",
          [principal, passwordHash, at]
        );
        await client.query(
          "UPDATE scc_auth_sessions SET revoked_at = $2 WHERE principal_id = $1 AND revoked_at IS NULL",
          [principal, at]
        );
        return true;
      });
    },

    async setMfaRequired({ principalId, required } = {}) {
      const principal = requiredText(principalId, "principalId", 128);
      if (typeof required !== "boolean") throw new TypeError("required must be a boolean");
      const result = await pool.query(
        `UPDATE scc_human_users u SET mfa_required = $2
          WHERE u.principal_id = $1
            AND EXISTS (SELECT 1 FROM scc_principals p
                         WHERE p.principal_id = u.principal_id AND p.status = 'active')
            AND ($2 = FALSE OR EXISTS (
              SELECT 1 FROM scc_mfa_factors f
               WHERE f.principal_id = u.principal_id AND f.factor_type = 'totp'
                 AND f.verified_at IS NOT NULL AND f.disabled_at IS NULL
            ))
          RETURNING u.principal_id`,
        [principal, required]
      );
      return result.rowCount === 1;
    },

    async createAuthChallenge({ challengeHash, keyId, principalId, expiresAt } = {}) {
      const digest = validDigest(challengeHash, "challengeHash");
      const key = requiredText(keyId, "keyId", 128);
      const principal = requiredText(principalId, "principalId", 128);
      const expiry = validDate(expiresAt, "expiresAt");
      const result = await pool.query(
        `INSERT INTO scc_auth_challenges
           (challenge_hash, key_id, principal_id, purpose, expires_at)
         SELECT $1, $2, u.principal_id, 'mfa_login', $4
           FROM scc_human_users u
           JOIN scc_principals p ON p.principal_id = u.principal_id
          WHERE u.principal_id = $3 AND u.mfa_required = TRUE AND p.status = 'active'
            AND EXISTS (
              SELECT 1 FROM scc_mfa_factors f
               WHERE f.principal_id = u.principal_id AND f.factor_type = 'totp'
                 AND f.verified_at IS NOT NULL AND f.disabled_at IS NULL
            )
         RETURNING challenge_hash`,
        [digest, key, principal, expiry]
      );
      return result.rowCount === 1;
    },

    async findActiveAuthChallenge({ challengeHash, keyId, now = new Date() } = {}) {
      const digest = validDigest(challengeHash, "challengeHash");
      const key = requiredText(keyId, "keyId", 128);
      const at = validDate(now, "now");
      const result = await pool.query(
        `SELECT c.principal_id
           FROM scc_auth_challenges c
           JOIN scc_principals p ON p.principal_id = c.principal_id
           JOIN scc_human_users u ON u.principal_id = c.principal_id
          WHERE c.challenge_hash = $1 AND c.key_id = $2
            AND c.purpose = 'mfa_login' AND c.consumed_at IS NULL
            AND c.expires_at > $3 AND p.status = 'active' AND u.mfa_required = TRUE
            AND EXISTS (
              SELECT 1 FROM scc_mfa_factors f
               WHERE f.principal_id = c.principal_id AND f.factor_type = 'totp'
                 AND f.verified_at IS NOT NULL AND f.disabled_at IS NULL
            )
          LIMIT 1`,
        [digest, key, at]
      );
      return result.rows[0] ? { principalId: result.rows[0].principal_id } : null;
    },

    async consumeAuthChallenge({ challengeHash, keyId, now = new Date() } = {}) {
      const digest = validDigest(challengeHash, "challengeHash");
      const key = requiredText(keyId, "keyId", 128);
      const at = validDate(now, "now");
      const result = await pool.query(
        `UPDATE scc_auth_challenges c SET consumed_at = $3
          WHERE c.challenge_hash = $1 AND c.key_id = $2
            AND c.purpose = 'mfa_login' AND c.consumed_at IS NULL
            AND c.expires_at > $3
            AND EXISTS (
              SELECT 1 FROM scc_human_users u
              JOIN scc_principals p ON p.principal_id = u.principal_id
               WHERE u.principal_id = c.principal_id
                 AND u.mfa_required = TRUE AND p.status = 'active'
            )
            AND EXISTS (
              SELECT 1 FROM scc_mfa_factors f
               WHERE f.principal_id = c.principal_id AND f.factor_type = 'totp'
                 AND f.verified_at IS NOT NULL AND f.disabled_at IS NULL
            )
          RETURNING c.principal_id`,
        [digest, key, at]
      );
      return result.rows[0] ? { principalId: result.rows[0].principal_id } : null;
    },

    async createSession({ sessionHash, keyId, principalId, expiresAt, rotatedFrom = null } = {}) {
      const digest = validDigest(sessionHash, "sessionHash");
      const key = requiredText(keyId, "keyId", 128);
      const principal = requiredText(principalId, "principalId", 128);
      const expiry = validDate(expiresAt, "expiresAt");
      const prior = rotatedFrom === null ? null : validDigest(rotatedFrom, "rotatedFrom");
      if (expiry.getTime() <= Date.now()) throw new RangeError("expiresAt must be in the future");

      const inserted = await pool.query(
        `INSERT INTO scc_auth_sessions
           (session_hash, key_id, principal_id, expires_at, rotated_from)
         SELECT $1, $2, p.principal_id, $4, $5
           FROM scc_principals p
          WHERE p.principal_id = $3 AND p.status = 'active'
         RETURNING session_hash`,
        [digest, key, principal, expiry, prior]
      );
      if (inserted.rowCount !== 1) return null;
      return { sessionHash: digest, principalId: principal, expiresAt: expiry };
    },

    async findActiveSession({ sessionHash, keyId, now = new Date(), idleTimeoutMs = 30 * 60 * 1000 } = {}) {
      const digest = validDigest(sessionHash, "sessionHash");
      const key = requiredText(keyId, "keyId", 128);
      const at = validDate(now, "now");
      if (!Number.isInteger(idleTimeoutMs) || idleTimeoutMs < 60_000 || idleTimeoutMs > 24 * 60 * 60 * 1000) {
        throw new RangeError("idleTimeoutMs must be between one minute and 24 hours");
      }
      // Use PostgreSQL's clock for both activity timestamps and idle comparison;
      // application/database clock skew must not invalidate a freshly issued session.
      // Check idle/absolute expiry and refresh last_seen_at in one statement, avoiding
      // a separate read-then-touch race with concurrent revocation.
      const result = await pool.query(
        `UPDATE scc_auth_sessions AS s
            SET last_seen_at = NOW()
           FROM scc_principals AS p
          WHERE s.session_hash = $1 AND s.key_id = $2
            AND s.principal_id = p.principal_id
            AND s.revoked_at IS NULL AND s.expires_at > $3
            AND s.last_seen_at > NOW() - ($4 * INTERVAL '1 millisecond')
            AND p.status = 'active'
          RETURNING s.session_hash, s.key_id, s.principal_id, s.created_at,
                    s.last_seen_at, s.expires_at, s.rotated_from`,
        [digest, key, at, idleTimeoutMs]
      );
      const row = result.rows[0];
      if (!row) return null;
      return Object.freeze({
        sessionHash: row.session_hash,
        keyId: row.key_id,
        principalId: row.principal_id,
        sessionId: row.session_hash,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        expiresAt: row.expires_at,
        rotatedFrom: row.rotated_from
      });
    },

    async touchSession({ sessionHash, keyId, now = new Date() } = {}) {
      const digest = validDigest(sessionHash, "sessionHash");
      const key = requiredText(keyId, "keyId", 128);
      const at = validDate(now, "now");
      const result = await pool.query(
        `UPDATE scc_auth_sessions
            SET last_seen_at = $3
          WHERE session_hash = $1 AND key_id = $2
            AND revoked_at IS NULL AND expires_at > $3
          RETURNING session_hash`,
        [digest, key, at]
      );
      return result.rowCount === 1;
    },

    async revokeSession({ sessionHash, keyId, revokedAt = new Date() } = {}) {
      const digest = validDigest(sessionHash, "sessionHash");
      const key = requiredText(keyId, "keyId", 128);
      const at = validDate(revokedAt, "revokedAt");
      const result = await pool.query(
        `UPDATE scc_auth_sessions SET revoked_at = $3
          WHERE session_hash = $1 AND key_id = $2 AND revoked_at IS NULL
          RETURNING session_hash`,
        [digest, key, at]
      );
      return result.rowCount === 1;
    },

    async revokeAllSessions({ principalId, revokedAt = new Date() } = {}) {
      const principal = requiredText(principalId, "principalId", 128);
      const at = validDate(revokedAt, "revokedAt");
      const result = await pool.query(
        `UPDATE scc_auth_sessions SET revoked_at = $2
          WHERE principal_id = $1 AND revoked_at IS NULL
          RETURNING session_hash`,
        [principal, at]
      );
      return result.rowCount;
    },

    async resolveMembership({ subject, tenantId, projectId } = {}) {
      const principal = requiredText(subject, "subject", 128);
      return scopedTransaction(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `SELECT m.tenant_id, m.project_id, m.status AS membership_status,
                  p.status AS principal_status, t.status AS tenant_status,
                  pr.status AS project_status, rp.permission_id
             FROM scc_tenant_memberships m
             JOIN scc_principals p ON p.principal_id = m.principal_id
             JOIN scc_tenants t ON t.tenant_id = m.tenant_id
             JOIN scc_projects pr ON pr.tenant_id = m.tenant_id AND pr.project_id = m.project_id
             LEFT JOIN scc_role_permissions rp ON rp.role_id = m.role_id
            WHERE m.principal_id = $1
              AND m.tenant_id = $2 AND m.project_id = $3`,
          [principal, scope.tenantId, scope.projectId]
        );
        if (result.rows.length === 0) {
          return {
            tenantId: scope.tenantId, projectId: scope.projectId,
            active: false, permissions: []
          };
        }
        const first = result.rows[0];
        return {
          tenantId: first.tenant_id,
          projectId: first.project_id,
          active: first.membership_status === "active" &&
            first.principal_status === "active" &&
            first.tenant_status === "active" &&
            first.project_status === "active",
          permissions: [...new Set(result.rows.map(row => row.permission_id).filter(Boolean))]
        };
      });
    },

    async createTotpFactor({ factorId, principalId, secretCiphertext, encryptionKeyId } = {}) {
      const factor = requiredText(factorId, "factorId", 128);
      const principal = requiredText(principalId, "principalId", 128);
      const keyId = requiredText(encryptionKeyId, "encryptionKeyId", 128);
      if (!(Buffer.isBuffer(secretCiphertext) || secretCiphertext instanceof Uint8Array)) {
        throw new TypeError("secretCiphertext must be a byte buffer");
      }
      const ciphertext = Buffer.from(secretCiphertext);
      if (ciphertext.length < 29 || ciphertext.length > 256) throw new RangeError("secretCiphertext has an invalid length");
      const result = await pool.query(
        `INSERT INTO scc_mfa_factors
           (factor_id, principal_id, factor_type, secret_ciphertext, encryption_key_id)
         SELECT $1, u.principal_id, 'totp', $3, $4
           FROM scc_human_users u
           JOIN scc_principals p ON p.principal_id = u.principal_id
          WHERE u.principal_id = $2 AND p.status = 'active'
         RETURNING factor_id`,
        [factor, principal, ciphertext, keyId]
      );
      return result.rowCount === 1;
    },

    async findTotpFactor({ principalId, factorId } = {}) {
      const principal = requiredText(principalId, "principalId", 128);
      const factor = requiredText(factorId, "factorId", 128);
      const result = await pool.query(
        `SELECT factor_id, principal_id, secret_ciphertext, encryption_key_id,
                verified_at, last_totp_step
           FROM scc_mfa_factors
          WHERE principal_id = $1 AND factor_id = $2
            AND factor_type = 'totp' AND disabled_at IS NULL
          LIMIT 1`,
        [principal, factor]
      );
      const row = result.rows[0];
      if (!row) return null;
      return Object.freeze({
        factorId: row.factor_id,
        principalId: row.principal_id,
        secretCiphertext: row.secret_ciphertext,
        encryptionKeyId: row.encryption_key_id,
        verifiedAt: row.verified_at,
        lastTotpStep: row.last_totp_step === null ? null : Number(row.last_totp_step)
      });
    },

    async activateTotpFactor({ principalId, factorId, timeStep, verifiedAt = new Date() } = {}) {
      const principal = requiredText(principalId, "principalId", 128);
      const factor = requiredText(factorId, "factorId", 128);
      if (!Number.isSafeInteger(timeStep) || timeStep < 0) throw new TypeError("timeStep must be a non-negative safe integer");
      const at = validDate(verifiedAt, "verifiedAt");
      return transaction(pool, async client => {
        const result = await client.query(
          `UPDATE scc_mfa_factors SET verified_at = $4, last_totp_step = $3
            WHERE principal_id = $1 AND factor_id = $2
              AND factor_type = 'totp' AND disabled_at IS NULL
              AND verified_at IS NULL
              AND (last_totp_step IS NULL OR last_totp_step < $3)
            RETURNING factor_id`,
          [principal, factor, timeStep, at]
        );
        if (result.rowCount !== 1) return false;
        await client.query(
          "UPDATE scc_human_users SET mfa_required = TRUE WHERE principal_id = $1",
          [principal]
        );
        await client.query(
          "UPDATE scc_auth_sessions SET revoked_at = $2 WHERE principal_id = $1 AND revoked_at IS NULL",
          [principal, at]
        );
        return true;
      });
    },

    async consumeTotpStep({ principalId, factorId, timeStep } = {}) {
      const principal = requiredText(principalId, "principalId", 128);
      const factor = requiredText(factorId, "factorId", 128);
      if (!Number.isSafeInteger(timeStep) || timeStep < 0) throw new TypeError("timeStep must be a non-negative safe integer");
      const result = await pool.query(
        `UPDATE scc_mfa_factors SET last_totp_step = $3
          WHERE principal_id = $1 AND factor_id = $2
            AND factor_type = 'totp' AND disabled_at IS NULL
            AND verified_at IS NOT NULL
            AND (last_totp_step IS NULL OR last_totp_step < $3)
          RETURNING factor_id`,
        [principal, factor, timeStep]
      );
      return result.rowCount === 1;
    },

    async disableTotpFactor({ principalId, factorId, disabledAt = new Date() } = {}) {
      const principal = requiredText(principalId, "principalId", 128);
      const factor = requiredText(factorId, "factorId", 128);
      const at = validDate(disabledAt, "disabledAt");
      return transaction(pool, async client => {
        const result = await client.query(
          `UPDATE scc_mfa_factors SET disabled_at = $3
            WHERE principal_id = $1 AND factor_id = $2
              AND factor_type = 'totp' AND disabled_at IS NULL
              AND EXISTS (SELECT 1 FROM scc_human_users u
                           WHERE u.principal_id = scc_mfa_factors.principal_id
                             AND u.mfa_required = FALSE)
            RETURNING factor_id`,
          [principal, factor, at]
        );
        if (result.rowCount !== 1) return false;
        await client.query(
          "UPDATE scc_mfa_recovery_codes SET consumed_at = $2 WHERE principal_id = $1 AND consumed_at IS NULL",
          [principal, at]
        );
        await client.query(
          "UPDATE scc_auth_sessions SET revoked_at = $2 WHERE principal_id = $1 AND revoked_at IS NULL",
          [principal, at]
        );
        return true;
      });
    },

    async replaceRecoveryCodes({ principalId, codes } = {}) {
      const principal = requiredText(principalId, "principalId", 128);
      if (!Array.isArray(codes) || codes.length < 8 || codes.length > 20) {
        throw new RangeError("codes must contain between 8 and 20 recovery codes");
      }
      const normalized = codes.map((code, index) => ({
        digest: validDigest(code?.codeHash, "codes[" + index + "].codeHash"),
        keyId: requiredText(code?.keyId, "codes[" + index + "].keyId", 128)
      }));
      if (new Set(normalized.map(code => code.digest)).size !== normalized.length) {
        throw new TypeError("recovery code digests must be unique");
      }
      return transaction(pool, async client => {
        const factor = await client.query(
          `SELECT factor_id FROM scc_mfa_factors
            WHERE principal_id = $1 AND factor_type = 'totp'
              AND verified_at IS NOT NULL AND disabled_at IS NULL
            LIMIT 1 FOR UPDATE`,
          [principal]
        );
        if (factor.rowCount !== 1) return false;
        await client.query(
          "UPDATE scc_mfa_recovery_codes SET consumed_at = NOW() WHERE principal_id = $1 AND consumed_at IS NULL",
          [principal]
        );
        for (const code of normalized) {
          await client.query(
            `INSERT INTO scc_mfa_recovery_codes
               (recovery_code_hash, key_id, principal_id)
             VALUES ($1, $2, $3)`,
            [code.digest, code.keyId, principal]
          );
        }
        return true;
      });
    },

    async consumeRecoveryCode({ principalId, codeHash, keyId, consumedAt = new Date() } = {}) {
      const principal = requiredText(principalId, "principalId", 128);
      const digest = validDigest(codeHash, "codeHash");
      const key = requiredText(keyId, "keyId", 128);
      const at = validDate(consumedAt, "consumedAt");
      const result = await pool.query(
        `UPDATE scc_mfa_recovery_codes c SET consumed_at = $4
          WHERE c.principal_id = $1 AND c.recovery_code_hash = $2
            AND c.key_id = $3 AND c.consumed_at IS NULL
            AND EXISTS (
              SELECT 1 FROM scc_mfa_factors f
               WHERE f.principal_id = c.principal_id
                 AND f.factor_type = 'totp'
                 AND f.verified_at IS NOT NULL AND f.disabled_at IS NULL
            )
          RETURNING c.recovery_code_hash`,
        [principal, digest, key, at]
      );
      return result.rowCount === 1;
    },

    async revokeRecoveryCodes({ principalId, revokedAt = new Date() } = {}) {
      const principal = requiredText(principalId, "principalId", 128);
      const at = validDate(revokedAt, "revokedAt");
      const result = await pool.query(
        `UPDATE scc_mfa_recovery_codes SET consumed_at = $2
          WHERE principal_id = $1 AND consumed_at IS NULL
          RETURNING recovery_code_hash`,
        [principal, at]
      );
      return result.rowCount;
    },

    async createServiceIdentity({
      principalId, tenantId, projectId, displayName, createdBy
    } = {}) {
      const serviceId = requiredText(principalId, "principalId", 128);
      const tenant = requiredText(tenantId, "tenantId", 128);
      const project = requiredText(projectId, "projectId", 128);
      const label = requiredText(displayName, "displayName", 200);
      const actor = requiredText(createdBy, "createdBy", 128);
      return scopedTransaction(pool, { tenantId: tenant, projectId: project }, async client => {
        const authorized = await client.query(
          "SELECT 1 FROM scc_tenant_memberships m " +
          "JOIN scc_principals p ON p.principal_id = m.principal_id " +
          "JOIN scc_human_users hu ON hu.principal_id = m.principal_id " +
          "JOIN scc_role_permissions rp ON rp.role_id = m.role_id " +
          "WHERE m.principal_id = $1 AND m.tenant_id = $2 AND m.project_id = $3 " +
          "AND m.status = 'active' AND p.status = 'active' " +
          "AND rp.permission_id = 'identity:manage' LIMIT 1 FOR SHARE OF m",
          [actor, tenant, project]
        );
        if (authorized.rowCount !== 1) return null;
        await client.query(
          "INSERT INTO scc_principals (principal_id, principal_type) VALUES ($1, 'service')",
          [serviceId]
        );
        await client.query(
          "INSERT INTO scc_service_identities (principal_id, tenant_id, project_id, display_name, created_by) " +
          "VALUES ($1, $2, $3, $4, $5)",
          [serviceId, tenant, project, label, actor]
        );
        await client.query(
          "INSERT INTO scc_security_audit_events " +
          "(event_id, actor_principal_id, tenant_id, project_id, event_type, outcome, metadata) " +
          "VALUES ($1, $2, $3, $4, 'identity.service.created', 'success', $5::jsonb)",
          ["service-create-" + randomUUID(), actor, tenant, project, JSON.stringify({ servicePrincipalId: serviceId })]
        );
        return Object.freeze({
          principalId: serviceId, tenantId: tenant, projectId: project, displayName: label
        });
      });
    },

    async createServiceCredential({
      credentialHash, keyId, principalId, scopes, expiresAt, createdBy, rotatedFrom = null
    } = {}) {
      const digest = validDigest(credentialHash, "credentialHash");
      const key = requiredText(keyId, "keyId", 128);
      const serviceId = requiredText(principalId, "principalId", 128);
      const actor = requiredText(createdBy, "createdBy", 128);
      const expiry = validDate(expiresAt, "expiresAt");
      if (expiry.getTime() <= Date.now() || expiry.getTime() > Date.now() + 90 * 24 * 60 * 60 * 1000) {
        throw new RangeError("service credential expiry must be within the next 90 days");
      }
      if (!Array.isArray(scopes) || scopes.length < 1 || scopes.length > 100) {
        throw new RangeError("scopes must contain between 1 and 100 permissions");
      }
      const normalizedScopes = scopes.map((scope, index) => {
        const value = requiredText(scope, "scopes[" + index + "]", 128);
        if (!/^[a-z][a-z0-9:_-]{0,127}$/.test(value) ||
            value === "identity:manage" || value === "identity:invite" ||
            value === "identity:mfa:manage" || value === "identity:service:manage" ||
            value.startsWith("admin:")) {
          throw new TypeError("invalid or prohibited service scope: " + value);
        }
        return value;
      });
      if (new Set(normalizedScopes).size !== normalizedScopes.length) {
        throw new TypeError("service scopes must be unique");
      }
      const previous = rotatedFrom === null ? null : validDigest(rotatedFrom, "rotatedFrom");
      return transaction(pool, async client => {
        const identity = await client.query(
          "SELECT tenant_id, project_id FROM scc_service_identities " +
          "WHERE principal_id = $1 AND disabled_at IS NULL FOR UPDATE",
          [serviceId]
        );
        if (identity.rowCount !== 1) return null;
        const { tenant_id: tenant, project_id: project } = identity.rows[0];
        await client.query(
          "SELECT set_config('scc.tenant_id', $1, true), set_config('scc.project_id', $2, true)",
          [tenant, project]
        );
        const permissions = await client.query(
          "SELECT rp.permission_id FROM scc_tenant_memberships m " +
          "JOIN scc_principals p ON p.principal_id = m.principal_id " +
          "JOIN scc_human_users hu ON hu.principal_id = m.principal_id " +
          "JOIN scc_role_permissions rp ON rp.role_id = m.role_id " +
          "WHERE m.principal_id = $1 AND m.tenant_id = $2 AND m.project_id = $3 " +
          "AND m.status = 'active' AND p.status = 'active' FOR SHARE OF m",
          [actor, tenant, project]
        );
        const granted = new Set(permissions.rows.map(row => row.permission_id));
        if (!granted.has("identity:manage") || normalizedScopes.some(scope => !granted.has(scope))) {
          return null;
        }
        if (previous) {
          const oldCredential = await client.query(
            "SELECT credential_hash FROM scc_service_credentials " +
            "WHERE credential_hash = $1 AND principal_id = $2 AND revoked_at IS NULL FOR UPDATE",
            [previous, serviceId]
          );
          if (oldCredential.rowCount !== 1) return null;
        }
        const inserted = await client.query(
          "INSERT INTO scc_service_credentials " +
          "(credential_hash, key_id, principal_id, scopes, expires_at, rotated_from) " +
          "VALUES ($1, $2, $3, $4::text[], $5, $6) RETURNING credential_hash",
          [digest, key, serviceId, normalizedScopes, expiry, previous]
        );
        if (inserted.rowCount !== 1) return null;
        if (previous) {
          await client.query(
            "UPDATE scc_service_credentials SET revoked_at = NOW() " +
            "WHERE credential_hash = $1 AND principal_id = $2 AND revoked_at IS NULL",
            [previous, serviceId]
          );
        }
        await client.query(
          "INSERT INTO scc_security_audit_events " +
          "(event_id, actor_principal_id, tenant_id, project_id, event_type, outcome, metadata) " +
          "VALUES ($1, $2, $3, $4, 'identity.service_credential.created', 'success', $5::jsonb)",
          ["service-credential-create-" + randomUUID(), actor, tenant, project,
            JSON.stringify({ servicePrincipalId: serviceId, scopes: normalizedScopes })]
        );
        return Object.freeze({
          principalId: serviceId, tenantId: tenant, projectId: project,
          scopes: normalizedScopes, expiresAt: expiry
        });
      });
    },

    async findActiveServiceCredential({ credentialHash, keyId, now = new Date() } = {}) {
      const digest = validDigest(credentialHash, "credentialHash");
      const key = requiredText(keyId, "keyId", 128);
      const at = validDate(now, "now");
      const result = await pool.query(
        "SELECT c.principal_id, c.scopes, c.expires_at, si.tenant_id, si.project_id " +
        "FROM scc_service_credentials c " +
        "JOIN scc_service_identities si ON si.principal_id = c.principal_id " +
        "JOIN scc_principals p ON p.principal_id = c.principal_id " +
        "WHERE c.credential_hash = $1 AND c.key_id = $2 AND c.revoked_at IS NULL " +
        "AND c.expires_at > $3 AND si.disabled_at IS NULL AND p.status = 'active' LIMIT 1",
        [digest, key, at]
      );
      const row = result.rows[0];
      if (!row) return null;
      return Object.freeze({
        principalId: row.principal_id,
        tenantId: row.tenant_id,
        projectId: row.project_id,
        scopes: row.scopes,
        expiresAt: row.expires_at
      });
    },

    async touchServiceCredential({ credentialHash, keyId, now = new Date() } = {}) {
      const digest = validDigest(credentialHash, "credentialHash");
      const key = requiredText(keyId, "keyId", 128);
      const at = validDate(now, "now");
      const result = await pool.query(
        "UPDATE scc_service_credentials c SET last_used_at = $3 " +
        "FROM scc_service_identities si, scc_principals p " +
        "WHERE c.credential_hash = $1 AND c.key_id = $2 AND c.revoked_at IS NULL " +
        "AND c.expires_at > $3 AND si.principal_id = c.principal_id " +
        "AND si.disabled_at IS NULL AND p.principal_id = c.principal_id AND p.status = 'active' " +
        "RETURNING c.credential_hash",
        [digest, key, at]
      );
      return result.rowCount === 1;
    },

    async revokeServiceCredential({
      credentialHash, keyId, revokedBy, revokedAt = new Date()
    } = {}) {
      const digest = validDigest(credentialHash, "credentialHash");
      const key = requiredText(keyId, "keyId", 128);
      const actor = requiredText(revokedBy, "revokedBy", 128);
      const at = validDate(revokedAt, "revokedAt");
      return transaction(pool, async client => {
        const credential = await client.query(
          "SELECT c.principal_id, si.tenant_id, si.project_id " +
          "FROM scc_service_credentials c JOIN scc_service_identities si ON si.principal_id = c.principal_id " +
          "WHERE c.credential_hash = $1 AND c.key_id = $2 AND c.revoked_at IS NULL FOR UPDATE OF c",
          [digest, key]
        );
        if (credential.rowCount !== 1) return false;
        const { tenant_id: tenant, project_id: project } = credential.rows[0];
        await client.query(
          "SELECT set_config('scc.tenant_id', $1, true), set_config('scc.project_id', $2, true)",
          [tenant, project]
        );
        const authorized = await client.query(
          "SELECT 1 FROM scc_tenant_memberships m " +
          "JOIN scc_principals p ON p.principal_id = m.principal_id " +
          "JOIN scc_human_users hu ON hu.principal_id = m.principal_id " +
          "JOIN scc_role_permissions rp ON rp.role_id = m.role_id " +
          "WHERE m.principal_id = $1 AND m.tenant_id = $2 AND m.project_id = $3 " +
          "AND m.status = 'active' AND p.status = 'active' AND rp.permission_id = 'identity:manage' LIMIT 1 FOR SHARE OF m",
          [actor, tenant, project]
        );
        if (authorized.rowCount !== 1) return false;
        const updated = await client.query(
          "UPDATE scc_service_credentials SET revoked_at = $3 " +
          "WHERE credential_hash = $1 AND key_id = $2 AND revoked_at IS NULL RETURNING credential_hash",
          [digest, key, at]
        );
        if (updated.rowCount !== 1) return false;
        await client.query(
          "INSERT INTO scc_security_audit_events " +
          "(event_id, actor_principal_id, tenant_id, project_id, event_type, outcome, metadata) " +
          "VALUES ($1, $2, $3, $4, 'identity.service_credential.revoked', 'success', $5::jsonb)",
          ["service-credential-revoke-" + randomUUID(), actor, tenant, project,
            JSON.stringify({ servicePrincipalId: credential.rows[0].principal_id })]
        );
        return true;
      });
    },

    async disableServiceIdentity({ principalId, disabledBy, disabledAt = new Date() } = {}) {
      const serviceId = requiredText(principalId, "principalId", 128);
      const actor = requiredText(disabledBy, "disabledBy", 128);
      const at = validDate(disabledAt, "disabledAt");
      return transaction(pool, async client => {
        const identity = await client.query(
          "SELECT tenant_id, project_id FROM scc_service_identities " +
          "WHERE principal_id = $1 AND disabled_at IS NULL FOR UPDATE",
          [serviceId]
        );
        if (identity.rowCount !== 1) return false;
        const { tenant_id: tenant, project_id: project } = identity.rows[0];
        await client.query(
          "SELECT set_config('scc.tenant_id', $1, true), set_config('scc.project_id', $2, true)",
          [tenant, project]
        );
        const authorized = await client.query(
          "SELECT 1 FROM scc_tenant_memberships m " +
          "JOIN scc_principals p ON p.principal_id = m.principal_id " +
          "JOIN scc_human_users hu ON hu.principal_id = m.principal_id " +
          "JOIN scc_role_permissions rp ON rp.role_id = m.role_id " +
          "WHERE m.principal_id = $1 AND m.tenant_id = $2 AND m.project_id = $3 " +
          "AND m.status = 'active' AND p.status = 'active' AND rp.permission_id = 'identity:manage' LIMIT 1",
          [actor, tenant, project]
        );
        if (authorized.rowCount !== 1) return false;
        await client.query(
          "UPDATE scc_service_identities SET disabled_at = $2 WHERE principal_id = $1",
          [serviceId, at]
        );
        await client.query(
          "UPDATE scc_service_credentials SET revoked_at = $2 WHERE principal_id = $1 AND revoked_at IS NULL",
          [serviceId, at]
        );
        await client.query(
          "UPDATE scc_principals SET status = 'disabled' WHERE principal_id = $1",
          [serviceId]
        );
        await client.query(
          "INSERT INTO scc_security_audit_events " +
          "(event_id, actor_principal_id, tenant_id, project_id, event_type, outcome, metadata) " +
          "VALUES ($1, $2, $3, $4, 'identity.service.disabled', 'success', $5::jsonb)",
          ["service-disable-" + randomUUID(), actor, tenant, project,
            JSON.stringify({ servicePrincipalId: serviceId })]
        );
        return true;
      });
    },

    /** Return live identity references before an operator retires a key version. */
    async inspectKeyUsage({ keyIds, now = new Date() } = {}) {
      if (!Array.isArray(keyIds) || keyIds.length < 1 || keyIds.length > 32) {
        throw new RangeError("keyIds must contain between 1 and 32 versions");
      }
      const keys = keyIds.map((keyId, index) => requiredText(keyId, "keyIds[" + index + "]", 128));
      if (new Set(keys).size !== keys.length) throw new TypeError("keyIds must be unique");
      const at = validDate(now, "now");
      const result = await pool.query(
        `SELECT key_id, purpose, COUNT(*)::integer AS active_count
           FROM (
             SELECT key_id, 'human_session' AS purpose FROM scc_auth_sessions
              WHERE key_id = ANY($1::text[]) AND revoked_at IS NULL AND expires_at > $2
             UNION ALL
             SELECT key_id, 'password_reset' AS purpose FROM scc_password_reset_tokens
              WHERE key_id = ANY($1::text[]) AND consumed_at IS NULL AND expires_at > $2
             UNION ALL
             SELECT key_id, 'email_verification' AS purpose FROM scc_email_verification_tokens
              WHERE key_id = ANY($1::text[]) AND consumed_at IS NULL AND expires_at > $2
             UNION ALL
             SELECT key_id, 'mfa_recovery_code' AS purpose FROM scc_mfa_recovery_codes
              WHERE key_id = ANY($1::text[]) AND consumed_at IS NULL
             UNION ALL
             SELECT key_id, 'service_credential' AS purpose FROM scc_service_credentials
              WHERE key_id = ANY($1::text[]) AND revoked_at IS NULL AND expires_at > $2
             UNION ALL
             SELECT encryption_key_id AS key_id, 'mfa_encryption' AS purpose FROM scc_mfa_factors
              WHERE encryption_key_id = ANY($1::text[]) AND disabled_at IS NULL
           ) live_refs
          GROUP BY key_id, purpose
          ORDER BY key_id, purpose`,
        [keys, at]
      );
      return Object.freeze(result.rows.map(row => Object.freeze({
        keyId: row.key_id,
        purpose: row.purpose,
        activeCount: Number(row.active_count)
      })));
    },

    async recordSecurityEvent({
      eventId, actorPrincipalId = null, tenantId = null, projectId = null,
      eventType, outcome, correlationId = null, metadata = {}
    } = {}) {
      const event = requiredText(eventId, "eventId", 128);
      const actor = actorPrincipalId === null ? null : requiredText(actorPrincipalId, "actorPrincipalId", 128);
      const tenant = tenantId === null ? null : requiredText(tenantId, "tenantId", 128);
      const project = projectId === null ? null : requiredText(projectId, "projectId", 128);
      if ((tenant === null) !== (project === null)) throw new TypeError("tenantId and projectId must be supplied together");
      const type = requiredText(eventType, "eventType", 128);
      if (!["success", "denied", "failure"].includes(outcome)) throw new TypeError("invalid audit outcome");
      const correlation = correlationId === null ? null : requiredText(correlationId, "correlationId", 128);
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
        throw new TypeError("metadata must be an object");
      }
      const serialized = JSON.stringify(metadata);
      if (Buffer.byteLength(serialized, "utf8") > 8192) throw new RangeError("metadata exceeds 8192 bytes");

      await pool.query(
        `INSERT INTO scc_security_audit_events
           (event_id, actor_principal_id, tenant_id, project_id, event_type,
            outcome, correlation_id, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
        [event, actor, tenant, project, type, outcome, correlation, serialized]
      );
      return { eventId: event };
    }
  });
}
