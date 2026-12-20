import { createOpaqueToken, deriveOpaqueTokenDigest } from "./opaque-token.mjs";

function requiredText(value, name, max = 128) {
  if (typeof value !== "string" || value.trim().length < 1 || value.length > max) {
    throw new TypeError(name + " is required");
  }
  return value.trim();
}

export function createSccServiceIdentityService({
  store,
  keyring,
  credentialKeyId,
  now = Date.now,
  randomBytesImpl
} = {}) {
  const required = [
    "createServiceIdentity", "createServiceCredential",
    "findActiveServiceCredential", "touchServiceCredential",
    "revokeServiceCredential", "disableServiceIdentity"
  ];
  if (!store || required.some(name => typeof store[name] !== "function")) {
    throw new TypeError("store must implement SCC service identity operations");
  }
  if (!keyring || typeof keyring.getKey !== "function") throw new TypeError("keyring.getKey is required");
  const activeKeyId = requiredText(credentialKeyId, "credentialKeyId", 64);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(activeKeyId)) throw new TypeError("credentialKeyId is invalid");
  if (typeof now !== "function") throw new TypeError("now must be a function");

  async function derive(credential) {
    return deriveOpaqueTokenDigest({ token: credential, keyring }).catch(() => null);
  }

  return Object.freeze({
    /** Caller must authorize identity:manage; the store rechecks the permission in PostgreSQL. */
    createIdentity(input) {
      return store.createServiceIdentity(input);
    },

    /** Returns the raw credential exactly once; caller must display/store it securely. */
    async issueCredential({ principalId, createdBy, scopes, expiresAt } = {}) {
      const serviceId = requiredText(principalId, "principalId");
      const actor = requiredText(createdBy, "createdBy");
      const expiry = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
      const timestamp = now();
      if (!Number.isFinite(timestamp) || !Number.isFinite(expiry.getTime()) ||
          expiry.getTime() <= timestamp || expiry.getTime() > timestamp + 90 * 24 * 60 * 60 * 1000) {
        throw new RangeError("expiresAt must be within the next 90 days");
      }
      const issued = await createOpaqueToken({
        keyId: activeKeyId,
        keyring,
        ...(randomBytesImpl ? { randomBytesImpl } : {})
      });
      const saved = await store.createServiceCredential({
        credentialHash: issued.digest,
        keyId: issued.keyId,
        principalId: serviceId,
        createdBy: actor,
        scopes,
        expiresAt: expiry
      });
      if (!saved) return null;
      return Object.freeze({
        credential: issued.token,
        principalId: serviceId,
        tenantId: saved.tenantId,
        projectId: saved.projectId,
        scopes: saved.scopes,
        expiresAt: saved.expiresAt
      });
    },

    /** New credential creation and old credential revocation happen in one PostgreSQL transaction. */
    async rotateCredential({ principalId, createdBy, scopes, expiresAt, previousCredential } = {}) {
      const serviceId = requiredText(principalId, "principalId");
      const actor = requiredText(createdBy, "createdBy");
      const previous = await derive(previousCredential);
      if (!previous) return null;
      const expiry = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
      const timestamp = now();
      if (!Number.isFinite(timestamp) || !Number.isFinite(expiry.getTime()) ||
          expiry.getTime() <= timestamp || expiry.getTime() > timestamp + 90 * 24 * 60 * 60 * 1000) {
        throw new RangeError("expiresAt must be within the next 90 days");
      }
      const issued = await createOpaqueToken({
        keyId: activeKeyId,
        keyring,
        ...(randomBytesImpl ? { randomBytesImpl } : {})
      });
      const saved = await store.createServiceCredential({
        credentialHash: issued.digest,
        keyId: issued.keyId,
        principalId: serviceId,
        createdBy: actor,
        scopes,
        expiresAt: expiry,
        rotatedFrom: previous.digest
      });
      if (!saved) return null;
      return Object.freeze({
        credential: issued.token,
        principalId: serviceId,
        tenantId: saved.tenantId,
        projectId: saved.projectId,
        scopes: saved.scopes,
        expiresAt: saved.expiresAt
      });
    },

    async authenticate({ credential } = {}) {
      const derived = await derive(credential);
      if (!derived) return null;
      const identity = await store.findActiveServiceCredential({
        credentialHash: derived.digest,
        keyId: derived.keyId,
        now: new Date(now())
      });
      if (!identity) return null;
      const touched = await store.touchServiceCredential({
        credentialHash: derived.digest,
        keyId: derived.keyId,
        now: new Date(now())
      });
      if (!touched) return null;
      return Object.freeze({
        subject: identity.principalId,
        tenantId: identity.tenantId,
        projectId: identity.projectId,
        scopes: Object.freeze([...identity.scopes]),
        isServiceIdentity: true,
        expiresAt: identity.expiresAt
      });
    },

    authorize({ identity, scope, tenantId, projectId } = {}) {
      if (!identity || identity.isServiceIdentity !== true ||
          typeof scope !== "string" || !identity.scopes.includes(scope)) return false;
      return identity.tenantId === tenantId && identity.projectId === projectId;
    },

    revokeCredential({ credential, revokedBy } = {}) {
      return derive(credential).then(derived => {
        if (!derived) return false;
        return store.revokeServiceCredential({
          credentialHash: derived.digest,
          keyId: derived.keyId,
          revokedBy,
          revokedAt: new Date(now())
        });
      });
    },

    disableIdentity({ principalId, disabledBy } = {}) {
      return store.disableServiceIdentity({
        principalId, disabledBy, disabledAt: new Date(now())
      });
    }
  });
}
