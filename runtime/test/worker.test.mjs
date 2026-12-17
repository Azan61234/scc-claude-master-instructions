import test from "node:test";
import assert from "node:assert/strict";
import { createTaskWorker } from "../src/task-worker.mjs";

const message = {
  tenantId: "tenant-a", projectId: "project-a", planId: "plan-1",
  taskId: "task-1", idempotencyKey: "idem-1"
};
const claim = { specialist_id: "seo", fencing_token: 7 };

function harness({ claimResult = claim, finishResult = { status: "succeeded" }, task = null, executeTask = async () => "ok" } = {}) {
  const calls = [];
  const queue = { ack: async id => { calls.push(["ack", id]); } };
  const taskStore = {
    claim: async args => { calls.push(["claim", args]); return claimResult; },
    finish: async args => { calls.push(["finish", args]); return finishResult; },
    renew: async () => ({ worker_lease_until: new Date() }),
    get: async () => task
  };
  return { calls, worker: createTaskWorker({ queue, taskStore, workerId: "worker-token-123456", executeTask }) };
}

test("worker claims, executes, fences completion and acknowledges only after finish", async () => {
  const h = harness();
  const result = await h.worker.handle({ messageId: "1-0", message });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(h.calls.map(call => call[0]), ["claim", "finish", "ack"]);
  assert.equal(h.calls[1][1].fencingToken, "7");
});

test("worker does not acknowledge when another worker owns the active lease", async () => {
  const h = harness({ claimResult: null, task: { status: "running" } });
  const result = await h.worker.handle({ messageId: "1-0", message });
  assert.equal(result.acknowledged, false);
  assert.deepEqual(h.calls.map(call => call[0]), ["claim"]);
});

test("worker acknowledges duplicate terminal delivery without re-execution", async () => {
  const h = harness({ claimResult: null, task: { status: "succeeded" } });
  const result = await h.worker.handle({ messageId: "1-0", message });
  assert.equal(result.status, "duplicate_terminal");
  assert.deepEqual(h.calls.map(call => call[0]), ["claim", "ack"]);
});

test("worker leaves message pending when fencing check fails", async () => {
  const h = harness({ finishResult: null });
  const result = await h.worker.handle({ messageId: "1-0", message });
  assert.equal(result.status, "lease_lost");
  assert.deepEqual(h.calls.map(call => call[0]), ["claim", "finish"]);
});

test("worker persists failure state before acknowledging", async () => {
  const h = harness({ executeTask: async () => { throw Object.assign(new Error("secret detail"), { code: "UPSTREAM_DOWN" }); } });
  const result = await h.worker.handle({ messageId: "1-0", message });
  assert.equal(result.status, "failed");
  assert.equal(h.calls[1][1].errorCode, "UPSTREAM_DOWN");
  assert.deepEqual(h.calls.map(call => call[0]), ["claim", "finish", "ack"]);
});

test("worker validates task references and does not accept arbitrary message payloads", async () => {
  const h = harness();
  await assert.rejects(() => h.worker.handle({ messageId: "1-0", message: { ...message, taskId: "" } }), /taskId/);
  assert.equal(h.calls.length, 0);
});
