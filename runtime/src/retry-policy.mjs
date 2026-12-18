const RETRYABLE_CATEGORIES = new Set(["TRANSIENT", "RATE_LIMIT", "UPSTREAM_UNAVAILABLE", "TIMEOUT"]);

export function classifyTaskFailure(error) {
  const code = typeof error?.code === "string" ? error.code.toUpperCase() : "";
  if (error?.retryable === true) return "TRANSIENT";
  if (RETRYABLE_CATEGORIES.has(code)) return code;
  if (code === "ETIMEDOUT" || code === "ECONNRESET" || code === "EAI_AGAIN") return "TRANSIENT";
  if (code === "429" || code === "RATE_LIMITED") return "RATE_LIMIT";
  if (code === "UPSTREAM_5XX" || code === "SERVICE_UNAVAILABLE") return "UPSTREAM_UNAVAILABLE";
  return "PERMANENT";
}

export function calculateRetryDelay({
  attempt, baseDelayMs = 1000, maxDelayMs = 300000, jitterRatio = 0.2, random = Math.random
} = {}) {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 20) throw new RangeError("attempt must be 1-20");
  if (!Number.isInteger(baseDelayMs) || baseDelayMs < 100 || baseDelayMs > 60000) throw new RangeError("baseDelayMs must be 100-60000");
  if (!Number.isInteger(maxDelayMs) || maxDelayMs < baseDelayMs || maxDelayMs > 3600000) throw new RangeError("maxDelayMs must be baseDelayMs-3600000");
  if (typeof jitterRatio !== "number" || jitterRatio < 0 || jitterRatio > 0.5) throw new RangeError("jitterRatio must be 0-0.5");
  if (typeof random !== "function") throw new TypeError("random must be a function");
  const sample = random();
  if (typeof sample !== "number" || sample < 0 || sample >= 1) throw new RangeError("random must return a value in [0, 1)");
  const ceiling = Math.min(maxDelayMs, baseDelayMs * (2 ** (attempt - 1)));
  const factor = 1 - jitterRatio + (2 * jitterRatio * sample);
  return Math.max(1, Math.min(maxDelayMs, Math.round(ceiling * factor)));
}
