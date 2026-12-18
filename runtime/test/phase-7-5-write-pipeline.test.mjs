import test from "node:test";
import assert from "node:assert/strict";
import { executeIdempotentSideEffect } from "../src/idempotent-side-effect.mjs";
import { createPostgresSideEffectStore } from "../src/postgres-side-effect-store.mjs";

test("pre-execution authorization denial releases only the unexecuted claim", async () => {
  const calls = [];
  const state = { status: "started" };
  const store = {
    async begin() { calls.push("claim"); return { status: "acquired" }; },
    async abortBeforeExecution() { calls.push("release"); state.status = "retryable"; return true; },
    async complete() { throw new Error("provider must not run"); },
    async markIndeterminate() { throw new Error("provider must not run"); }
  };
  const result = await executeIdempotentSideEffect({
    store,
    tool: { name: "write_record", effect: "write", supportsIdempotency: true,
      async execute() { calls.push("provider"); } },
    input: { id: "record-1" }, tenantId: "tenant-1", projectId: "project-1",
    planId: "plan-1", taskId: "task-1", workerId: "worker-123456789012",
    idempotencyKey: "write-1", fencingToken: "1",
    beforeExecute: async () => { calls.push("authorization"); return { status: "denied" }; }
  });
  assert.deepEqual(calls, ["claim", "authorization", "release"]);
  assert.equal(state.status, "retryable");
  assert.deepEqual(result, { status: "blocked", reason: "denied" });
});

test("gated writes fail closed when the claim cannot be safely released", async () => {
  let providerCalls = 0;
  const result = await executeIdempotentSideEffect({
    store: {
      async begin() { return { status: "acquired" }; },
      async abortBeforeExecution() { return false; },
      async complete() { return true; },
      async markIndeterminate() { return true; }
    },
    tool: { name: "write_record", effect: "write", supportsIdempotency: true,
      async execute() { providerCalls += 1; } },
    input: { id: "record-1" }, tenantId: "tenant-1", projectId: "project-1",
    planId: "plan-1", taskId: "task-1", workerId: "worker-123456789012",
    idempotencyKey: "write-2", fencingToken: "1",
    beforeExecute: async () => ({ status: "denied" })
  });
  assert.equal(result.status, "indeterminate");
  assert.equal(providerCalls, 0);
});

test("gated write requires a store with an explicit pre-execution release operation", async () => {
  await assert.rejects(() => executeIdempotentSideEffect({
    store: {
      async begin() { return { status: "acquired" }; },
      async complete() { return true; },
      async markIndeterminate() { return true; }
    },
    tool: { name: "write_record", effect: "write", supportsIdempotency: true, async execute() {} },
    input: {}, taskId: "task-1", idempotencyKey: "write-3",
    beforeExecute: async () => ({ status: "denied" })
  }), /abortBeforeExecution/);
});

test("PostgreSQL pre-execution release is fenced to the exact active task lease", async () => {
  const queries = [];
  const pool = {
    async connect() {
      return {
        async query(sql, params) {
          queries.push({ sql: String(sql), params });
          if (String(sql).includes("UPDATE scc_side_effect_operations")) return { rowCount: 1, rows: [{ status: "retryable" }] };
          return { rowCount: 0, rows: [] };
        },
        release() {}
      };
    }
  };
  const store = createPostgresSideEffectStore({ pool });
  const result = await store.abortBeforeExecution({
    tenantId: "tenant-1", projectId: "project-1", toolName: "write_record",
    idempotencyKey: "write-4", planId: "plan-1", taskId: "task-1",
    workerId: "worker-123456789012", fencingToken: "7"
  });
  assert.equal(result, true);
  const update = queries.find(query => query.sql.includes("UPDATE scc_side_effect_operations"));
  assert.ok(update);
  assert.match(update.sql, /SET status = 'retryable'/);
  assert.match(update.sql, /operation\.fencing_token = \$8/);
  assert.match(update.sql, /worker_lease_until > NOW\(\)/);
  assert.match(update.sql, /task\.worker_lease_owner = operation\.worker_id/);
  assert.equal(update.params[7], "7");
});
