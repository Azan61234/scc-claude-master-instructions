import test from "node:test";
import assert from "node:assert/strict";
import { createRuntimeMetrics } from "../src/runtime-metrics.mjs";
import { evaluateRuntimeAlerts } from "../src/runtime-alerts.mjs";

function snapshot(overrides = {}) {
  const base = createRuntimeMetrics().snapshot();
  return {
    counters: { ...base.counters, ...(overrides.counters || {}) },
    gauges: { ...base.gauges, ...(overrides.gauges || {}) }
  };
}

test("evaluates fixed-cardinality counter and gauge thresholds", () => {
  const result = evaluateRuntimeAlerts({
    snapshot: snapshot({
      counters: { tasks_dead_lettered: 3 },
      gauges: { pending_outbox: 12, expired_leases: 0 }
    }),
    rules: [
      { id: "dead-letters", metric: "tasks_dead_lettered", operator: "gte", threshold: 3, severity: "critical" },
      { id: "outbox-backlog", metric: "pending_outbox", operator: "gt", threshold: 10, severity: "warning" },
      { id: "expired-leases", metric: "expired_leases", operator: "gt", threshold: 0, severity: "critical" }
    ]
  });
  assert.equal(result.status, "critical");
  assert.deepEqual(result.decisions.map((item) => item.firing), [true, true, false]);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.decisions), true);
  assert.equal(Object.isFrozen(result.decisions[0]), true);
});

test("returns ok when no threshold fires and warning when only warning fires", () => {
  const rules = [
    { id: "backlog", metric: "queue_pending", operator: "gte", threshold: 5, severity: "warning" }
  ];
  assert.equal(evaluateRuntimeAlerts({ snapshot: snapshot(), rules }).status, "ok");
  assert.equal(evaluateRuntimeAlerts({
    snapshot: snapshot({ gauges: { queue_pending: 5 } }), rules
  }).status, "warning");
});

test("rejects malformed rules, duplicates, unsupported metrics and unsafe snapshots", () => {
  const base = snapshot();
  const valid = { id: "queue", metric: "queue_pending", operator: "gte", threshold: 1, severity: "warning" };
  assert.throws(() => evaluateRuntimeAlerts({ snapshot: base, rules: [] }), /1-64/);
  assert.throws(() => evaluateRuntimeAlerts({ snapshot: base, rules: [valid, valid] }), /unique/);
  assert.throws(() => evaluateRuntimeAlerts({ snapshot: base, rules: [{ ...valid, metric: "tenant_id" }] }), /Unsupported/);
  assert.throws(() => evaluateRuntimeAlerts({ snapshot: base, rules: [{ ...valid, threshold: -1 }] }), /threshold/);
  assert.throws(() => evaluateRuntimeAlerts({ snapshot: base, rules: [{ ...valid, operator: "eq" }] }), /operator/);
  assert.throws(() => evaluateRuntimeAlerts({ snapshot: base, rules: [{ ...valid, severity: "info" }] }), /severity/);
  assert.throws(() => evaluateRuntimeAlerts({
    snapshot: { counters: base.counters, gauges: { ...base.gauges, queue_pending: Number.MAX_SAFE_INTEGER + 1 } },
    rules: [valid]
  }), /valid queue_pending/);
});
