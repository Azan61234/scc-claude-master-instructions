/**
 * Redis Streams adapter using the node-redis v4/v5 command surface.
 * Messages contain opaque task references only. Delivery is at-least-once;
 * consumers must claim work idempotently in PostgreSQL before execution.
 */
export function createRedisStreamQueue({ client, stream = "scc:tasks", group = "scc-workers" } = {}) {
  if (!client || typeof client.xAdd !== "function" ||
      typeof client.xGroupCreate !== "function" ||
      typeof client.xReadGroup !== "function" ||
      typeof client.xAck !== "function") {
    throw new TypeError("Redis client must support xAdd, xGroupCreate, xReadGroup and xAck");
  }
  if (![stream, group].every(v => typeof v === "string" && /^[a-zA-Z0-9:_-]{1,160}$/.test(v))) {
    throw new TypeError("stream and group must be safe identifiers");
  }
  let groupReady;
  async function ensureGroup() {
    if (!groupReady) {
      groupReady = client.xGroupCreate(stream, group, "0", { MKSTREAM: true })
        .catch(error => {
          if (!String(error?.message ?? error).includes("BUSYGROUP")) {
            groupReady = undefined;
            throw error;
          }
        });
    }
    await groupReady;
  }

  return Object.freeze({
    async publish(task) {
      const fields = ["tenantId", "projectId", "planId", "taskId", "idempotencyKey"];
      for (const field of fields) {
        if (typeof task?.[field] !== "string" || !task[field].trim()) {
          throw new TypeError(`Task message requires ${field}`);
        }
      }
      return client.xAdd(stream, "*", Object.fromEntries(fields.map(field => [field, task[field]])));
    },
    async read({ consumer, count = 10, blockMs = 5000 } = {}) {
      if (typeof consumer !== "string" || !consumer.trim()) throw new TypeError("consumer is required");
      if (!Number.isInteger(count) || count < 1 || count > 100) throw new RangeError("count must be 1-100");
      if (!Number.isInteger(blockMs) || blockMs < 0 || blockMs > 30_000) throw new RangeError("blockMs must be 0-30000");
      await ensureGroup();
      return client.xReadGroup(group, consumer, [{ key: stream, id: ">" }], {
        COUNT: count, BLOCK: blockMs
      });
    },
    async claimPending({ consumer, minIdleMs = 30_000, start = "0-0", count = 10 } = {}) {
      if (typeof consumer !== "string" || !consumer.trim()) throw new TypeError("consumer is required");
      if (!Number.isInteger(minIdleMs) || minIdleMs < 1000 || minIdleMs > 300_000) throw new RangeError("minIdleMs must be 1000-300000");
      if (!Number.isInteger(count) || count < 1 || count > 100) throw new RangeError("count must be 1-100");
      if (typeof client.xAutoClaim !== "function") throw new TypeError("Redis client xAutoClaim is required for pending recovery");
      await ensureGroup();
      return client.xAutoClaim(stream, group, consumer, minIdleMs, start, { COUNT: count });
    },
    async ack(messageId) {
      if (typeof messageId !== "string" || !messageId.trim()) throw new TypeError("messageId is required");
      return client.xAck(stream, group, messageId);
    }
  });
}
