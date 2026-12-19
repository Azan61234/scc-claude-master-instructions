const BEARER_CREDENTIAL = /^scc1\.[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9_-]{43}$/;

function required(value, name, max = 128) {
  if (typeof value !== "string" || value.trim().length < 1 || value.length > max) {
    throw new TypeError(name + " is required");
  }
  return value.trim();
}

/**
 * Strict Authorization: Bearer adapter for SCC workers and service-to-service
 * APIs. Tenant/project values must come from trusted server-side task routing,
 * never from model-generated or arbitrary request-body fields.
 */
export function createSccServiceBearerGuard({ serviceIdentityService } = {}) {
  if (!serviceIdentityService ||
      typeof serviceIdentityService.authenticate !== "function" ||
      typeof serviceIdentityService.authorize !== "function") {
    throw new TypeError("serviceIdentityService.authenticate/authorize are required");
  }

  return Object.freeze({
    async authenticateRequest({
      authorization,
      tenantId,
      projectId,
      requiredScope
    } = {}) {
      if (typeof authorization !== "string" || authorization.length > 512) return null;
      const match = /^Bearer ([^\s]+)$/i.exec(authorization.trim());
      if (!match || !BEARER_CREDENTIAL.test(match[1])) return null;
      let tenant, project, scope;
      try {
        tenant = required(tenantId, "tenantId");
        project = required(projectId, "projectId");
        scope = required(requiredScope, "requiredScope", 128);
      } catch {
        return null;
      }
      let identity;
      try {
        identity = await serviceIdentityService.authenticate({ credential: match[1] });
      } catch {
        return null;
      }
      if (!identity) return null;
      try {
        if (!serviceIdentityService.authorize({
          identity, scope, tenantId: tenant, projectId: project
        })) return null;
      } catch {
        return null;
      }
      return identity;
    }
  });
}
