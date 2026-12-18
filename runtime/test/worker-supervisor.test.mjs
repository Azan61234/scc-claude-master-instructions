import test from "node:test";
import assert from "node:assert/strict";
import { createWorkerSupervisor } from "../src/worker-supervisor.mjs";

test("worker supervisor enforces the configured concurrency bound", async () => {
  let inFlight = 0;
  let maximum = 0;
  const messages = Array.from({ length: 7 }, (_, id) => ({ id }));
  const controller = new AbortController();
  const supervisor = createWorkerSupervisor({
    concurrency: 2,
    poll: async () => {
      if (messages.length) return messages.splice(0);
      controller.abort();
      return [];
    },
    handle: async () => {
      inFlight += 1;
      maximum = Math.max(maximum, inFlight);
      await new Promise(resolve => setTimeout(resolve, 5));
      inFlight -= 1;
    }
  });
  await supervisor.run({ signal: controller.signal });
  assert.equal(maximum, 2);
  assert.equal(supervisor.activeCount, 0);
});

test("pending recovery is processed before fresh messages", async () => {
  const order = [];
  const controller = new AbortController();
  let recovered = false;
  let polls = 0;
  const supervisor = createWorkerSupervisor({
    recoverPending: async () => {
      if (recovered) return [];
      recovered = true;
      return [{ id: "pending" }];
    },
    poll: async () => {
      polls += 1;
      if (polls === 1) return [{ id: "fresh" }];
      controller.abort();
      return [];
    },
    handle: async message => order.push(message.id)
  });
  await supervisor.run({ signal: controller.signal });
  assert.deepEqual(order, ["pending", "fresh"]);
});

test("handler failures are reported without terminating the worker loop", async () => {
  const errors = [];
  const handled = [];
  const controller = new AbortController();
  let polls = 0;
  const supervisor = createWorkerSupervisor({
    poll: async () => {
      polls += 1;
      if (polls === 1) return [{ id: "bad" }, { id: "good" }];
      controller.abort();
      return [];
    },
    handle: async message => {
      if (message.id === "bad") throw Object.assign(new Error("failure"), { code: "TEST" });
      handled.push(message.id);
    },
    onError: async error => errors.push(error.code)
  });
  await supervisor.run({ signal: controller.signal });
  assert.deepEqual(errors, ["TEST"]);
  assert.deepEqual(handled, ["good"]);
});

test("shutdown waits for in-flight work and prevents another poll", async () => {
  const controller = new AbortController();
  let finished = false;
  let polls = 0;
  const supervisor = createWorkerSupervisor({
    poll: async () => {
      polls += 1;
      if (polls === 1) return [{ id: "slow" }];
      return [];
    },
    handle: async () => {
      controller.abort();
      await new Promise(resolve => setTimeout(resolve, 10));
      finished = true;
    }
  });
  const result = await supervisor.run({ signal: controller.signal });
  assert.equal(result.stopped, true);
  assert.equal(finished, true);
  assert.equal(polls, 1);
});

test("invalid concurrency is rejected", () => {
  assert.throws(() => createWorkerSupervisor({ poll() {}, handle() {}, concurrency: 0 }), /concurrency/);
});
