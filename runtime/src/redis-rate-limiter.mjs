import { createHash } from "node:crypto";

const INCREMENT_FIXED_WINDOW = `
  local count = redis.call("INCR", KEYS[1])
  local ttl = redis.call("PTTL", KEYS[1])
  if count == 1 or ttl < 0 then
    redis.call("PEXPIRE", KEYS[1], ARGV[1])
    ttl = tonumber(ARGV[1])
  end
  return { count, ttl }
`;

/**
 * Atomic Redis fixed-window limiter. Redis is the shared source of truth across
 * SCC runtime replicas. Redis failures propagate so authentication callers can
 * fail closed; this adapter never silently falls back to process-local counters.
 */
export function createRedisRateLimiter({ client, prefix = "scc:ratelimit:" } = {}) {
  if (!client || typeof client.eval !== "function") {
    throw new TypeError("Redis client with eval is required");
  }
  if (typeof prefix !== "string" || !/^[a-zA-Z0-9:_-]{1,120}$/.test(prefix)) {
    throw new TypeError("prefix must be a safe Redis key prefix");
  }

  return Object.freeze({
    async consume(key, { limit, windowMs } = {}) {
      if (typeof key !== "string" || key.trim().length < 1 || key.length > 512) {
        throw new TypeError("rate-limit key must contain 1-512 characters");
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
        throw new RangeError("limit must be between 1 and 1000");
      }
      if (!Number.isInteger(windowMs) || windowMs < 1000 || windowMs > 86_400_000) {
        throw new RangeError("windowMs must be between 1000 and 86400000");
      }
      const digest = createHash("sha256").update(key, "utf8").digest("hex");
      const result = await client.eval(INCREMENT_FIXED_WINDOW, {
        keys: [prefix + digest],
        arguments: [String(windowMs)]
      });
      if (!Array.isArray(result) || result.length < 2) {
        throw new Error("Redis rate limiter returned an invalid response");
      }
      const count = Number(result[0]);
      const ttl = Number(result[1]);
      if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(ttl)) {
        throw new Error("Redis rate limiter returned invalid counters");
      }
      return Object.freeze({
        allowed: count <= limit,
        limit,
        remaining: Math.max(0, limit - count),
        retryAfterMs: Math.max(0, ttl)
      });
    }
  });
}
