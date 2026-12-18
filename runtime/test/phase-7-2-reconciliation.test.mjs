import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresSideEffectReconciliationStore } from "../src/postgres-side-effect-reconciliation-store.mjs";

test("reconciliation store requires a pg-compatible pool", () => {
  assert.throws(() => createPostgresSideEffectReconciliationStore(), /pg-compatible pool/);
});

test("reconciliation rejects invalid outcomes and incomplete audit evidence before database access", async () => {
  let connects = 0;
  const store = createPostgresSideEffectReconciliationStore({
    pool: { async connect() { connects += 1; throw new Error("should not connect"); } }
  });
  const base = {
    tenantId: "tenant-a", projectId: "project-a", planId: "plan-a", taskId: "task-a",
    toolName: "send_message", idempotencyKey: "message-1", resolutionId: "resolution-1",
    operatorId: "operator-1", reason: "Verified against provider records",
    evidenceReference: "provider-audit-778"
  };
  await assert.rejects(() => store.reconcile({ ...base, outcome: "retry_anyway" }), /outcome must be/);
  await assert.rejects(() => store.reconcile({ ...base, outcome: "confirmed_succeeded", reason: "ok" }), /reason must be/);
  await assert.rejects(() => store.reconcile({ ...base, outcome: "confirmed_not_executed", evidenceReference: "" }), /evidenceReference must be/);
  assert.equal(connects, 0);
});

test("pending reconciliation query enforces a bounded page size before database access", async () => {
  let connects = 0;
  const store = createPostgresSideEffectReconciliationStore({
    pool: { async connect() { connects += 1; throw new Error("should not connect"); } }
  });
  await assert.rejects(() => store.listPending({
    tenantId: "tenant-a", projectId: "project-a", limit: 1000
  }), /limit must be 1-100/);
  assert.equal(connects, 0);
});
