import { randomUUID } from "node:crypto";

function requiredText(value, name, max = 256, min = 1) {
  if (typeof value !== "string" || value.trim().length < min || value.length > max) {
    throw new TypeError(name + " must be a string of " + min + "-" + max + " characters");
  }
  return value.trim();
}

function validHash(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
    throw new TypeError("payloadHash must be a SHA-256 hex digest");
  }
  return value;
}

function validExpiry(value, maxTtlMs) {
  const date = value instanceof Date ? value : new Date(value);
  const timestamp = date.getTime();
  if (!Number.isFinite(timestamp)) throw new TypeError("expiresAt must be a valid date");
  if (timestamp <= Date.now()) throw new RangeError("expiresAt must be in the future");
  if (timestamp - Date.now() > maxTtlMs) throw new RangeError("approval expiry exceeds the configured maximum TTL");
  return date.toISOString();
}

async function scoped(pool, scope, operation) {
  const tenantId = requiredText(scope?.tenantId, "tenantId");
  const projectId = requiredText(scope?.projectId, "projectId");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT set_config('scc.tenant_id', $1, true), set_config('scc.project_id', $2, true)",
      [tenantId, projectId]
    );
    const value = await operation(client, { tenantId, projectId });
    await client.query("COMMIT");
    return value;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* preserve original */ }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Durable approval authority.
 * authorize must verify the principal against authenticated application identity
 * and enforce the requested permission for the tenant/project scope.
 */
