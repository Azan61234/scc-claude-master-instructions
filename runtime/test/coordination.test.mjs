import test from "node:test";
import assert from "node:assert/strict";
import { createRedisLeaseCoordinator } from "../src/redis-coordination.mjs";
import { createTelemetry } from "../src/telemetry.mjs";

test("Redis lease uses NX acquisition and owner-bound renewal/release scripts", async () => {
  const calls = [];
  const client = {
    async set(...args) { calls.push(["set", ...args]); return "OK"; },
    async eval(...args) { calls.push(["eval", ...args]); return 1; }
  };
  const leases = createRedisLeaseCoordinator({ client });
  assert.equal(await leases.acquire("plan:1", "owner-token-123456"), true);
  assert.equal(await leases.renew("plan:1", "owner-token-123456"), true);
  assert.equal(await leases.release("plan:1", "owner-token-123456"), true);
  assert.equal(calls[0][3].NX, true);
  assert.match(calls[1][1].keys[0], /plan:1$/);
});

test("Redis lease validates identifiers, owner token and expiry bounds", async () => {
  const leases = createRedisLeaseCoordinator({ client: { set: async () => "OK", eval: async () => 1 } });
  await assert.rejects(() => leases.acquire("bad key", "owner-token-123456"), /safe identifier/);
  await assert.rejects(() => leases.acquire("plan", "short"), /ownerToken/);
  await assert.rejects(() => leases.acquire("plan", "owner-token-123456", 10), /ttlMs/);
});

test("telemetry only emits allowlisted aggregate fields and enforces event cap", async () => {
  const events = [];
  const telemetry = createTelemetry({ sink: async event => events.push(event), maxEvents: 1, clock: () => 123 });
  assert.equal(await telemetry.record({
    status: "succeeded", durationMs: 500, inputTokens: 10, outputTokens: 20,
    costMicros: 4, modelTier: "sonnet", specialistId: "seo.audit",
    prompt: "must never be emitted", output: "must never be emitted"
  }), true);
  assert.equal(await telemetry.record({ status: "failed", durationMs: 1 }), false);
  assert.equal(telemetry.count, 1);
  assert.equal("prompt" in events[0], false);
  assert.equal("output" in events[0], false);
  assert.equal(events[0].timestamp, 123);
});

test("telemetry rejects invalid statuses and unsafe numeric metrics", async () => {
  const telemetry = createTelemetry({ sink: async () => {} });
  await assert.rejects(() => telemetry.record({ status: "unknown", durationMs: 1 }), /status/);
  await assert.rejects(() => telemetry.record({ status: "failed", durationMs: -1 }), /durationMs/);
});
