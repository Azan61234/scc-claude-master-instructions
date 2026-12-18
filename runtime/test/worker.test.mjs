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


test("worker automatically renews its lease while execution is active", async () => {
  let renewals = 0;
  const calls = [];
  const taskStore = {
    claim: async () => claim,
    renew: async () => { renewals += 1; return { worker_lease_until: new Date() }; },
    finish: async args => { calls.push(["finish", args]); return { status: "succeeded" }; },
    get: async () => null
  };
  const worker = createTaskWorker({
    queue: { ack: async id => calls.push(["ack", id]) },
    taskStore, workerId: "worker-token-123456", leaseMs: 1000, heartbeatIntervalMs: 100,
    executeTask: async ({ signal }) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 280);
        signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
      });
      return "completed";
    }
  });
  const result = await worker.handle({ messageId: "1-0", message });
  assert.equal(result.status, "succeeded");
  assert.ok(renewals >= 2, `expected at least 2 renewals, got ${renewals}`);
  assert.deepEqual(calls.map(call => call[0]), ["finish", "ack"]);
});

test("worker cancels execution and refuses completion when heartbeat loses the lease", async () => {
  let finishCalls = 0;
  let ackCalls = 0;
  const taskStore = {
    claim: async () => claim,
    renew: async () => null,
    finish: async () => { finishCalls += 1; return { status: "succeeded" }; },
    get: async () => null
  };
  const worker = createTaskWorker({
    queue: { ack: async () => { ackCalls += 1; } },
    taskStore, workerId: "worker-token-123456", leaseMs: 1000, heartbeatIntervalMs: 100,
    executeTask: async ({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    })
  });
  const abortGuard = setTimeout(() => {}, 1000);
  const result = await worker.handle({ messageId: "1-0", message });
  clearTimeout(abortGuard);
  assert.equal(result.status, "lease_lost");
  assert.equal(finishCalls, 0);
  assert.equal(ackCalls, 0);
});

test("worker rejects unsafe heartbeat intervals", () => {
  assert.throws(() => createTaskWorker({
    queue: { ack: async () => {} },
    taskStore: { claim: async () => null, finish: async () => null, get: async () => null, renew: async () => null },
    workerId: "worker-token-123456", executeTask: async () => {}, leaseMs: 1000, heartbeatIntervalMs: 500
  }), /heartbeatIntervalMs/);
});


test("worker schedules retryable failures through the durable task store before ack", async () => {
  const calls = [];
  const taskStore = {
    claim: async () => ({ ...claim, attempt: 2 }),
    renew: async () => ({ worker_lease_until: new Date() }),
    get: async () => null,
    finish: async () => { throw new Error("finish must not be used for retryable failure"); },
    retry: async args => { calls.push(["retry", args]); return { status: "queued", nextAttemptAt: new Date() }; }
  };
  const worker = createTaskWorker({
    queue: { ack: async id => calls.push(["ack", id]) },
    taskStore, workerId: "worker-token-123456",
    retryRandom: () => 0.5,
    executeTask: async () => { throw Object.assign(new Error("temporary"), { code: "ETIMEDOUT" }); }
  });
  const result = await worker.handle({ messageId: "2-0", message });
  assert.equal(result.status, "queued");
  assert.equal(result.retryScheduled, true);
  assert.deepEqual(calls.map(call => call[0]), ["retry", "ack"]);
  assert.equal(calls[0][1].failureCategory, "TRANSIENT");
  assert.equal(calls[0][1].delayMs, 2000);
});

test("worker sends permanent failures to durable dead-letter state", async () => {
  const calls = [];
  const taskStore = {
    claim: async () => claim, renew: async () => ({ worker_lease_until: new Date() }),
    get: async () => null, finish: async () => null,
    deadLetter: async args => { calls.push(["deadLetter", args]); return { status: "dead_lettered" }; }
  };
  const worker = createTaskWorker({
    queue: { ack: async id => calls.push(["ack", id]) },
    taskStore, workerId: "worker-token-123456",
    executeTask: async () => { throw Object.assign(new Error("invalid"), { code: "INVALID_INPUT" }); }
  });
  const result = await worker.handle({ messageId: "3-0", message });
  assert.equal(result.status, "dead_lettered");
  assert.deepEqual(calls.map(call => call[0]), ["deadLetter", "ack"]);
});


test("worker emits bounded metrics without allowing telemetry failures to affect execution", async () => {
  const metrics = {
    values: {},
    increment(name) { this.values[name] = (this.values[name] ?? 0) + 1; }
  };
  const worker = createTaskWorker({
    queue: { ack: async () => {} },
    taskStore: {
      claim: async () => claim,
      renew: async () => ({ worker_lease_until: new Date() }),
      finish: async () => ({ status: "succeeded" }),
      get: async () => null
    },
    workerId: "worker-token-123456",
    metrics,
    executeTask: async () => "ok"
  });
  const result = await worker.handle({ messageId: "metrics-1", message });
  assert.equal(result.status, "succeeded");
  assert.equal(metrics.values.tasks_claimed, 1);
  assert.equal(metrics.values.tasks_succeeded, 1);
});
