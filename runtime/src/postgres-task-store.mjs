const TRANSITIONS = Object.freeze({
  queued: new Set(["running", "cancelled"]),
  running: new Set(["succeeded", "failed", "cancelled", "queued"]),
  succeeded: new Set(),
  failed: new Set(["queued"]),
  cancelled: new Set(["queued"])
});

async function scoped(pool, scope, fn) {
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
    const value = await fn(client, { tenantId, projectId });
    await client.query("COMMIT");
    return value;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* preserve original */ }
    throw error;
  } finally {
    client.release();
  }
}

function map(row) {
  return {
    planId: row.plan_id, taskId: row.task_id, tenantId: row.tenant_id,
    projectId: row.project_id, specialistId: row.specialist_id,
    status: row.status, attempt: row.attempt,
    createdAt: row.created_at, updatedAt: row.updated_at,
    startedAt: row.started_at, finishedAt: row.finished_at,
    nextAttemptAt: row.next_attempt_at, failureCategory: row.failure_category,
    deadLetteredAt: row.dead_lettered_at, maxAttempts: row.max_attempts,
    errorCode: row.error_code
  };
}

/** Persists task lifecycle metadata only; deliberately excludes prompts and task outputs. */
export function createPostgresTaskStore({ pool } = {}) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A pg-compatible pool is required");
  return Object.freeze({
    async create({ tenantId, projectId, planId, taskId, specialistId }) {
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `INSERT INTO scc_task_runs
             (tenant_id, project_id, plan_id, task_id, specialist_id, status, attempt)
           VALUES ($1, $2, $3, $4, $5, 'queued', 0)
           RETURNING *`,
          [scope.tenantId, scope.projectId, planId, taskId, specialistId]
        );
        return map(result.rows[0]);
      });
    },
    async transition({ tenantId, projectId, planId, taskId, status, errorCode = null }) {
      if (!Object.hasOwn(TRANSITIONS, status)) throw new TypeError("Unknown task status");
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const current = await client.query(
          `SELECT status FROM scc_task_runs
            WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4
            FOR UPDATE`,
          [scope.tenantId, scope.projectId, planId, taskId]
        );
        if (!current.rows[0]) return null;
        const from = current.rows[0].status;
        if (!TRANSITIONS[from]?.has(status)) throw new Error(`Invalid task transition: ${from} -> ${status}`);
        const result = await client.query(
          `UPDATE scc_task_runs
              SET status = $5,
                  attempt = attempt + CASE WHEN $5 = 'running' THEN 1 ELSE 0 END,
                  started_at = CASE WHEN $5 = 'running' THEN NOW() ELSE started_at END,
                  finished_at = CASE WHEN $5 IN ('succeeded','failed','cancelled') THEN NOW() ELSE NULL END,
                  error_code = $6,
                  updated_at = NOW()
            WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4
            RETURNING *`,
          [scope.tenantId, scope.projectId, planId, taskId, status, errorCode]
        );
        return map(result.rows[0]);
      });
    },
    async claim({ tenantId, projectId, planId, taskId, workerId, leaseMs = 60_000 }) {
      if (typeof workerId !== "string" || workerId.length < 16 || workerId.length > 256) {
        throw new TypeError("workerId must be 16-256 characters");
      }
      if (!Number.isInteger(leaseMs) || leaseMs < 1000 || leaseMs > 300_000) {
        throw new RangeError("leaseMs must be 1000-300000");
      }
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `UPDATE scc_task_runs
              SET status = 'running',
                  attempt = attempt + 1,
                  worker_lease_owner = $5,
                  worker_lease_until = NOW() + ($6 * INTERVAL '1 millisecond'),
                  fencing_token = fencing_token + 1,
                  started_at = NOW(), finished_at = NULL, updated_at = NOW()
            WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4
              AND (status = 'queued' OR
                   (status = 'running' AND (worker_lease_until IS NULL OR worker_lease_until < NOW())))
            RETURNING plan_id, task_id, tenant_id, project_id, specialist_id,
                      status, attempt, worker_lease_owner, worker_lease_until, fencing_token`,
          [scope.tenantId, scope.projectId, planId, taskId, workerId, leaseMs]
        );
        return result.rows[0] ?? null;
      });
    },
    async finish({ tenantId, projectId, planId, taskId, workerId, fencingToken, status, errorCode = null }) {
      if (!["succeeded", "failed", "cancelled"].includes(status)) {
        throw new TypeError("finish status must be terminal");
      }
      const fence = typeof fencingToken === "bigint" ? fencingToken.toString() : String(fencingToken);
      if (!/^[1-9][0-9]*$/.test(fence)) throw new TypeError("A valid fencingToken is required");
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `UPDATE scc_task_runs
              SET status = $7, error_code = $8, finished_at = NOW(), updated_at = NOW(),
                  worker_lease_owner = NULL, worker_lease_until = NULL
            WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4
              AND worker_lease_owner = $5 AND fencing_token = $6
              AND status = 'running' AND worker_lease_until > NOW()
            RETURNING plan_id, task_id, status, attempt, fencing_token`,
          [scope.tenantId, scope.projectId, planId, taskId, workerId, fence, status, errorCode]
        );
        return result.rows[0] ?? null;
      });
    },
    async renew({ tenantId, projectId, planId, taskId, workerId, fencingToken, leaseMs = 60_000 }) {
      const fence = typeof fencingToken === "bigint" ? fencingToken.toString() : String(fencingToken);
      if (!/^[1-9][0-9]*$/.test(fence)) throw new TypeError("A valid fencingToken is required");
      if (typeof workerId !== "string" || workerId.length < 16 || workerId.length > 256) throw new TypeError("Invalid workerId");
      if (!Number.isInteger(leaseMs) || leaseMs < 1000 || leaseMs > 300_000) throw new RangeError("leaseMs must be 1000-300000");
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `UPDATE scc_task_runs
              SET worker_lease_until = NOW() + ($7 * INTERVAL '1 millisecond'), updated_at = NOW()
            WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4
              AND worker_lease_owner = $5 AND fencing_token = $6
              AND status = 'running' AND worker_lease_until > NOW()
            RETURNING worker_lease_until`,
          [scope.tenantId, scope.projectId, planId, taskId, workerId, fence, leaseMs]
        );
        return result.rows[0] ?? null;
      });
    },
    async retry({ tenantId, projectId, planId, taskId, workerId, fencingToken, idempotencyKey, failureCategory, errorCode, delayMs }) {
      if (typeof idempotencyKey !== "string" || !idempotencyKey.trim()) throw new TypeError("idempotencyKey is required");
      if (!["TRANSIENT", "RATE_LIMIT", "UPSTREAM_UNAVAILABLE", "TIMEOUT"].includes(failureCategory)) throw new TypeError("Invalid retry failureCategory");
      if (!Number.isInteger(delayMs) || delayMs < 1 || delayMs > 3_600_000) throw new RangeError("delayMs must be 1-3600000");
      const fence = typeof fencingToken === "bigint" ? fencingToken.toString() : String(fencingToken);
      if (!/^[1-9][0-9]*$/.test(fence)) throw new TypeError("A valid fencingToken is required");
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `UPDATE scc_task_runs
              SET status = CASE WHEN attempt >= max_attempts THEN 'dead_lettered' ELSE 'queued' END,
                  next_attempt_at = CASE WHEN attempt >= max_attempts THEN NULL
                    ELSE NOW() + ($9 * INTERVAL '1 millisecond') END,
                  failure_category = $8, error_code = $7,
                  dead_lettered_at = CASE WHEN attempt >= max_attempts THEN NOW() ELSE NULL END,
                  finished_at = CASE WHEN attempt >= max_attempts THEN NOW() ELSE NULL END,
                  worker_lease_owner = NULL, worker_lease_until = NULL, updated_at = NOW()
            WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4
              AND worker_lease_owner = $5 AND fencing_token = $6
              AND status = 'running' AND worker_lease_until > NOW()
            RETURNING status, attempt, max_attempts, next_attempt_at`,
          [scope.tenantId, scope.projectId, planId, taskId, workerId, fence,
           typeof errorCode === "string" ? errorCode.slice(0, 100) : "TASK_EXECUTION_FAILED",
           failureCategory, delayMs]
        );
        const row = result.rows[0];
        if (!row) return null;
        if (row.status === "queued") {
          await client.query(
            `INSERT INTO scc_task_outbox
               (tenant_id, project_id, idempotency_key, plan_id, task_id, status)
             VALUES ($1, $2, $3, $4, $5, 'pending')
             ON CONFLICT (tenant_id, project_id, idempotency_key) DO NOTHING`,
            [scope.tenantId, scope.projectId, `${idempotencyKey}:retry:${row.attempt}`, planId, taskId]
          );
        }
        return { status: row.status, attempt: row.attempt, maxAttempts: row.max_attempts, nextAttemptAt: row.next_attempt_at };
      });
    },
    async deadLetter({ tenantId, projectId, planId, taskId, workerId, fencingToken, errorCode, failureCategory = "PERMANENT" }) {
      const fence = typeof fencingToken === "bigint" ? fencingToken.toString() : String(fencingToken);
      if (!/^[1-9][0-9]*$/.test(fence)) throw new TypeError("A valid fencingToken is required");
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `UPDATE scc_task_runs
              SET status = 'dead_lettered', failure_category = $7,
                  error_code = $8, dead_lettered_at = NOW(), finished_at = NOW(),
                  next_attempt_at = NULL, worker_lease_owner = NULL,
                  worker_lease_until = NULL, updated_at = NOW()
            WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4
              AND worker_lease_owner = $5 AND fencing_token = $6
              AND status = 'running' AND worker_lease_until > NOW()
            RETURNING status, attempt, dead_lettered_at`,
          [scope.tenantId, scope.projectId, planId, taskId, workerId, fence,
           failureCategory, typeof errorCode === "string" ? errorCode.slice(0, 100) : "TASK_EXECUTION_FAILED"]
        );
        return result.rows[0] ?? null;
      });
    },
    async get({ tenantId, projectId, planId, taskId }) {
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `SELECT * FROM scc_task_runs
            WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4`,
          [scope.tenantId, scope.projectId, planId, taskId]
        );
        return result.rows[0] ? map(result.rows[0]) : null;
      });
    }
  });
}
