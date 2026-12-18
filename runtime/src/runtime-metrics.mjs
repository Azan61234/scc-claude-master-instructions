const COUNTERS = new Set([
  "tasks_claimed", "tasks_succeeded", "tasks_failed", "tasks_retried",
  "tasks_dead_lettered", "tasks_lease_lost", "outbox_published",
  "outbox_republished", "side_effect_indeterminate", "side_effect_replayed"
]);
const GAUGES = new Set(["active_workers", "pending_outbox", "queue_pending", "expired_leases"]);

/**
 * Bounded-cardinality in-process metrics. Export snapshots to the deployment's
 * metrics backend; never attach tenant IDs, task IDs, prompts or arbitrary labels.
 */
export function createRuntimeMetrics({ clock = () => Date.now() } = {}) {
  const counters = Object.fromEntries([...COUNTERS].map(name => [name, 0]));
  const gauges = Object.fromEntries([...GAUGES].map(name => [name, 0]));
  function value(input, name) {
    if (!Number.isSafeInteger(input) || input < 0) throw new TypeError(name + " must be a non-negative safe integer");
    return input;
  }
  return Object.freeze({
    increment(name, amount = 1) {
      if (!COUNTERS.has(name)) throw new TypeError("Unsupported counter");
      counters[name] += value(amount, "amount");
      if (!Number.isSafeInteger(counters[name])) throw new RangeError("Counter overflow");
      return counters[name];
    },
    setGauge(name, next) {
      if (!GAUGES.has(name)) throw new TypeError("Unsupported gauge");
      gauges[name] = value(next, "gauge");
      return gauges[name];
    },
    snapshot() {
      return Object.freeze({
        timestamp: clock(),
        counters: Object.freeze({ ...counters }),
        gauges: Object.freeze({ ...gauges })
      });
    }
  });
}
