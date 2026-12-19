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

  return Object.freeze({
    async createHumanIdentity({ principalId, email, passwordHash = null, mfaRequired = false } = {}) {
      const principal = requiredText(principalId, "principalId", 128);
      const normalizedEmail = validEmail(email);
      if (passwordHash !== null &&
          (typeof passwordHash !== "string" || passwordHash.length < 20 || passwordHash.length > 512)) {
        throw new TypeError("passwordHash must be a valid encoded password hash or null");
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

    async findActiveSession({ sessionHash, keyId, now = new Date() } = {}) {
      const digest = validDigest(sessionHash, "sessionHash");
      const key = requiredText(keyId, "keyId", 128);
      const at = validDate(now, "now");
      const result = await pool.query(
        `SELECT s.session_hash, s.key_id, s.principal_id, s.created_at,
                s.last_seen_at, s.expires_at, s.rotated_from
           FROM scc_auth_sessions s
           JOIN scc_principals p ON p.principal_id = s.principal_id
          WHERE s.session_hash = $1 AND s.key_id = $2
            AND s.revoked_at IS NULL AND s.expires_at > $3
            AND p.status = 'active'
          LIMIT 1`,
        [digest, key, at]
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
