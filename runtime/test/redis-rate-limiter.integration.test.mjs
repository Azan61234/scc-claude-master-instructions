import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "redis";
import { randomUUID } from "node:crypto";
import { createRedisRateLimiter } from "../src/redis-rate-limiter.mjs";
import { getIntegrationTestConfig } from "./integration-test-config.mjs";

const config = getIntegrationTestConfig({ requireRedis: true });

test("Redis fixed-window limiter atomically denies requests after the quota", {
  skip: !config && "Set SCC_REDIS_URL and SCC_REQUIRE_INTEGRATION_TESTS=1 for Redis integration"
}, async () => {
  const client = createClient({ url: config.redisUrl });
  await client.connect();
  try {
    const limiter = createRedisRateLimiter({
      client, prefix: "scc:test:ratelimit:" + randomUUID() + ":"
    });
    const first = await limiter.consume("mfa:principal:factor", { limit: 2, windowMs: 5000 });
    const second = await limiter.consume("mfa:principal:factor", { limit: 2, windowMs: 5000 });
    const third = await limiter.consume("mfa:principal:factor", { limit: 2, windowMs: 5000 });
    assert.equal(first.allowed, true);
    assert.equal(second.allowed, true);
    assert.equal(third.allowed, false);
    assert.equal(third.remaining, 0);
  } finally {
    await client.quit();
  }
});
