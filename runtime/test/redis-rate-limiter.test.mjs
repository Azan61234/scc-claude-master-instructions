import test from "node:test";
import assert from "node:assert/strict";
import { createRedisRateLimiter } from "../src/redis-rate-limiter.mjs";

test("Redis rate limiter hashes caller keys and enforces fixed-window quotas", async () => {
  const calls = [];
  const limiter = createRedisRateLimiter({
    prefix: "scc:test:rate:",
    client: {
      async eval(script, options) {
        calls.push({ script, options });
        return [3, 4200];
      }
    }
  });
  const result = await limiter.consume("login:user@example.test", {
    limit: 2, windowMs: 5000
  });
  assert.deepEqual(result, {
    allowed: false, limit: 2, remaining: 0, retryAfterMs: 4200
  });
  assert.match(calls[0].options.keys[0], /^scc:test:rate:[a-f0-9]{64}$/);
  assert.notEqual(calls[0].options.keys[0].includes("user@example.test"), true);
  assert.deepEqual(calls[0].options.arguments, ["5000"]);
  assert.match(calls[0].script, /INCR/);
  assert.match(calls[0].script, /PEXPIRE/);
});

test("Redis rate limiter allows requests below the quota", async () => {
  const limiter = createRedisRateLimiter({
    client: { async eval() { return [2, 1000]; } }
  });
  assert.deepEqual(await limiter.consume("mfa:user:factor", {
    limit: 5, windowMs: 30_000
  }), { allowed: true, limit: 5, remaining: 3, retryAfterMs: 1000 });
});

test("Redis failures and malformed responses propagate fail-closed", async () => {
  const failed = createRedisRateLimiter({
    client: { async eval() { throw new Error("redis unavailable"); } }
  });
  await assert.rejects(failed.consume("login:user", { limit: 5, windowMs: 1000 }), /redis unavailable/);
  const malformed = createRedisRateLimiter({
    client: { async eval() { return "1"; } }
  });
  await assert.rejects(malformed.consume("login:user", { limit: 5, windowMs: 1000 }), /invalid response/);
});

test("Redis limiter validates keys, quota and window bounds", async () => {
  assert.throws(() => createRedisRateLimiter(), /Redis client/);
  assert.throws(() => createRedisRateLimiter({
    client: { eval() {} }, prefix: "bad prefix"
  }), /safe Redis key prefix/);
  const limiter = createRedisRateLimiter({ client: { async eval() { return [1, 1]; } } });
  await assert.rejects(limiter.consume("", { limit: 1, windowMs: 1000 }), /rate-limit key/);
  await assert.rejects(limiter.consume("key", { limit: 0, windowMs: 1000 }), /limit/);
  await assert.rejects(limiter.consume("key", { limit: 1, windowMs: 999 }), /windowMs/);
});
