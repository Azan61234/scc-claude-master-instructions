const ALLOWED_STATUSES = new Set(["succeeded", "failed", "cancelled", "timed_out", "blocked"]);
const ALLOWED_TIERS = new Set(["haiku", "sonnet", "opus", "fable", "unknown"]);

/** Emits a strict allowlist of operational fields; never accepts prompts or raw outputs. */
export function createTelemetry({ sink, maxEvents = 1000, clock = () => Date.now() } = {}) {
  if (typeof sink !== "function") throw new TypeError("sink callback is required");
  if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > 100_000) {
    throw new RangeError("maxEvents must be between 1 and 100000");
  }
  let emitted = 0;
  return Object.freeze({
    async record(event = {}) {
      if (emitted >= maxEvents) return false;
      if (!ALLOWED_STATUSES.has(event.status)) throw new TypeError("Unsupported telemetry status");
      const durationMs = Number(event.durationMs);
      const inputTokens = Number(event.inputTokens ?? 0);
      const outputTokens = Number(event.outputTokens ?? 0);
      const costMicros = Number(event.costMicros ?? 0);
      for (const [name, value] of Object.entries({ durationMs, inputTokens, outputTokens, costMicros })) {
        if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`${name} must be a non-negative safe integer`);
      }
      const tier = ALLOWED_TIERS.has(event.modelTier) ? event.modelTier : "unknown";
      const safe = Object.freeze({
        timestamp: clock(),
        status: event.status,
        durationMs, inputTokens, outputTokens, costMicros,
        modelTier: tier,
        specialistId: typeof event.specialistId === "string" && /^[a-z0-9._-]{1,80}$/i.test(event.specialistId)
          ? event.specialistId : "unknown"
      });
      await sink(safe);
      emitted += 1;
      return true;
    },
    get count() { return emitted; }
  });
}
