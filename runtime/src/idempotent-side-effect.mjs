import { createHash } from "node:crypto";

function canonical(value, seen = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Payload numbers must be finite");
    return JSON.stringify(value);
  }
  if (typeof value !== "object" || value === undefined) throw new TypeError("Payload must contain only JSON values");
  if (seen.has(value)) throw new TypeError("Payload must not contain cycles");
  seen.add(value);
  let output;
  if (Array.isArray(value)) output = "[" + value.map(item => canonical(item, seen)).join(",") + "]";
  else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new TypeError("Payload objects must be plain objects");
    output = "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key], seen)).join(",") + "}";
  }
  seen.delete(value);
  return output;
}

export function hashSideEffectPayload(payload) {
  return createHash("sha256").update(canonical(payload)).digest("hex");
}

/**
 * Executes one external write behind a durable idempotency ledger.
 * The downstream adapter MUST honor the supplied idempotencyKey itself.
 * Unknown outcomes are quarantined; they are never automatically retried.
 */
export async function executeIdempotentSideEffect({
  store, tool, input, tenantId, projectId, planId, taskId, workerId, idempotencyKey, fencingToken
} = {}) {
  if (!store || typeof store.begin !== "function" ||
      typeof store.complete !== "function" || typeof store.markIndeterminate !== "function") {
    throw new TypeError("A side-effect store with begin, complete and markIndeterminate is required");
  }
  if (!tool || tool.effect !== "write" || tool.supportsIdempotency !== true ||
      typeof tool.execute !== "function" || typeof tool.name !== "string") {
    throw new TypeError("Write tool must explicitly support downstream idempotency");
  }
  if (typeof taskId !== "string" || !taskId.trim() ||
      typeof idempotencyKey !== "string" || !idempotencyKey.trim()) {
    throw new TypeError("taskId and idempotencyKey are required");
  }
  const requestHash = hashSideEffectPayload({ toolName: tool.name, input });
  const claim = await store.begin({
    tenantId, projectId, toolName: tool.name, idempotencyKey,
    requestHash, planId, taskId, workerId, fencingToken,
    maxIdempotencyAgeMs: tool.idempotencyRetentionMs ?? null
  });
  if (claim.status !== "acquired") return { status: claim.status, resultReference: claim.resultReference };

  try {
    const result = await tool.execute(input, Object.freeze({ idempotencyKey, fencingToken: String(fencingToken) }));
    const resultReference = typeof result?.reference === "string" ? result.reference.slice(0, 512) : null;
    const saved = await store.complete({
      tenantId, projectId, toolName: tool.name, idempotencyKey, planId, taskId, workerId, fencingToken, resultReference
    });
    if (!saved) return { status: "indeterminate" };
    return { status: "executed", result };
  } catch (error) {
    const errorCode = typeof error?.code === "string" ? error.code : "SIDE_EFFECT_OUTCOME_UNKNOWN";
    await store.markIndeterminate({
      tenantId, projectId, toolName: tool.name, idempotencyKey, fencingToken, errorCode
    });
    return { status: "indeterminate" };
  }
}
