import test from "node:test";
import assert from "node:assert/strict";
import { createRuntimeMetrics } from "../src/runtime-metrics.mjs";
import {
  PROMETHEUS_CONTENT_TYPE,
  renderPrometheusMetrics
} from "../src/prometheus-metrics.mjs";

test("Prometheus exporter emits fixed-cardinality counters and gauges", () => {
  const metrics = createRuntimeMetrics({ clock: () => 1234 });
  metrics.increment("tasks_claimed", 3);
  metrics.increment("tasks_succeeded", 2);
  metrics.setGauge("active_workers", 4);
  metrics.setGauge("pending_outbox", 7);
  const output = renderPrometheusMetrics(metrics.snapshot());

  assert.equal(PROMETHEUS_CONTENT_TYPE, "text/plain; version=0.0.4; charset=utf-8");
  assert.match(output, /# TYPE scc_runtime_tasks_claimed_total counter\nscc_runtime_tasks_claimed_total 3/);
  assert.match(output, /# TYPE scc_runtime_active_workers gauge\nscc_runtime_active_workers 4/);
  assert.match(output, /scc_runtime_pending_outbox 7/);
  assert.match(output, /scc_runtime_side_effect_indeterminate_total 0/);
  assert.equal(output.endsWith("\n"), true);
  assert.equal(output.includes("1234"), false, "snapshot timestamps are not exported as metric labels or values");
});

test("Prometheus exporter rejects incomplete and unsafe snapshots", () => {
  assert.throws(() => renderPrometheusMetrics(null), /snapshot/);
  assert.throws(() => renderPrometheusMetrics({ counters: {}, gauges: {} }), /tasks_claimed/);
  assert.throws(() => renderPrometheusMetrics({
    counters: { tasks_claimed: -1 }, gauges: {}
  }), /non-negative safe integer/);
  assert.throws(() => renderPrometheusMetrics({
    counters: { tasks_claimed: 1.5 }, gauges: {}
  }), /non-negative safe integer/);
});

test("Prometheus output never accepts dynamic labels or arbitrary metric names", () => {
  const metrics = createRuntimeMetrics();
  const base = metrics.snapshot();
  const snapshot = {
    counters: { ...base.counters, tenant_secret: 9 },
    gauges: { ...base.gauges, task_id: 4 }
  };
  const output = renderPrometheusMetrics(snapshot);
  assert.equal(output.includes("tenant_secret"), false);
  assert.equal(output.includes("task_id"), false);
  assert.equal(output.includes("{"), false);
});
