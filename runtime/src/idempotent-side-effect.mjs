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
 * Executes one external write behind the durable idempotency ledger.
 * beforeExecute is the final authorization gate and runs only after a fresh
 * fenced claim, but before the provider can be called. A denied gate releases
 * that claim to retryable only while the same task lease remains active.
 */
export async function executeIdempotentSideEffect({
  store, tool, input, tenantId, projectId, planId, taskId, workerId,
  idempotencyKey, fencingToken, beforeExecute = null
} = {}) {
  if (!store || typeof store.begin !== "function" ||
      typeof store.complete !== "function" || typeof store.markIndeterminate !== "function") {
    throw new TypeError("A side-effect store with begin, complete and markIndeterminate is required");
  }
  if (beforeExecute !== null && typeof beforeExecute !== "function") {
    throw new TypeError("beforeExecute must be a function when provided");
  }
  if (beforeExecute && typeof store.abortBeforeExecution !== "function") {
    throw new TypeError("A gated write requires store.abortBeforeExecution");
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

  if (beforeExecute) {
    let gate;
    try {
      gate = await beforeExecute();
    } catch {
      gate = { status: "gate_error" };
    }
    if (gate !== true && gate?.status !== "consumed") {
      const safeReason = typeof gate?.reason === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(gate.reason)
        ? gate.reason : (typeof gate?.status === "string" && /^[a-z_]{1,48}$/.test(gate.status)
          ? gate.status : "authorization_not_consumed");
      let released = false;
      try {
        released = await store.abortBeforeExecution({
          tenantId, projectId, toolName: tool.name, idempotencyKey,
          planId, taskId, workerId, fencingToken,
          errorCode: "WRITE_AUTHORIZATION_NOT_CONSUMED"
        });
      } catch {
        released = false;
      }
      return released
        ? { status: "blocked", reason: safeReason }
        : { status: "indeterminate", reason: "pre_execution_release_unconfirmed" };
    }
  }

  try {
    const result = await tool.execute(input, Object.freeze({ idempotencyKey, fencingToken: String(fencingToken) }));
    const resultReference = typeof result?.reference === "string" ? result.reference.slice(0, 512) : null;
    const saved = await store.complete({
      tenantId, projectId, toolName: tool.name, idempotencyKey,
      planId, taskId, workerId, fencingToken, resultReference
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
