/**
 * Transport-neutral worker request authorization adapter.
 * The resolver must derive scope exclusively from trusted server-side routing.
 */
function readAuthorization(request) {
  const headers = request?.headers;
  if (headers && typeof headers.get === "function") return headers.get("authorization");
  const value = headers?.authorization;
  return Array.isArray(value) ? null : value;
}
function validScopeContext(value) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    typeof value.tenantId === "string" && value.tenantId.trim().length > 0 &&
    typeof value.projectId === "string" && value.projectId.trim().length > 0 &&
    typeof value.requiredScope === "string" && value.requiredScope.trim().length > 0;
}
export function createSccWorkerRequestGuard({ serviceBearerGuard, resolveTrustedTaskContext } = {}) {
  if (!serviceBearerGuard || typeof serviceBearerGuard.authenticateRequest !== "function") {
    throw new TypeError("serviceBearerGuard.authenticateRequest is required");
  }
  if (typeof resolveTrustedTaskContext !== "function") {
    throw new TypeError("trusted resolveTrustedTaskContext callback is required");
  }
  return Object.freeze({
    async authenticateRequest({ request } = {}) {
      if (!request || typeof request !== "object") return null;
      const authorization = readAuthorization(request);
      if (typeof authorization !== "string" || authorization.length > 512) return null;
      let context;
      try { context = await resolveTrustedTaskContext(request); } catch { return null; }
      if (!validScopeContext(context)) return null;
      let identity;
      try {
        identity = await serviceBearerGuard.authenticateRequest({
          authorization,
          tenantId: context.tenantId,
          projectId: context.projectId,
          requiredScope: context.requiredScope
        });
      } catch { return null; }
      if (!identity) return null;
      return Object.freeze({
        identity,
        tenantId: context.tenantId,
        projectId: context.projectId,
        requiredScope: context.requiredScope
      });
    }
  });
}
