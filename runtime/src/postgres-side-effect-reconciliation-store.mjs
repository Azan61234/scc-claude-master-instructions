function requiredText(value, name, max = 256, min = 1) {
  if (typeof value !== "string" || value.trim().length < min || value.length > max) {
    throw new TypeError(name + " must be a string of " + min + "-" + max + " characters");
  }
  return value.trim();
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

function mapPending(row) {
  return {
    toolName: row.tool_name,
    idempotencyKey: row.idempotency_key,
    planId: row.plan_id,
    taskId: row.task_id,
    status: row.status,
    errorCode: row.error_code,
    createdAt: row.created_at
  };
}

/**
 * Operator-facing reconciliation store.
 * operatorId must be supplied by authenticated application context, never by a model.
 * A task row is locked before its side-effect row to preserve the worker's lock order.
 */
export function createPostgresSideEffectReconciliationStore({ pool } = {}) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A pg-compatible pool is required");

  return Object.freeze({
    async listPending({ tenantId, projectId, limit = 50 } = {}) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be 1-100");
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `SELECT tool_name, idempotency_key, plan_id, task_id, status, error_code, created_at
             FROM scc_side_effect_operations
            WHERE tenant_id = $1 AND project_id = $2
              AND status IN ('started', 'indeterminate')
            ORDER BY created_at ASC
            LIMIT $3`,
          [scope.tenantId, scope.projectId, limit]
        );
        return result.rows.map(mapPending);
      });
    },

    async listEvents({ tenantId, projectId, toolName, idempotencyKey } = {}) {
      requiredText(toolName, "toolName", 64);
      requiredText(idempotencyKey, "idempotencyKey");
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `SELECT resolution_id, outcome, operator_id, reason, evidence_reference, resolved_at
             FROM scc_side_effect_reconciliation_events
            WHERE tenant_id = $1 AND project_id = $2 AND tool_name = $3 AND idempotency_key = $4
            ORDER BY resolved_at ASC`,
          [scope.tenantId, scope.projectId, toolName, idempotencyKey]
        );
        return result.rows.map(row => ({
          resolutionId: row.resolution_id,
          outcome: row.outcome,
          operatorId: row.operator_id,
          reason: row.reason,
          evidenceReference: row.evidence_reference,
          resolvedAt: row.resolved_at
        }));
      });
    },

    async reconcile({
      tenantId, projectId, planId, taskId, toolName, idempotencyKey,
      resolutionId, outcome, operatorId, reason, evidenceReference
    } = {}) {
      requiredText(planId, "planId");
      requiredText(taskId, "taskId");
      requiredText(toolName, "toolName", 64);
      requiredText(idempotencyKey, "idempotencyKey");
      requiredText(resolutionId, "resolutionId", 128);
      requiredText(operatorId, "operatorId", 128);
      requiredText(reason, "reason", 2000, 12);
      requiredText(evidenceReference, "evidenceReference", 512);
      if (!["confirmed_succeeded", "confirmed_not_executed"].includes(outcome)) {
        throw new TypeError("outcome must be confirmed_succeeded or confirmed_not_executed");
      }

      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        // Serialize reuse of a resolution ID even when callers target different tasks.
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [scope.tenantId + ":" + scope.projectId + ":" + resolutionId]
        );
        const findPriorResolution = async () => client.query(
          `SELECT tool_name, idempotency_key, plan_id, task_id, outcome, operator_id,
                  reason, evidence_reference
             FROM scc_side_effect_reconciliation_events
            WHERE tenant_id = $1 AND project_id = $2 AND resolution_id = $3`,
          [scope.tenantId, scope.projectId, resolutionId]
        );
        const priorResult = await findPriorResolution();
        if (priorResult.rows[0]) {
          const row = priorResult.rows[0];
          const same = row.tool_name === toolName && row.idempotency_key === idempotencyKey &&
            row.plan_id === planId && row.task_id === taskId && row.outcome === outcome &&
            row.operator_id === operatorId && row.reason === reason &&
            row.evidence_reference === evidenceReference;
          return { status: same ? "already_resolved" : "resolution_id_conflict" };
        }

        // Keep lock ordering consistent with task execution: task first, operation second.
        const task = await client.query(
          `SELECT status, specialist_id,
                    (status = 'running' AND worker_lease_until > NOW()) AS lease_active
             FROM scc_task_runs
            WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4
            FOR UPDATE`,
          [scope.tenantId, scope.projectId, planId, taskId]
        );
        if (!task.rows[0]) return { status: "task_not_found" };
        if (task.rows[0].lease_active) return { status: "active_execution" };

        // Recheck after locking the task to make concurrent identical resolutions idempotent.
        const lockedPrior = await findPriorResolution();
        if (lockedPrior.rows[0]) {
          const row = lockedPrior.rows[0];
          const same = row.tool_name === toolName && row.idempotency_key === idempotencyKey &&
            row.plan_id === planId && row.task_id === taskId && row.outcome === outcome &&
            row.operator_id === operatorId && row.reason === reason &&
            row.evidence_reference === evidenceReference;
          return { status: same ? "already_resolved" : "resolution_id_conflict" };
        }

        const operation = await client.query(
          `SELECT request_hash, status, plan_id, task_id
             FROM scc_side_effect_operations
            WHERE tenant_id = $1 AND project_id = $2 AND tool_name = $3 AND idempotency_key = $4
            FOR UPDATE`,
          [scope.tenantId, scope.projectId, toolName, idempotencyKey]
        );
        const row = operation.rows[0];
        if (!row) return { status: "operation_not_found" };
        if (row.plan_id !== planId || row.task_id !== taskId) return { status: "task_mismatch" };
        if (!["started", "indeterminate"].includes(row.status)) return { status: "not_reconcilable" };

        if (outcome === "confirmed_not_executed" && task.rows[0].status === "succeeded") {
          return { status: "task_already_succeeded" };
        }
        if (outcome === "confirmed_not_executed" && task.rows[0].status === "dead_lettered") {
          return { status: "task_dead_lettered" };
        }

        // A confirmed success also requeues a non-terminal task so its next worker
        // can consume the stored result and continue without repeating the remote write.
        // Never revive already-succeeded or dead-lettered tasks.
        if (!["succeeded", "dead_lettered"].includes(task.rows[0].status)) {
          if (!["queued", "running", "failed", "cancelled"].includes(task.rows[0].status)) {
            return { status: "task_state_not_recoverable" };
          }
          const requeued = await client.query(
            `UPDATE scc_task_runs
                SET status = 'queued', error_code = NULL, next_attempt_at = NULL,
                    failure_category = NULL, dead_lettered_at = NULL, finished_at = NULL,
                    worker_lease_owner = NULL, worker_lease_until = NULL, updated_at = NOW()
              WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4
                AND (status IN ('queued', 'failed', 'cancelled') OR
                     (status = 'running' AND (worker_lease_until IS NULL OR worker_lease_until <= NOW())))
              RETURNING task_id`,
            [scope.tenantId, scope.projectId, planId, taskId]
          );
          if (requeued.rowCount !== 1) return { status: "task_state_changed" };

          const dispatchKey = "side-effect-reconcile:" + resolutionId;
          const dispatch = await client.query(
            `INSERT INTO scc_task_outbox
               (tenant_id, project_id, idempotency_key, plan_id, task_id, status)
             VALUES ($1, $2, $3, $4, $5, 'pending')
             ON CONFLICT (tenant_id, project_id, idempotency_key) DO NOTHING
             RETURNING id`,
            [scope.tenantId, scope.projectId, dispatchKey, planId, taskId]
          );
          if (dispatch.rowCount !== 1) {
            const existingDispatch = await client.query(
              `SELECT plan_id, task_id FROM scc_task_outbox
                WHERE tenant_id = $1 AND project_id = $2 AND idempotency_key = $3`,
              [scope.tenantId, scope.projectId, dispatchKey]
            );
            if (existingDispatch.rows[0]?.plan_id !== planId ||
                existingDispatch.rows[0]?.task_id !== taskId) {
              throw new Error("Reconciliation dispatch idempotency conflict");
            }
          }
        }

        const nextStatus = outcome === "confirmed_succeeded" ? "succeeded" : "retryable";
        const update = await client.query(
          `UPDATE scc_side_effect_operations
              SET status = $5,
                  result_reference = CASE WHEN $5 = 'succeeded' THEN $6 ELSE NULL END,
                  error_code = NULL,
                  completed_at = CASE WHEN $5 = 'succeeded' THEN NOW() ELSE NULL END,
                  updated_at = NOW()
            WHERE tenant_id = $1 AND project_id = $2 AND tool_name = $3
              AND idempotency_key = $4 AND status IN ('started', 'indeterminate')
            RETURNING status`,
          [scope.tenantId, scope.projectId, toolName, idempotencyKey, nextStatus,
           outcome === "confirmed_succeeded" ? evidenceReference : null]
        );
        if (update.rowCount !== 1) {
          throw new Error("Side-effect state changed during locked reconciliation");
        }

        await client.query(
          `INSERT INTO scc_side_effect_reconciliation_events
             (tenant_id, project_id, resolution_id, tool_name, idempotency_key,
              plan_id, task_id, outcome, operator_id, reason, evidence_reference)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [scope.tenantId, scope.projectId, resolutionId, toolName, idempotencyKey,
           planId, taskId, outcome, operatorId, reason, evidenceReference]
        );
        return { status: nextStatus === "succeeded" ? "reconciled_succeeded" : "reconciled_not_executed" };
      });
    }
  });
}
