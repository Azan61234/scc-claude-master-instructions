import test from "node:test";
import assert from "node:assert/strict";
import { createOutboxRelaySupervisor } from "../src/outbox-relay-supervisor.mjs";

test("relay supervisor polls trusted scopes and bounds batches per cycle", async () => {
  const calls = [];
  const controller = new AbortController();
  const relay = createOutboxRelaySupervisor({
    getScopes: async () => [{ tenantId: "tenant-a", projectId: "project-a" }],
    dispatch: async args => {
      calls.push(args);
      controller.abort();
      return { claimed: 3, published: 3, failed: 0 };
    },
    intervalMs: 50,
    batchSize: 3,
    maxBatchesPerScope: 2
  });
  const result = await relay.run({ signal: controller.signal });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    tenantId: "tenant-a", projectId: "project-a", limit: 3, leaseMs: 30_000
  });
  assert.deepEqual(result, { stopped: true, cycles: 1, published: 3, failed: 0 });
});

test("relay supervisor isolates scope and dispatch errors and continues polling", async () => {
  const errors = [];
  const controller = new AbortController();
  let discovery = 0;
  let dispatched = 0;
  const relay = createOutboxRelaySupervisor({
    getScopes: async () => {
      discovery += 1;
      if (discovery === 1) return [{ tenantId: "tenant-a", projectId: "project-a" }];
      controller.abort();
      return [];
    },
    dispatch: async () => {
      dispatched += 1;
      throw new Error("temporary database outage");
    },
    onError: async (_error, stage) => errors.push(stage),
    intervalMs: 50
  });
  const result = await relay.run({ signal: controller.signal });
  assert.equal(dispatched, 1);
  assert.deepEqual(errors, ["dispatch"]);
  assert.equal(result.cycles, 2);
});

test("relay supervisor validates scope contracts and prevents overlapping runs", async () => {
  assert.throws(() => createOutboxRelaySupervisor({ dispatch() {}, getScopes() {}, batchSize: 101 }), /batchSize/);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const controller = new AbortController();
  const relay = createOutboxRelaySupervisor({
    getScopes: async () => { await gate; return []; },
    dispatch: async () => ({ claimed: 0, published: 0, failed: 0 }),
    intervalMs: 50
  });
  const first = relay.run({ signal: controller.signal });
  await assert.rejects(() => relay.run({ signal: controller.signal }), /already running/);
  controller.abort();
  release();
  await first;
});

test("relay supervisor caps tenant scopes processed in one cycle", async () => {
  const calls = [];
  const errors = [];
  const controller = new AbortController();
  const relay = createOutboxRelaySupervisor({
    getScopes: async () => [
      { tenantId: "tenant-a", projectId: "project-a" },
      { tenantId: "tenant-b", projectId: "project-b" }
    ],
    dispatch: async args => {
      calls.push(args.tenantId);
      controller.abort();
      return { claimed: 0, published: 0, failed: 0 };
    },
    onError: async (_error, stage) => errors.push(stage),
    maxScopesPerCycle: 1,
    intervalMs: 50
  });
  await relay.run({ signal: controller.signal });
  assert.deepEqual(calls, ["tenant-a"]);
  assert.deepEqual(errors, ["scope-cap"]);
});
