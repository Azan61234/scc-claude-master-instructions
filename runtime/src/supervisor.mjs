import { randomUUID } from "node:crypto";

function validatePlan(tasks, maxTasks) {
  if (!Array.isArray(tasks) || tasks.length === 0 || tasks.length > maxTasks) {
    throw new RangeError(`tasks must contain between 1 and ${maxTasks} entries`);
  }
  const byId = new Map();
  for (const task of tasks) {
    if (!task || typeof task.id !== "string" || !task.id.trim() ||
        typeof task.specialistId !== "string" || !task.specialistId.trim()) {
      throw new TypeError("Each task requires id and specialistId");
    }
    if (byId.has(task.id)) throw new TypeError(`Duplicate task id: ${task.id}`);
    if (task.dependsOn !== undefined && (!Array.isArray(task.dependsOn) ||
        task.dependsOn.some(id => typeof id !== "string"))) {
      throw new TypeError(`Task ${task.id} has invalid dependencies`);
    }
    byId.set(task.id, task);
  }
  for (const task of tasks) {
    for (const dependency of task.dependsOn ?? []) {
      if (!byId.has(dependency)) throw new TypeError(`Unknown dependency ${dependency} in task ${task.id}`);
      if (dependency === task.id) throw new TypeError(`Task ${task.id} cannot depend on itself`);
    }
  }
  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visiting.has(id)) throw new TypeError("Task plan contains a dependency cycle");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dep of byId.get(id).dependsOn ?? []) visit(dep);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of byId.keys()) visit(id);
  return byId;
}

/**
 * Deterministic supervisor for bounded DAG plans. It delegates execution to a
 * session manager; it does not select tools, bypass approvals, or call models itself.
 */
export function createSupervisor({ sessionManager, maxTasks = 20, maxConcurrency = 3 } = {}) {
  if (typeof sessionManager?.run !== "function") throw new TypeError("sessionManager.run is required");
  if (!Number.isInteger(maxTasks) || maxTasks < 1) throw new TypeError("maxTasks must be positive");
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 16) {
    throw new RangeError("maxConcurrency must be between 1 and 16");
  }

  async function runPlan({ planId = randomUUID(), tasks, signal, failFast = true } = {}) {
    const byId = validatePlan(tasks, maxTasks);
    const states = new Map([...byId.keys()].map(id => [id, { status: "pending" }]));
    const startedAt = Date.now();
    const outputs = {};

    while ([...states.values()].some(state => state.status === "pending" || state.status === "running")) {
      if (signal?.aborted) {
        for (const [id, state] of states) if (state.status === "pending") states.set(id, { status: "cancelled" });
        break;
      }
      let changed = false;
      for (const [id, state] of states) {
        if (state.status !== "pending") continue;
        const task = byId.get(id);
        const dependencies = (task.dependsOn ?? []).map(dep => states.get(dep).status);
        if (dependencies.some(status => ["failed", "blocked", "cancelled"].includes(status))) {
          states.set(id, { status: "blocked", reason: "dependency_failed" });
          changed = true;
        }
      }
      if (changed) continue;
      if (failFast && [...states.values()].some(state => state.status === "failed")) {
        for (const [id, state] of states) if (state.status === "pending") states.set(id, { status: "blocked", reason: "fail_fast" });
        break;
      }
      const ready = [...byId.values()].filter(task =>
        states.get(task.id).status === "pending" &&
        (task.dependsOn ?? []).every(dep => states.get(dep).status === "succeeded")
      ).slice(0, maxConcurrency);
      if (ready.length === 0) break;
      for (const task of ready) states.set(task.id, { status: "running" });
      await Promise.all(ready.map(async task => {
        const dependencyOutputs = Object.fromEntries((task.dependsOn ?? []).map(id => [id, outputs[id]]));
        const result = await sessionManager.run({
          sessionId: `${planId}:${task.id}`,
          specialistId: task.specialistId,
          input: { task: task.input, dependencies: dependencyOutputs },
          signal
        });
        states.set(task.id, result.status === "succeeded"
          ? { status: "succeeded", sessionId: result.sessionId, durationMs: result.durationMs }
          : { status: result.status === "cancelled" ? "cancelled" : "failed", error: result.error ?? null });
        if (result.status === "succeeded") outputs[task.id] = result.output;
      }));
    }

    return Object.freeze({
      planId, startedAt, durationMs: Math.max(0, Date.now() - startedAt),
      status: [...states.values()].every(state => state.status === "succeeded") ? "succeeded" :
        [...states.values()].some(state => state.status === "failed") ? "failed" : "incomplete",
      tasks: Object.fromEntries(states),
      outputs
    });
  }

  return Object.freeze({ runPlan });
}
