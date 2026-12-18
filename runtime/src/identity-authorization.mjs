function requiredText(value, name, max = 256) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max) {
    throw new TypeError(name + " must be a non-empty string of at most " + max + " characters");
  }
  return value.trim();
}

function expiryTimestamp(value) {
  const timestamp = value instanceof Date ? value.getTime() :
    (typeof value === "number" ? value : Date.parse(value));
  if (!Number.isFinite(timestamp)) return null;
  return timestamp;
}

function safeDecision(callback, event) {
  try { callback?.(Object.freeze(event)); } catch { /* telemetry must not change authorization */ }
}

/**
 * Creates a fail-closed bridge between host authentication and live tenant membership.
 *
 * verifyCredential must validate signature/issuer/audience and current session status.
 * resolveMembership must read current membership and effective permissions from the
 * authoritative tenant authorization store; it must not trust model or browser claims.
 */
export function createIdentityAuthorizationService({
  verifyCredential,
  resolveMembership,
  now = Date.now,
  onDecision
} = {}) {
  if (typeof verifyCredential !== "function") throw new TypeError("verifyCredential is required");
  if (typeof resolveMembership !== "function") throw new TypeError("resolveMembership is required");
  if (typeof now !== "function") throw new TypeError("now must be a function");

  const issued = new WeakMap();

  async function verify(credential) {
    let session;
    try {
      session = await verifyCredential({ credential });
    } catch {
      return null;
    }
    if (!session || session.revoked === true) return null;
    const subject = typeof session.subject === "string" ? session.subject.trim() : "";
    const sessionId = typeof session.sessionId === "string" ? session.sessionId.trim() : "";
    const expiresAt = expiryTimestamp(session.expiresAt);
    if (!subject || !sessionId || expiresAt === null || expiresAt <= now()) return null;
    return { subject, sessionId, expiresAt };
  }

  return Object.freeze({
    async authenticate({ credential } = {}) {
      if (typeof credential !== "string" || credential.length < 1 || credential.length > 8192) {
        return null;
      }
      const session = await verify(credential);
      if (!session) {
        safeDecision(onDecision, { outcome: "deny", reason: "invalid_session" });
        return null;
      }
      const identity = Object.freeze({
        subject: session.subject,
        sessionId: session.sessionId,
        expiresAt: session.expiresAt
      });
      // Keep credentials private to this service; never expose or log them.
      issued.set(identity, { credential, ...session });
      safeDecision(onDecision, { outcome: "allow", reason: "authenticated", subject: session.subject });
      return identity;
    },

    async authorize({ identity, permission, tenantId, projectId } = {}) {
      const state = identity && typeof identity === "object" ? issued.get(identity) : null;
      if (!state) {
        safeDecision(onDecision, { outcome: "deny", reason: "untrusted_identity" });
        return false;
      }
      let permissionValue, tenantValue, projectValue;
      try {
        permissionValue = requiredText(permission, "permission", 128);
        tenantValue = requiredText(tenantId, "tenantId", 128);
        projectValue = requiredText(projectId, "projectId", 128);
      } catch {
        safeDecision(onDecision, { outcome: "deny", reason: "invalid_scope_or_permission" });
        return false;
      }

      // Revalidate the session and membership on every authorization decision so
      // revocation and role/permission changes take effect without a stale cache.
      const current = await verify(state.credential);
      if (!current || current.subject !== state.subject || current.sessionId !== state.sessionId) {
        safeDecision(onDecision, { outcome: "deny", reason: "session_revoked_or_changed", subject: state.subject });
        return false;
      }

      let membership;
      try {
        membership = await resolveMembership({
          subject: state.subject,
          tenantId: tenantValue,
          projectId: projectValue
        });
      } catch {
        safeDecision(onDecision, { outcome: "deny", reason: "membership_lookup_failed", subject: state.subject });
        return false;
      }

      const allowed = membership?.active === true &&
        membership.tenantId === tenantValue &&
        membership.projectId === projectValue &&
        Array.isArray(membership.permissions) &&
        membership.permissions.includes(permissionValue);
      safeDecision(onDecision, {
        outcome: allowed ? "allow" : "deny",
        reason: allowed ? "permission_granted" : "membership_or_permission_denied",
        subject: state.subject,
        tenantId: tenantValue,
        projectId: projectValue,
        permission: permissionValue
      });
      return allowed;
    }
  });
}

/**
 * Adapter for createPostgresApprovalStore's existing authorize callback contract.
 * getAuthenticatedIdentity must read the current trusted server-side request/task
 * context (for example, from AsyncLocalStorage), never a browser/model-supplied ID.
 */
export function createApprovalAuthorizationAdapter({
  identityService,
  getAuthenticatedIdentity
} = {}) {
  if (!identityService || typeof identityService.authorize !== "function") {
    throw new TypeError("identityService with authorize() is required");
  }
  if (typeof getAuthenticatedIdentity !== "function") {
    throw new TypeError("getAuthenticatedIdentity is required");
  }

  return async ({ principalId, permission, tenantId, projectId } = {}) => {
    if (typeof principalId !== "string" || !principalId.trim()) return false;
    let identity;
    try {
      identity = await getAuthenticatedIdentity({ principalId: principalId.trim() });
    } catch {
      return false;
    }
    if (!identity || identity.subject !== principalId.trim()) return false;
    return identityService.authorize({ identity, permission, tenantId, projectId });
  };
}
