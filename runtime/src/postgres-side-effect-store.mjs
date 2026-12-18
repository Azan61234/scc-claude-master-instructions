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

function safeErrorCode(value) {
  return typeof value === "string" && /^[A-Z0-9_.-]{1,100}$/i.test(value)
    ? value : "SIDE_EFFECT_OUTCOME_UNKNOWN";
}

/**
 * PostgreSQL ledger for external side effects. It binds operations to the active
 * task lease and fencing token. Started rows are never auto-reclaimed because
 * the remote side effect may have happened before a process crash.
 */
export function createPostgresSideEffectStore({ pool } = {}) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A pg-compatible pool is required");

  return Object.freeze({
    async begin({ tenantId, projectId, planId, taskId, workerId, toolName, idempotencyKey, requestHash, fencingToken, maxIdempotencyAgeMs = null }) {
      validText(planId, "planId");
      validText(taskId, "taskId");
      validText(workerId, "workerId");
      validText(toolName, "toolName", 64);
      validText(idempotencyKey, "idempotencyKey", 256);
      if (typeof requestHash !== "string" || !/^[a-f0-9]{64}$/.test(requestHash)) throw new TypeError("requestHash must be a SHA-256 hex digest");
      if (maxIdempotencyAgeMs !== null && (!Number.isInteger(maxIdempotencyAgeMs) || maxIdempotencyAgeMs < 1)) {
        throw new RangeError("maxIdempotencyAgeMs must be a positive integer");
      }
      const fence = validFence(fencingToken);
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const lease = await client.query(
          `SELECT 1 FROM scc_task_runs
            WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4
              AND worker_lease_owner = $5 AND fencing_token = $6
              AND status = 'running' AND worker_lease_until > NOW()
            FOR UPDATE`,
          [scope.tenantId, scope.projectId, planId, taskId, workerId, fence]
        );
        if (!lease.rows[0]) return { status: "stale_fence" };

        const inserted = await client.query(
          `INSERT INTO scc_side_effect_operations
             (tenant_id, project_id, tool_name, idempotency_key, request_hash, plan_id, task_id, worker_id, fencing_token, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'started')
           ON CONFLICT (tenant_id, project_id, tool_name, idempotency_key) DO NOTHING
           RETURNING status, result_reference`,
          [scope.tenantId, scope.projectId, toolName, idempotencyKey, requestHash, planId, taskId, workerId, fence]
        );
        if (inserted.rows[0]) return { status: "acquired" };
        const existing = await client.query(
          `SELECT request_hash, status, result_reference, created_at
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
        if (row.status === "retryable") {
          if (maxIdempotencyAgeMs !== null) {
            const age = await client.query(
              "SELECT ($1::timestamptz <= NOW() - ($2::double precision * INTERVAL '1 millisecond')) AS expired",
              [row.created_at, maxIdempotencyAgeMs]
            );
            if (age.rows[0]?.expired) return { status: "provider_key_expired" };
          }
          const reclaimed = await client.query(
            `UPDATE scc_side_effect_operations
                SET plan_id = $5, task_id = $6, worker_id = $7, fencing_token = $8,
                    status = 'started', error_code = NULL, result_reference = NULL,
                    completed_at = NULL, updated_at = NOW()
              WHERE tenant_id = $1 AND project_id = $2 AND tool_name = $3
                AND idempotency_key = $4 AND status = 'retryable'
              RETURNING status`,
            [scope.tenantId, scope.projectId, toolName, idempotencyKey, planId, taskId, workerId, fence]
          );
          return reclaimed.rowCount === 1 ? { status: "acquired" } : { status: "unavailable" };
        }
        return { status: "in_progress_or_unknown" };
      });
    },

    async complete({ tenantId, projectId, toolName, idempotencyKey, planId, taskId, workerId, fencingToken, resultReference = null }) {
      const fence = validFence(fencingToken);
      if (resultReference !== null) validText(resultReference, "resultReference", 512);
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `UPDATE scc_side_effect_operations AS operation
              SET status = 'succeeded', result_reference = $9, error_code = NULL,
                  completed_at = NOW(), updated_at = NOW()
            WHERE operation.tenant_id = $1 AND operation.project_id = $2 AND operation.tool_name = $3
              AND operation.idempotency_key = $4 AND operation.plan_id = $5 AND operation.task_id = $6
              AND operation.worker_id = $7 AND operation.fencing_token = $8 AND operation.status = 'started'
              AND EXISTS (
                SELECT 1 FROM scc_task_runs AS task
                 WHERE task.tenant_id = operation.tenant_id AND task.project_id = operation.project_id
                   AND task.plan_id = operation.plan_id AND task.task_id = operation.task_id
                   AND task.worker_lease_owner = operation.worker_id
                   AND task.fencing_token = operation.fencing_token
                   AND task.status = 'running' AND task.worker_lease_until > NOW()
              )
            RETURNING operation.status`,
          [scope.tenantId, scope.projectId, toolName, idempotencyKey, planId, taskId, workerId, fence, resultReference]
        );
        return result.rowCount === 1;
      });
    },

    async abortBeforeExecution({ tenantId, projectId, toolName, idempotencyKey, planId, taskId, workerId, fencingToken, errorCode = "WRITE_AUTHORIZATION_NOT_CONSUMED" }) {
      const fence = validFence(fencingToken);
      validText(planId, "planId");
      validText(taskId, "taskId");
      validText(workerId, "workerId");
      validText(toolName, "toolName", 64);
      validText(idempotencyKey, "idempotencyKey", 256);
      const safeCode = safeErrorCode(errorCode);
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `UPDATE scc_side_effect_operations AS operation
              SET status = 'retryable', error_code = $9, completed_at = NULL, updated_at = NOW()
            WHERE operation.tenant_id = $1 AND operation.project_id = $2
              AND operation.tool_name = $3 AND operation.idempotency_key = $4
              AND operation.plan_id = $5 AND operation.task_id = $6
              AND operation.worker_id = $7 AND operation.fencing_token = $8
              AND operation.status = 'started'
              AND EXISTS (
                SELECT 1 FROM scc_task_runs AS task
                 WHERE task.tenant_id = operation.tenant_id AND task.project_id = operation.project_id
                   AND task.plan_id = operation.plan_id AND task.task_id = operation.task_id
                   AND task.worker_lease_owner = operation.worker_id
                   AND task.fencing_token = operation.fencing_token
                   AND task.status = 'running' AND task.worker_lease_until > NOW()
              )
            RETURNING operation.status`,
          [scope.tenantId, scope.projectId, toolName, idempotencyKey, planId, taskId, workerId, fence, safeCode]
        );
        return result.rowCount === 1;
      });
    },

    async markIndeterminate({ tenantId, projectId, toolName, idempotencyKey, fencingToken, errorCode = "SIDE_EFFECT_OUTCOME_UNKNOWN" }) {
      const fence = validFence(fencingToken);
      const safeCode = safeErrorCode(errorCode);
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
