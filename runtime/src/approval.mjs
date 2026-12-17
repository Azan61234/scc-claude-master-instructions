import { createHash } from "node:crypto";

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

export function payloadHash(payload) {
  return createHash("sha256").update(JSON.stringify(canonical(payload))).digest("hex");
}

export function createApprovalRequest({ action, target, payload, expiresAt }) {
  if (!action || !target || payload === undefined || !Number.isFinite(expiresAt)) {
    throw new TypeError("action, target, payload and expiresAt are required");
  }
  const hash = payloadHash(payload);
  return { requestId: createHash("sha256").update(`${action}| ${target}|${hash}|${expiresAt}`).digest("hex"),
    action, target, payloadHash: hash, expiresAt };
}

export function verifyApproval({ request, approval, payload, now = Date.now() }) {
  if (!request || !approval || !approval.approverId || approval.approved !== true) return { valid: false, reason: "approval_missing_or_denied" };
  if (now > request.expiresAt) return { valid: false, reason: "approval_expired" };
  if (approval.requestId !== request.requestId) return { valid: false, reason: "request_mismatch" };
  if (payloadHash(payload) !== request.payloadHash) return { valid: false, reason: "payload_changed" };
  return { valid: true, approverId: approval.approverId };
}