export function createPostgresApprovalStore({ pool, authorize, maxTtlMs = 24 * 60 * 60 * 1000, id = randomUUID } = {}) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A pg-compatible pool is required");
  if (typeof authorize !== "function") throw new TypeError("An authorization callback is required");
  if (!Number.isInteger(maxTtlMs) || maxTtlMs < 1000 || maxTtlMs > 7 * 24 * 60 * 60 * 1000) {
    throw new RangeError("maxTtlMs must be between 1 second and 7 days");
  }
  if (typeof id !== "function") throw new TypeError("id must be a function");

  async function permitted({ principalId, permission, tenantId, projectId }) {
    const allowed = await authorize({
      principalId: requiredText(principalId, "principalId", 128),
      permission,
      tenantId: requiredText(tenantId, "tenantId"),
      projectId: requiredText(projectId, "projectId")
    });
    return allowed === true;
  }

  async function appendEvent(client, scope, requestId, eventType, actorId, reason = null) {
    await client.query(
      `INSERT INTO scc_approval_events
         (tenant_id, project_id, event_id, request_id, event_type, actor_id, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [scope.tenantId, scope.projectId, id(), requestId, eventType, actorId, reason]
    );
  }

  return Object.freeze({
    async createRequest({
      tenantId, projectId, requestId = id(), action, target, payloadHash,
      requesterId, expiresAt
    } = {}) {
      const scope = { tenantId, projectId };
      const actor = requiredText(requesterId, "requesterId", 128);
      const request = requiredText(requestId, "requestId", 128);
      const actionValue = requiredText(action, "action", 128);
      const targetValue = requiredText(target, "target", 512);
      const hash = validHash(payloadHash);
      const expiry = validExpiry(expiresAt, maxTtlMs);
      if (!await permitted({ principalId: actor, permission: "approvals:request", ...scope })) {
        return { status: "forbidden" };
      }
      return scoped(pool, scope, async (client, bound) => {
        const inserted = await client.query(
          `INSERT INTO scc_approval_requests
             (tenant_id, project_id, request_id, action, target, payload_hash, requester_id, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (tenant_id, project_id, request_id) DO NOTHING
           RETURNING status`,
          [bound.tenantId, bound.projectId, request, actionValue, targetValue, hash, actor, expiry]
        );
        if (inserted.rowCount === 1) {
          await appendEvent(client, bound, request, "requested", actor);
          return { status: "pending", requestId: request };
        }
        const prior = await client.query(
          `SELECT action, target, payload_hash, requester_id, expires_at
             FROM scc_approval_requests
            WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3`,
          [bound.tenantId, bound.projectId, request]
        );
        const row = prior.rows[0];
        const same = row && row.action === actionValue && row.target === targetValue &&
          row.payload_hash === hash && row.requester_id === actor &&
          new Date(row.expires_at).getTime() === new Date(expiry).getTime();
        return { status: same ? "already_exists" : "request_id_conflict", requestId: request };
      });
    },

    async decide({
      tenantId, projectId, requestId, approverId, decision, reason
    } = {}) {
      const scope = { tenantId, projectId };
      const actor = requiredText(approverId, "approverId", 128);
      const request = requiredText(requestId, "requestId", 128);
      const note = requiredText(reason, "reason", 1000, 12);
      if (!["approve", "deny"].includes(decision)) throw new TypeError("decision must be approve or deny");
      if (!await permitted({ principalId: actor, permission: "approvals:decide", ...scope })) {
        return { status: "forbidden" };
      }
      return scoped(pool, scope, async (client, bound) => {
        const selected = await client.query(
          `SELECT requester_id, status, (expires_at <= NOW()) AS expired
             FROM scc_approval_requests
            WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3
            FOR UPDATE`,
          [bound.tenantId, bound.projectId, request]
        );
        const row = selected.rows[0];
        if (!row) return { status: "not_found" };
        if (row.requester_id === actor) return { status: "self_approval_denied" };
        if (row.status !== "pending") return { status: row.status === "expired" ? "expired" : "already_decided" };
        if (row.expired) {
          await client.query(
            "UPDATE scc_approval_requests SET status = 'expired', updated_at = NOW(), decided_at = NOW() WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3",
            [bound.tenantId, bound.projectId, request]
          );
          await appendEvent(client, bound, request, "expired", actor, "Approval request expired before decision");
          return { status: "expired" };
        }
        const next = decision === "approve" ? "approved" : "denied";
        await client.query(
          "UPDATE scc_approval_requests SET status = $4, updated_at = NOW(), decided_at = NOW() WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3",
          [bound.tenantId, bound.projectId, request, next]
        );
        await appendEvent(client, bound, request, next, actor, note);
        return { status: next, requestId: request };
      });
    },

    async consume({
      tenantId, projectId, requestId, consumerId, action, target, payloadHash
    } = {}) {
      const scope = { tenantId, projectId };
      const actor = requiredText(consumerId, "consumerId", 128);
      const request = requiredText(requestId, "requestId", 128);
      const actionValue = requiredText(action, "action", 128);
      const targetValue = requiredText(target, "target", 512);
      const hash = validHash(payloadHash);
      if (!await permitted({ principalId: actor, permission: "approvals:consume", ...scope })) {
        return { status: "forbidden" };
      }
      return scoped(pool, scope, async (client, bound) => {
        const selected = await client.query(
          `SELECT action, target, payload_hash, status, (expires_at <= NOW()) AS expired
             FROM scc_approval_requests
            WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3
            FOR UPDATE`,
          [bound.tenantId, bound.projectId, request]
        );
        const row = selected.rows[0];
        if (!row) return { status: "not_found" };
        if (row.action !== actionValue || row.target !== targetValue || row.payload_hash !== hash) {
          return { status: "payload_or_scope_mismatch" };
        }
        if (row.status === "consumed") return { status: "already_consumed" };
        if (row.status === "denied") return { status: "denied" };
        if (row.status === "expired" || row.expired) {
          if (row.status !== "expired") {
            await client.query(
              "UPDATE scc_approval_requests SET status = 'expired', decided_at = COALESCE(decided_at, NOW()), updated_at = NOW() WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3",
              [bound.tenantId, bound.projectId, request]
            );
            await appendEvent(client, bound, request, "expired", actor, "Approval expired before use");
          }
          return { status: "expired" };
        }
        if (row.status !== "approved") return { status: "not_approved" };
        const updated = await client.query(
          `UPDATE scc_approval_requests
              SET status = 'consumed', consumed_at = NOW(), updated_at = NOW()
            WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3
              AND status = 'approved' AND expires_at > NOW()
            RETURNING request_id`,
          [bound.tenantId, bound.projectId, request]
        );
        if (updated.rowCount !== 1) return { status: "expired_or_unavailable" };
        await appendEvent(client, bound, request, "consumed", actor);
        return { status: "consumed", requestId: request };
      });
    },

    async listPending({ tenantId, projectId, readerId, limit = 50 } = {}) {
      const scope = { tenantId, projectId };
      const actor = requiredText(readerId, "readerId", 128);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new RangeError("limit must be 1-100");
      }
      if (!await permitted({ principalId: actor, permission: "approvals:inbox:read", ...scope })) {
        return { status: "forbidden", requests: [] };
      }
      return scoped(pool, scope, async (client, bound) => {
        const result = await client.query(
          `SELECT request_id, action, target, payload_hash, requester_id, status, expires_at, created_at
             FROM scc_approval_requests
            WHERE tenant_id = $1 AND project_id = $2
              AND status = 'pending' AND expires_at > NOW()
            ORDER BY expires_at ASC, created_at ASC
            LIMIT $3`,
          [bound.tenantId, bound.projectId, limit]
        );
        return {
          status: "ok",
          requests: result.rows.map(row => ({
            requestId: row.request_id, action: row.action, target: row.target,
            payloadHash: row.payload_hash, requesterId: row.requester_id,
            status: row.status, expiresAt: row.expires_at, createdAt: row.created_at
          }))
        };
      });
    },

    async listEvents({ tenantId, projectId, requestId, readerId } = {}) {
      const scope = { tenantId, projectId };
      const request = requiredText(requestId, "requestId", 128);
      const actor = requiredText(readerId, "readerId", 128);
      if (!await permitted({ principalId: actor, permission: "approvals:audit:read", ...scope })) {
        return { status: "forbidden", events: [] };
      }
      return scoped(pool, scope, async (client, bound) => {
        const result = await client.query(
          `SELECT event_id, event_type, actor_id, reason, created_at
             FROM scc_approval_events
            WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3
            ORDER BY created_at ASC, event_id ASC`,
          [bound.tenantId, bound.projectId, request]
        );
        return {
          status: "ok",
          events: result.rows.map(row => ({
            eventId: row.event_id, eventType: row.event_type, actorId: row.actor_id,
            reason: row.reason, createdAt: row.created_at
          }))
        };
      });
    }
  });
}
