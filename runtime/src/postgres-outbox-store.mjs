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
    const result = await operation(client, { tenantId, projectId });
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* preserve original */ }
    throw error;
  } finally {
    client.release();
  }
}

function validToken(value) {
  return typeof value === "string" && value.length >= 16 && value.length <= 256;
}

/**
 * Transactional outbox adapter. Payloads contain task references only, never
 * prompts, credentials or model output. Publication is at-least-once.
 */
export function createPostgresOutboxStore({ pool } = {}) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A pg-compatible pool is required");

  return Object.freeze({
    async enqueue({ tenantId, projectId, planId, taskId, specialistId, idempotencyKey }) {
      if (![planId, taskId, specialistId, idempotencyKey].every(v => typeof v === "string" && v.trim())) {
        throw new TypeError("planId, taskId, specialistId and idempotencyKey are required");
      }
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        await client.query(
          `INSERT INTO scc_task_runs (tenant_id, project_id, plan_id, task_id, specialist_id, status, attempt)
           VALUES ($1, $2, $3, $4, $5, 'queued', 0)
           ON CONFLICT (tenant_id, project_id, plan_id, task_id) DO NOTHING`,
          [scope.tenantId, scope.projectId, planId, taskId, specialistId]
        );
        const result = await client.query(
          `INSERT INTO scc_task_outbox
             (tenant_id, project_id, idempotency_key, plan_id, task_id, status)
           VALUES ($1, $2, $3, $4, $5, 'pending')
           ON CONFLICT (tenant_id, project_id, idempotency_key) DO NOTHING
           RETURNING id, idempotency_key, plan_id, task_id, status`,
          [scope.tenantId, scope.projectId, idempotencyKey, planId, taskId]
        );
        if (result.rows[0]) return { created: true, ...result.rows[0] };
        const existing = await client.query(
          `SELECT id, idempotency_key, plan_id, task_id, status
             FROM scc_task_outbox
            WHERE tenant_id = $1 AND project_id = $2 AND idempotency_key = $3`,
          [scope.tenantId, scope.projectId, idempotencyKey]
        );
        return { created: false, ...existing.rows[0] };
      });
    },

    async claim({ tenantId, projectId, ownerToken, limit = 20, leaseMs = 30_000 }) {
      if (!validToken(ownerToken)) throw new TypeError("ownerToken must be 16-256 characters");
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be 1-100");
      if (!Number.isInteger(leaseMs) || leaseMs < 1000 || leaseMs > 300_000) throw new RangeError("leaseMs must be 1000-300000");
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `WITH candidates AS (
             SELECT outbox.id FROM scc_task_outbox AS outbox
              JOIN scc_task_runs AS task
                ON task.tenant_id = outbox.tenant_id AND task.project_id = outbox.project_id
               AND task.plan_id = outbox.plan_id AND task.task_id = outbox.task_id
              WHERE outbox.tenant_id = $1 AND outbox.project_id = $2
                AND outbox.published_at IS NULL
                AND task.status = 'queued'
                AND (task.next_attempt_at IS NULL OR task.next_attempt_at <= NOW())
                AND (outbox.locked_until IS NULL OR outbox.locked_until < NOW())
              ORDER BY outbox.created_at
              LIMIT $3
              FOR UPDATE SKIP LOCKED
           )
           UPDATE scc_task_outbox AS outbox
              SET locked_by = $4,
                  locked_until = NOW() + ($5 * INTERVAL '1 millisecond'),
                  attempts = attempts + 1
             FROM candidates
            WHERE outbox.id = candidates.id
           RETURNING outbox.id, outbox.idempotency_key, outbox.plan_id, outbox.task_id,
                     outbox.attempts`,
          [scope.tenantId, scope.projectId, limit, ownerToken, leaseMs]
        );
        return result.rows;
      });
    },

    async markPublished({ tenantId, projectId, id, ownerToken }) {
      if (!validToken(ownerToken)) throw new TypeError("ownerToken must be 16-256 characters");
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `UPDATE scc_task_outbox
              SET published_at = NOW(), locked_by = NULL, locked_until = NULL
            WHERE tenant_id = $1 AND project_id = $2 AND id = $3
              AND locked_by = $4 AND locked_until > NOW() AND published_at IS NULL
            RETURNING id`,
          [scope.tenantId, scope.projectId, id, ownerToken]
        );
        return result.rowCount === 1;
      });
    },

    async release({ tenantId, projectId, id, ownerToken }) {
      if (!validToken(ownerToken)) throw new TypeError("ownerToken must be 16-256 characters");
      return scoped(pool, { tenantId, projectId }, async (client, scope) => {
        const result = await client.query(
          `UPDATE scc_task_outbox
              SET locked_by = NULL, locked_until = NULL
            WHERE tenant_id = $1 AND project_id = $2 AND id = $3
              AND locked_by = $4 AND published_at IS NULL
            RETURNING id`,
          [scope.tenantId, scope.projectId, id, ownerToken]
        );
        return result.rowCount === 1;
      });
    }
  });
}
