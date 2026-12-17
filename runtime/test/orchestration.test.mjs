import test from "node:test";
import assert from "node:assert/strict";
import { createSpecialistSessionManager } from "../src/specialist-session-manager.mjs";
import { createSupervisor } from "../src/supervisor.mjs";

const tick = () => new Promise(resolve => setTimeout(resolve, 5));

test("session manager enforces active session capacity and releases slots", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const manager = createSpecialistSessionManager({
    maxSessions: 1, defaultTimeoutMs: 1000,
    runSpecialist: async () => { await gate; return "ok"; }
  });
  const first = manager.run({ sessionId: "s1", specialistId: "seo", input: {} });
  await tick();
  const second = await manager.run({ sessionId: "s2", specialistId: "design", input: {} });
  assert.equal(second.status, "capacity_exceeded");
  release();
  assert.equal((await first).status, "succeeded");
  assert.equal(manager.size, 0);
});

test("session manager rejects duplicate active IDs and reports cancellation", async () => {
  const manager = createSpecialistSessionManager({
    defaultTimeoutMs: 1000,
    runSpecialist: async ({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    })
  });
  const controller = new AbortController();
  const first = manager.run({ sessionId: "same", specialistId: "coder", input: {}, signal: controller.signal });
  await tick();
  await assert.rejects(() => manager.run({ sessionId: "same", specialistId: "coder", input: {} }), /already active/);
  controller.abort(new Error("user cancelled"));
  assert.equal((await first).status, "cancelled");
});

test("supervisor respects dependencies and passes dependency outputs", async () => {
  const manager = createSpecialistSessionManager({
    runSpecialist: async ({ specialistId, input }) => ({
      specialistId, value: input.task.value, upstream: input.dependencies
    })
  });
  const supervisor = createSupervisor({ sessionManager: manager, maxConcurrency: 2 });
  const result = await supervisor.runPlan({ planId: "p1", tasks: [
    { id: "research", specialistId: "researcher", input: { value: "facts" } },
    { id: "writer", specialistId: "writer", dependsOn: ["research"], input: { value: "draft" } }
  ] });
  assert.equal(result.status, "succeeded");
  assert.equal(result.outputs.writer.upstream.research.value, "facts");
});

test("supervisor rejects cycles, unknown dependencies and duplicate task IDs", async () => {
  const supervisor = createSupervisor({
    sessionManager: { run: async () => ({ status: "succeeded", output: null }) }
  });
  await assert.rejects(() => supervisor.runPlan({ tasks: [
    { id: "a", specialistId: "x", dependsOn: ["b"] },
    { id: "b", specialistId: "x", dependsOn: ["a"] }
  ] }), /cycle/);
  await assert.rejects(() => supervisor.runPlan({ tasks: [
    { id: "a", specialistId: "x", dependsOn: ["missing"] }
  ] }), /Unknown dependency/);
  await assert.rejects(() => supervisor.runPlan({ tasks: [
    { id: "a", specialistId: "x" }, { id: "a", specialistId: "y" }
  ] }), /Duplicate/);
});

test("supervisor blocks dependants after an upstream failure", async () => {
  const supervisor = createSupervisor({
    sessionManager: { run: async ({ specialistId }) =>
      specialistId === "bad" ? { status: "failed", error: { message: "no" } } : { status: "succeeded", output: "ok" } }
  });
  const result = await supervisor.runPlan({ failFast: false, tasks: [
    { id: "a", specialistId: "bad" },
    { id: "b", specialistId: "writer", dependsOn: ["a"] }
  ] });
  assert.equal(result.tasks.a.status, "failed");
  assert.equal(result.tasks.b.status, "blocked");
});

test("session timeout settles even when specialist ignores its abort signal", async () => {
  const manager = createSpecialistSessionManager({
    defaultTimeoutMs: 20,
    runSpecialist: async () => new Promise(() => {})
  });
  const result = await manager.run({ specialistId: "stalled", input: {}, timeoutMs: 10 });
  assert.equal(result.status, "timed_out");
  assert.equal(manager.size, 0);
});
