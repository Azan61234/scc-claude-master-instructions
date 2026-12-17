/**
 * Publishes claimed outbox references to Redis Streams.
 * A crash after publish and before markPublished can create a duplicate;
 * consumers must use the task idempotency key and PostgreSQL claim fence.
 */
export function createOutboxRelay({ outbox, queue, ownerToken } = {}) {
  if (typeof outbox?.claim !== "function" || typeof outbox?.markPublished !== "function" ||
      typeof outbox?.release !== "function") throw new TypeError("outbox claim, markPublished and release are required");
  if (typeof queue?.publish !== "function") throw new TypeError("queue.publish is required");
  if (typeof ownerToken !== "string" || ownerToken.length < 16 || ownerToken.length > 256) {
    throw new TypeError("ownerToken must be 16-256 characters");
  }

  return Object.freeze({
    async dispatch({ tenantId, projectId, limit = 20, leaseMs = 30_000 } = {}) {
      const rows = await outbox.claim({ tenantId, projectId, ownerToken, limit, leaseMs });
      let published = 0;
      let failed = 0;
      for (const row of rows) {
        const task = {
          tenantId, projectId, planId: row.plan_id, taskId: row.task_id,
          idempotencyKey: row.idempotency_key
        };
        try {
          await queue.publish(task);
          const marked = await outbox.markPublished({ tenantId, projectId, id: row.id, ownerToken });
          if (marked) published += 1;
          else failed += 1;
        } catch {
          failed += 1;
          try { await outbox.release({ tenantId, projectId, id: row.id, ownerToken }); } catch { /* lease expiry permits recovery */ }
        }
      }
      return { claimed: rows.length, published, failed };
    }
  });
}
