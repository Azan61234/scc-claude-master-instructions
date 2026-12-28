const COUNTERS = new Set([
  "tasks_claimed", "tasks_succeeded", "tasks_failed", "tasks_retried",
  "tasks_dead_lettered", "tasks_lease_lost", "outbox_published",
  "outbox_republished", "side_effect_indeterminate", "side_effect_replayed"
]);
const GAUGES = new Set(["active_workers", "pending_outbox", "queue_pending", "expired_leases"]);
const RULE_ID = /^[a-z][a-z0-9_-]{0,63}$/;

/**
 * Evaluate a deployment-supplied, bounded set of threshold rules against one
 * fixed-cardinality SCC runtime snapshot. This is a deterministic decision
 * helper, not a time-windowed alert manager or notification transport.
 */
export function evaluateRuntimeAlerts({ snapshot, rules } = {}) {
  if (!snapshot || typeof snapshot !== "object" ||
      !snapshot.counters || typeof snapshot.counters !== "object" ||
      !snapshot.gauges || typeof snapshot.gauges !== "object") {
    throw new TypeError("A runtime metrics snapshot is required");
  }
  if (!Array.isArray(rules) || rules.length < 1 || rules.length > 64) {
    throw new RangeError("rules must contain 1-64 entries");
  }

  const seen = new Set();
  const decisions = rules.map((rule) => {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
      throw new TypeError("Each alert rule must be an object");
    }
    const { id, metric, operator, threshold, severity } = rule;
    if (typeof id !== "string" || !RULE_ID.test(id) || seen.has(id)) {
      throw new TypeError("Alert rule IDs must be unique valid identifiers");
    }
    seen.add(id);
    if (typeof metric !== "string" || (!COUNTERS.has(metric) && !GAUGES.has(metric))) {
      throw new TypeError("Unsupported runtime metric");
    }
    if (operator !== "gte" && operator !== "gt") {
      throw new TypeError("operator must be gte or gt");
    }
    if (!Number.isSafeInteger(threshold) || threshold < 0) {
      throw new TypeError("threshold must be a non-negative safe integer");
    }
    if (severity !== "warning" && severity !== "critical") {
      throw new TypeError("severity must be warning or critical");
    }

    const family = COUNTERS.has(metric) ? snapshot.counters : snapshot.gauges;
    const value = family[metric];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError("Snapshot is missing a valid " + metric + " value");
    }
    const firing = operator === "gte" ? value >= threshold : value > threshold;
    return Object.freeze({ id, metric, severity, value, threshold, operator, firing });
  });

  const frozen = Object.freeze(decisions);
  return Object.freeze({
    status: frozen.some((item) => item.firing && item.severity === "critical")
      ? "critical"
      : frozen.some((item) => item.firing) ? "warning" : "ok",
    decisions: frozen
  });
}
