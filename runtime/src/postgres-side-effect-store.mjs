async function scoped(pool, scope, operation) {
  const tenantId = typeof scope?.tenantId === "string" ? scope.tenantId.trim() : "";
  const projectId = typeof scope?.projectId === "string" ? scope.projectId.trim() : "";
  if (!tenantId || !projectId) throw new TypeError("tenantId and projectId are required");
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

function validFence(value) {
  const fence = typeof value === "bigint" ? value.toString() : String(value ?? "");
  if (!/^[1-9][0-9]*$/.test(fence)) throw new TypeError("A positive fencingToken is required");
  return fence;
}

function validText(value, name, max = 256) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new TypeError(name + " must be a non-empty string of at most " + max + " characters");
  }
  return value;
}

/**
 * PostgreSQL ledger for external side effects. A duplicate key with a matching
 * request hash is never executed twice. Started rows are intentionally not
 * auto-reclaimed because the remote side effect may have happened before a crash.
 */
export function createPostgresSideEffectStore({ pool } = {}) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A pg-compatible pool is required");

  return Object.freeze({
    async begin({ tenantId, projectId, toolName, idempotencyKey, requestHash, taskId, fencingToken }) {
      validText(toolName, "toolName", 64);
      validText(idempotencyKey, "idempotencyKey", 256);
      validText(taskId, "taskId", 256);
      if (typeof requestHash !== "string" || !/^[a-f0-9]{64}$/.test(requestHash)) throw new TypeError("requestHash must be a SHA-256 hex digest");
      const fence = validFence(fencingToken);
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const inserted = await client.query(
          `INSERT INTO scc_side_effect_operations
             (tenant_id, project_id, tool_name, idempotency_key, request_hash, task_id, fencing_token, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'started')
           ON CONFLICT (tenant_id, project_id, tool_name, idempotency_key) DO NOTHING
           RETURNING status, result_reference`,
          [scope.tenantId, scope.projectId, toolName, idempotencyKey, requestHash, taskId, fence]
        );
        if (inserted.rows[0]) return { status: "acquired" };
        const existing = await client.query(
          `SELECT request_hash, status, result_reference
             FROM scc_side_effect_operations
            WHERE tenant_id = $1 AND project_id = $2 AND tool_name = $3 AND idempotency_key = $4
            FOR UPDATE`,
          [scope.tenantId, scope.projectId, toolName, idempotencyKey]
        );
        const row = existing.rows[0];
        if (!row) return { status: "unavailable" };
        if (row.request_hash !== requestHash) return { status: "key_conflict" };
        if (row.status === "succeeded") return { status: "replayed", resultReference: row.result_reference };
        if (row.status === "indeterminate") return { status: "indeterminate" };
        return { status: "in_progress_or_unknown" };
      });
    },

    async complete({ tenantId, projectId, toolName, idempotencyKey, fencingToken, resultReference = null }) {
      const fence = validFence(fencingToken);
      if (resultReference !== null) validText(resultReference, "resultReference", 512);
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `UPDATE scc_side_effect_operations
              SET status = 'succeeded', result_reference = $6, error_code = NULL,
                  completed_at = NOW(), updated_at = NOW()
            WHERE tenant_id = $1 AND project_id = $2 AND tool_name = $3
              AND idempotency_key = $4 AND fencing_token = $5 AND status = 'started'
            RETURNING status`,
          [scope.tenantId, scope.projectId, toolName, idempotencyKey, fence, resultReference]
        );
        return result.rowCount === 1;
      });
    },

    async markIndeterminate({ tenantId, projectId, toolName, idempotencyKey, fencingToken, errorCode = "SIDE_EFFECT_OUTCOME_UNKNOWN" }) {
      const fence = validFence(fencingToken);
      const safeCode = typeof errorCode === "string" && /^[A-Z0-9_.-]{1,100}$/i.test(errorCode)
        ? errorCode : "SIDE_EFFECT_OUTCOME_UNKNOWN";
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `UPDATE scc_side_effect_operations
              SET status = 'indeterminate', error_code = $6, updated_at = NOW()
            WHERE tenant_id = $1 AND project_id = $2 AND tool_name = $3
              AND idempotency_key = $4 AND fencing_token = $5 AND status = 'started'
            RETURNING status`,
          [scope.tenantId, scope.projectId, toolName, idempotencyKey, fence, safeCode]
        );
        return result.rowCount === 1;
      });
    }
  });
}
