import { createMemoryService } from "./memory-service.mjs";

function requiredScopeText(value, name) {
  if (typeof value !== "string" || !value.trim() || value.length > 128) {
    throw new TypeError(name + " must be a non-empty string of at most 128 characters");
  }
  return value.trim();
}

function authorizationError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Binds memory operations to the current trusted server-side identity context.
 * Caller-supplied tenant/project fields are always overwritten by the context.
 * The host must implement getAuthenticatedContext() using trusted request/task
 * state (for example AsyncLocalStorage), never browser or model-supplied fields.
 */
export function createAuthenticatedMemoryService({
  store,
  identityService,
  getAuthenticatedContext,
  clock,
  maxItems,
  maxAgeMs
} = {}) {
  if (typeof identityService?.authorize !== "function") {
    throw new TypeError("identityService.authorize is required");
  }
  if (typeof getAuthenticatedContext !== "function") {
    throw new TypeError("getAuthenticatedContext is required");
  }

  const memory = createMemoryService({ store, clock, maxItems, maxAgeMs });

  async function trustedScope(permission) {
    let context;
    try { context = await getAuthenticatedContext(); } catch {
      throw authorizationError("UNAUTHENTICATED", "Authenticated context is unavailable");
    }
    if (!context || !context.identity) {
      throw authorizationError("UNAUTHENTICATED", "Authenticated context is unavailable");
    }

    let tenantId, projectId;
    try {
      tenantId = requiredScopeText(context.tenantId, "tenantId");
      projectId = requiredScopeText(context.projectId, "projectId");
    } catch {
      throw authorizationError("UNAUTHENTICATED", "Authenticated context is invalid");
    }

    let allowed = false;
    try {
      allowed = await identityService.authorize({
        identity: context.identity,
        permission,
        tenantId,
        projectId
      }) === true;
    } catch { /* authorization failures must deny */ }
    if (!allowed) throw authorizationError("FORBIDDEN", "Memory access is not authorized");
    return { tenantId, projectId };
  }

  return Object.freeze({
    async remember(input = {}) {
      const scope = await trustedScope("memory:write");
      return memory.remember({ ...input, ...scope });
    },
    async retrieve(input = {}) {
      const scope = await trustedScope("memory:read");
      return memory.retrieve({ ...input, ...scope });
    }
  });
}
