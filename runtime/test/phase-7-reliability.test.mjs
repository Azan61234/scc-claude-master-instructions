import test from "node:test";
import assert from "node:assert/strict";
import { executeIdempotentSideEffect, hashSideEffectPayload } from "../src/idempotent-side-effect.mjs";
import { createRuntimeHealth } from "../src/runtime-health.mjs";
import { createSecretProvider } from "../src/secret-provider.mjs";
import { createRuntimeMetrics } from "../src/runtime-metrics.mjs";

function fakeStore() {
  const rows = new Map();
  return {
    async begin(input) {
      const key = input.toolName + ":" + input.idempotencyKey;
      const existing = rows.get(key);
      if (!existing) {
        rows.set(key, { hash: input.requestHash, status: "started", fence: String(input.fencingToken) });
        return { status: "acquired" };
      }
      if (existing.hash !== input.requestHash) return { status: "key_conflict" };
      if (existing.status === "succeeded") return { status: "replayed", resultReference: existing.reference };
      return { status: existing.status === "indeterminate" ? "indeterminate" : "in_progress_or_unknown" };
    },
    async complete(input) {
      const row = rows.get(input.toolName + ":" + input.idempotencyKey);
      if (!row || row.status !== "started" || row.fence !== String(input.fencingToken)) return false;
      row.status = "succeeded";
      row.reference = input.resultReference;
      return true;
    },
    async markIndeterminate(input) {
      const row = rows.get(input.toolName + ":" + input.idempotencyKey);
      if (!row || row.status !== "started" || row.fence !== String(input.fencingToken)) return false;
      row.status = "indeterminate";
      return true;
    }
  };
}

const executionScope = {
  tenantId: "tenant-a", projectId: "project-a", planId: "plan-a",
  taskId: "task-a", workerId: "worker-1234567890123456"
};

test("canonical payload hash ignores object key order but distinguishes values", () => {
  assert.equal(hashSideEffectPayload({ b: 2, a: 1 }), hashSideEffectPayload({ a: 1, b: 2 }));
  assert.notEqual(hashSideEffectPayload({ a: 1 }), hashSideEffectPayload({ a: 2 }));
  assert.throws(() => hashSideEffectPayload({ a: undefined }), /JSON values/);
  const cycle = {}; cycle.self = cycle;
  assert.throws(() => hashSideEffectPayload(cycle), /cycles/);
});

test("idempotent side effect executes once and returns replay state on duplicate", async () => {
  const store = fakeStore();
  let calls = 0;
  const tool = {
    name: "publish_invoice", effect: "write", supportsIdempotency: true,
    async execute(input, context) {
      calls += 1;
      assert.equal(context.idempotencyKey, "invoice-123");
      assert.equal(context.fencingToken, "7");
      return { reference: "remote:123", payload: "not persisted" };
    }
  };
  const args = { store, tool, input: { invoiceId: "123" }, ...executionScope, idempotencyKey: "invoice-123", fencingToken: "7" };
  const first = await executeIdempotentSideEffect(args);
  const second = await executeIdempotentSideEffect(args);
  assert.equal(first.status, "executed");
  assert.equal(second.status, "replayed");
  assert.equal(second.resultReference, "remote:123");
  assert.equal(calls, 1);
});

test("side-effect payload mismatch is blocked and tools without idempotency support are refused", async () => {
  const store = fakeStore();
  const tool = { name: "send_message", effect: "write", supportsIdempotency: true, execute: async () => ({}) };
  const base = {
    store, tool, input: { body: "first" }, ...executionScope,
    idempotencyKey: "key", fencingToken: "1"
  };
  await executeIdempotentSideEffect(base);
  const changed = await executeIdempotentSideEffect({ ...base, input: { body: "changed" } });
  assert.equal(changed.status, "key_conflict");
  await assert.rejects(() => executeIdempotentSideEffect({
    ...base, tool: { ...tool, supportsIdempotency: false }
  }), /downstream idempotency/);
});

test("unknown downstream outcome is quarantined and never auto-replayed", async () => {
  const store = fakeStore();
  let calls = 0;
  const tool = {
    name: "charge_card", effect: "write", supportsIdempotency: true,
    async execute() { calls += 1; throw Object.assign(new Error("sensitive"), { code: "UPSTREAM_TIMEOUT" }); }
  };
  const args = {
    store, tool, input: { amount: 500 }, ...executionScope,
    idempotencyKey: "charge-1", fencingToken: "2"
  };
  assert.equal((await executeIdempotentSideEffect(args)).status, "indeterminate");
  assert.equal((await executeIdempotentSideEffect(args)).status, "indeterminate");
  assert.equal(calls, 1);
});

test("health readiness reports sanitized status; liveness is independent", async () => {
  let now = 100;
  const health = createRuntimeHealth({
    checks: { postgres: async () => true, redis: async () => { throw new Error("secret-url"); } },
    timeoutMs: 100, clock: () => ++now
  });
  const snapshot = await health.readiness();
  assert.equal(snapshot.status, "not_ready");
  assert.deepEqual(snapshot.checks.map(x => x.status), ["ok", "failed"]);
  assert.equal(JSON.stringify(snapshot).includes("secret-url"), false);
  assert.equal(health.liveness().status, "alive");
});

test("health readiness times out a stalled dependency check", async () => {
  const health = createRuntimeHealth({ checks: { queue: () => new Promise(() => {}) }, timeoutMs: 50 });
  const result = await health.readiness();
  assert.equal(result.status, "not_ready");
  assert.equal(result.checks[0].status, "timeout");
});

test("secret provider enforces allowlist and never falls back to ambient environment", async () => {
  const calls = [];
  const secrets = createSecretProvider({
    allowedNames: ["ANTHROPIC_API_KEY"],
    provider: { async get(name) { calls.push(name); return "secret-value"; } }
  });
  assert.equal(await secrets.getRequired("ANTHROPIC_API_KEY"), "secret-value");
  await assert.rejects(() => secrets.getRequired("DATABASE_URL"), /allowlisted/);
  assert.deepEqual(calls, ["ANTHROPIC_API_KEY"]);
});

test("runtime metrics enforce a bounded allowlist with no arbitrary labels", () => {
  const metrics = createRuntimeMetrics({ clock: () => 123 });
  metrics.increment("tasks_retried", 2);
  metrics.setGauge("pending_outbox", 4);
  const snapshot = metrics.snapshot();
  assert.equal(snapshot.timestamp, 123);
  assert.equal(snapshot.counters.tasks_retried, 2);
  assert.equal(snapshot.gauges.pending_outbox, 4);
  assert.throws(() => metrics.increment("tenant_customer_123"), /Unsupported counter/);
  assert.throws(() => metrics.setGauge("tenant_customer_123", 1), /Unsupported gauge/);
  assert.throws(() => metrics.increment("tasks_failed", -1), /non-negative/);
});
