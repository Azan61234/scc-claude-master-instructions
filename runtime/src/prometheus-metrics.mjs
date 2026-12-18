const COUNTERS = Object.freeze([
  "tasks_claimed", "tasks_succeeded", "tasks_failed", "tasks_retried",
  "tasks_dead_lettered", "tasks_lease_lost", "outbox_published",
  "outbox_republished", "side_effect_indeterminate", "side_effect_replayed"
]);
const GAUGES = Object.freeze(["active_workers", "pending_outbox", "queue_pending", "expired_leases"]);

function metricValue(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(name + " must be a non-negative safe integer");
  }
  return value;
}

/**
 * Render the fixed-cardinality runtime snapshot as Prometheus text exposition.
 * No labels are accepted: tenant IDs, task IDs and arbitrary values must never
 * become metric labels. The HTTP handler and scrape authentication belong to
 * the deployment's composition root.
 */
export function renderPrometheusMetrics(snapshot) {
  if (!snapshot || typeof snapshot !== "object" ||
      !snapshot.counters || typeof snapshot.counters !== "object" ||
      !snapshot.gauges || typeof snapshot.gauges !== "object") {
    throw new TypeError("A runtime metrics snapshot is required");
  }

  const lines = [];
  for (const name of COUNTERS) {
    const metric = "scc_runtime_" + name + "_total";
    lines.push("# HELP " + metric + " SCC runtime " + name.replaceAll("_", " ") + ".");
    lines.push("# TYPE " + metric + " counter");
    lines.push(metric + " " + metricValue(snapshot.counters[name], name));
  }
  for (const name of GAUGES) {
    const metric = "scc_runtime_" + name;
    lines.push("# HELP " + metric + " SCC runtime " + name.replaceAll("_", " ") + ".");
    lines.push("# TYPE " + metric + " gauge");
    lines.push(metric + " " + metricValue(snapshot.gauges[name], name));
  }
  return lines.join("\n") + "\n";
}

export const PROMETHEUS_CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";
