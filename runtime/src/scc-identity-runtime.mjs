import {
  buildSessionCookie,
  createOpaqueToken,
  deriveOpaqueTokenDigest
} from "./opaque-token.mjs";
import { createIdentityAuthorizationService } from "./identity-authorization.mjs";

/**
 * Compose SCC's PostgreSQL identity repository with opaque session verification
 * and the existing live authorization boundary.
 *
 * issueSession is an internal post-authentication operation: callers must first
 * complete password/MFA/invitation checks. This module does not authenticate
 * passwords, deliver email, or implement HTTP/CSRF middleware.
 */
export function createSccIdentityRuntime({
  store,
  keyring,
  sessionKeyId,
  sessionTtlMs = 8 * 60 * 60 * 1000,
  idleTimeoutMs = Math.min(sessionTtlMs, 30 * 60 * 1000),
  now = Date.now,
  randomBytesImpl,
  onDecision
} = {}) {
  if (!store || typeof store.createSession !== "function" ||
      typeof store.findActiveSession !== "function" ||
      typeof store.revokeSession !== "function" ||
      typeof store.revokeAllSessions !== "function" ||
      typeof store.resolveMembership !== "function") {
    throw new TypeError("store must implement SCC identity session and membership operations");
  }
  if (!keyring || typeof keyring.getKey !== "function") throw new TypeError("keyring.getKey is required");
  if (typeof sessionKeyId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(sessionKeyId)) {
    throw new TypeError("sessionKeyId must contain 1-64 URL-safe characters");
  }
  if (!Number.isInteger(sessionTtlMs) || sessionTtlMs < 60_000 || sessionTtlMs > 30 * 24 * 60 * 60 * 1000) {
    throw new RangeError("sessionTtlMs must be between one minute and 30 days");
  }
  if (!Number.isInteger(idleTimeoutMs) || idleTimeoutMs < 60_000 ||
      idleTimeoutMs > sessionTtlMs || idleTimeoutMs > 24 * 60 * 60 * 1000) {
    throw new RangeError("idleTimeoutMs must be between one minute and the absolute session TTL");
  }
  if (typeof now !== "function") throw new TypeError("now must be a function");

  async function verifyCredential({ credential } = {}) {
    let derived;
    try {
      derived = await deriveOpaqueTokenDigest({ token: credential, keyring });
      if (!derived) return null;
      const session = await store.findActiveSession({
        sessionHash: derived.digest,
        keyId: derived.keyId,
        now: new Date(now()),
        idleTimeoutMs
      });
      if (!session) return null;
      return {
        subject: session.principalId,
        sessionId: session.sessionId,
        expiresAt: session.expiresAt,
        revoked: false
      };
    } catch {
      return null;
    }
  }

  const authorization = createIdentityAuthorizationService({
    verifyCredential,
    resolveMembership: store.resolveMembership.bind(store),
    now,
    onDecision
  });

  return Object.freeze({
    async issueSession({ principalId } = {}) {
      const principal = typeof principalId === "string" ? principalId.trim() : "";
      if (!principal || principal.length > 128) throw new TypeError("principalId is required");
      const timestamp = now();
      if (!Number.isFinite(timestamp)) throw new TypeError("now() must return a finite timestamp");
      const expiresAt = new Date(timestamp + sessionTtlMs);
      const issued = await createOpaqueToken({
        keyId: sessionKeyId,
        keyring,
        ...(randomBytesImpl ? { randomBytesImpl } : {})
      });
      const created = await store.createSession({
        sessionHash: issued.digest,
        keyId: issued.keyId,
        principalId: principal,
        expiresAt
      });
      if (!created) return null;
      return Object.freeze({
        credential: issued.token,
        expiresAt,
        cookie: buildSessionCookie(issued.token, {
          maxAgeSeconds: Math.ceil(sessionTtlMs / 1000)
        })
      });
    },

    authenticate({ credential } = {}) {
      return authorization.authenticate({ credential });
    },

    authorize(input) {
      return authorization.authorize(input);
    },

    async revokeSession({ credential } = {}) {
      const derived = await deriveOpaqueTokenDigest({ token: credential, keyring }).catch(() => null);
      if (!derived) return false;
      return store.revokeSession({
        sessionHash: derived.digest,
        keyId: derived.keyId,
        revokedAt: new Date(now())
      });
    },

    revokeAllSessions({ principalId } = {}) {
      return store.revokeAllSessions({ principalId, revokedAt: new Date(now()) });
    },

    clearSessionCookie() {
      return buildSessionCookie(undefined, { clear: true });
    }
  });
}
