const API_BASE = "https://api.stripe.com/v1";
const ENDPOINT = /^\/[a-z][a-z0-9_]*(?:\/[a-zA-Z0-9_]+)*$/;
const RESERVED_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function flatten(value, prefix, output) {
  if (value === null || value === undefined) return;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    if (typeof value === "number" && !Number.isFinite(value)) throw new TypeError("Stripe parameters must be finite");
    output.append(prefix, String(value));
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => flatten(item, prefix + "[" + index + "]", output));
    return;
  }
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError("Stripe parameters must contain only plain JSON values");
  }
  for (const [key, child] of Object.entries(value)) {
    if (RESERVED_KEYS.has(key)) throw new TypeError("Unsafe Stripe parameter key");
    flatten(child, prefix ? prefix + "[" + key + "]" : key, output);
  }
}

function encodeParameters(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.getPrototypeOf(input) !== Object.prototype) {
    throw new TypeError("Stripe write input must be a plain object");
  }
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key) || RESERVED_KEYS.has(key)) {
      throw new TypeError("Invalid Stripe parameter name");
    }
    flatten(value, key, body);
  }
  return body.toString();
}

/**
 * Stripe API v1 POST adapter.
 *
 * Stripe stores the first response for an idempotency key once endpoint execution
 * begins and may prune keys after they are at least 24 hours old. The runtime
 * therefore enforces a conservative 23-hour retry window. This adapter never
 * retries HTTP requests itself. Stripe does not consume SCC fencing tokens;
 * fencing is enforced locally by the PostgreSQL side-effect ledger.
 */
export function createStripeApiV1WriteAdapter({
  secretProvider,
  endpoint,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15_000,
  inputSchema = { type: "object" }
} = {}) {
  if (!secretProvider || typeof secretProvider.getRequired !== "function") {
    throw new TypeError("An allowlisted secretProvider is required");
  }
  if (typeof endpoint !== "string" || !ENDPOINT.test(endpoint) || endpoint.includes("//")) {
    throw new TypeError("A fixed Stripe API v1 endpoint path is required");
  }
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) {
    throw new RangeError("timeoutMs must be between 100 and 60000");
  }

  return Object.freeze({
    name: "stripe_" + endpoint.slice(1).replaceAll("/", "_"),
    description: "Create or update a Stripe API v1 resource with a stable idempotency key",
    inputSchema,
    effect: "write",
    supportsIdempotency: true,
    supportsFencing: false,
    idempotencyRetentionMs: 23 * 60 * 60 * 1000,
    target: "stripe:" + endpoint,
    async execute(input, context = {}) {
      const key = context.idempotencyKey;
      if (typeof key !== "string" || !key.trim() || key.length > 255) {
        throw new TypeError("A Stripe idempotency key of 1-255 characters is required");
      }
      if (!/^[a-zA-Z0-9_:.=-]+$/.test(key)) throw new TypeError("Stripe idempotency key contains unsupported characters");
      if (context.fencingToken === undefined || context.fencingToken === null) {
        throw new TypeError("SCC fencing context is required");
      }

      const secret = await secretProvider.getRequired("STRIPE_SECRET_KEY");
      if (typeof secret !== "string" || !secret.trim()) throw new Error("Stripe secret is unavailable");
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(new Error("Stripe request timeout")), timeoutMs);
      try {
        const response = await fetchImpl(API_BASE + endpoint, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + secret,
            "Content-Type": "application/x-www-form-urlencoded",
            "Idempotency-Key": key
          },
          body: encodeParameters(input),
          signal: controller.signal
        });
        const raw = await response.text();
        let payload;
        try { payload = raw ? JSON.parse(raw) : {}; }
        catch { throw Object.assign(new Error("Stripe returned an invalid response"), { code: "STRIPE_INVALID_RESPONSE" }); }
        if (!response.ok) {
          // Do not classify a provider response as safe to retry here. The wrapper
          // quarantines it; operator reconciliation must inspect authoritative Stripe data.
          throw Object.assign(new Error("Stripe request was not successful"), {
            code: "STRIPE_HTTP_" + response.status
          });
        }
        return {
          reference: typeof payload.id === "string" ? payload.id : null,
          object: typeof payload.object === "string" ? payload.object : null,
          status: typeof payload.status === "string" ? payload.status : null,
          requestId: response.headers?.get?.("request-id") ?? null
        };
      } finally {
        clearTimeout(timeout);
      }
    }
  });
}
