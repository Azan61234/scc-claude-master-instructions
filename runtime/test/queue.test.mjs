import test from "node:test";
import assert from "node:assert/strict";
import { createRedisStreamQueue } from "../src/redis-stream-queue.mjs";
import { createOutboxRelay } from "../src/outbox-relay.mjs";

function redisMock() {
  const calls = [];
  return {
    calls,
    xAdd: async (...args) => { calls.push(["xAdd", ...args]); return "1-0"; },
    xGroupCreate: async (...args) => { calls.push(["xGroupCreate", ...args]); },
    xReadGroup: async (...args) => { calls.push(["xReadGroup", ...args]); return []; },
    xAutoClaim: async (...args) => { calls.push(["xAutoClaim", ...args]); return { messages: [] }; },
    xAck: async (...args) => { calls.push(["xAck", ...args]); return 1; }
  };
}

const task = { tenantId: "t1", projectId: "p1", planId: "pl1", taskId: "tk1", idempotencyKey: "i1" };

test("Redis Streams queue creates a group, publishes references and reads", async () => {
  const client = redisMock();
  const queue = createRedisStreamQueue({ client });
  await queue.publish(task);
  await queue.read({ consumer: "worker-a" });
  assert.equal(client.calls[0][0], "xAdd");
  assert.equal(client.calls[0][3].taskId, "tk1");
  assert.equal(client.calls.filter(call => call[0] === "xGroupCreate").length, 1);
});

test("Redis Streams queue exposes pending recovery and acknowledgement", async () => {
  const client = redisMock();
  const queue = createRedisStreamQueue({ client });
  await queue.claimPending({ consumer: "worker-b" });
  await queue.ack("1-0");
  assert.deepEqual(client.calls.map(call => call[0]), ["xGroupCreate", "xAutoClaim", "xAck"]);
});

test("outbox relay publishes claimed task references and marks rows", async () => {
  const calls = [];
  const outbox = {
    claim: async () => [{ id: 1, idempotency_key: "i1", plan_id: "pl1", task_id: "tk1" }],
    markPublished: async args => { calls.push(["mark", args.id]); return true; },
    release: async args => { calls.push(["release", args.id]); return true; }
  };
  const queue = { publish: async value => { calls.push(["publish", value]); } };
  const relay = createOutboxRelay({ outbox, queue, ownerToken: "relay-token-123456" });
  const result = await relay.dispatch({ tenantId: "t1", projectId: "p1" });
  assert.deepEqual(result, { claimed: 1, published: 1, failed: 0 });
  assert.deepEqual(calls.map(call => call[0]), ["publish", "mark"]);
});

test("outbox relay releases a row after publish failure", async () => {
  const calls = [];
  const outbox = {
    claim: async () => [{ id: 2, idempotency_key: "i2", plan_id: "pl1", task_id: "tk2" }],
    markPublished: async () => false,
    release: async args => { calls.push(args.id); }
  };
  const relay = createOutboxRelay({ outbox, queue: { publish: async () => { throw new Error("redis unavailable"); } }, ownerToken: "relay-token-123456" });
  const result = await relay.dispatch({ tenantId: "t1", projectId: "p1" });
  assert.deepEqual(result, { claimed: 1, published: 0, failed: 1 });
  assert.deepEqual(calls, [2]);
});
