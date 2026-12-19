import { randomUUID } from "node:crypto";
import { createOpaqueToken, deriveOpaqueTokenDigest } from "./opaque-token.mjs";

function textId(value, name, max = 128) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max) {
    throw new TypeError(name + " is required");
  }
  return value.trim();
}

/**
 * SCC-owned TOTP enrollment and second-factor verification.
 * Every operation is gated by trusted-context authorization. Enrollment,
 * recovery-code issuance and factor disable also require recent reauthentication.
 * The composition root must derive authContext from the verified server session.
 */
export function createMfaService({
  store,
  totp,
  secretCipher,
  recoveryKeyring,
  recoveryKeyId,
  rateLimiter,
  authorize,
  requireRecentAuthentication,
  issuer = "Sapphire Consulting Corporation",
  now = Date.now,
  randomBytesImpl
} = {}) {
  const required = [
    "createTotpFactor", "findTotpFactor", "activateTotpFactor",
    "consumeTotpStep", "disableTotpFactor", "replaceRecoveryCodes",
    "consumeRecoveryCode"
  ];
  if (!store || required.some(name => typeof store[name] !== "function")) {
    throw new TypeError("store must implement SCC TOTP and recovery-code operations");
  }
  if (!totp || typeof totp.generateSecret !== "function" ||
      typeof totp.generateUri !== "function" || typeof totp.verifyCode !== "function") {
    throw new TypeError("a configured SCC TOTP provider is required");
  }
  if (!secretCipher || typeof secretCipher.encrypt !== "function" ||
      typeof secretCipher.decrypt !== "function") {
    throw new TypeError("an authenticated TOTP secret cipher is required");
  }
  if (!recoveryKeyring || typeof recoveryKeyring.getKey !== "function") {
    throw new TypeError("recoveryKeyring.getKey is required");
  }
  if (!rateLimiter || typeof rateLimiter.consume !== "function") {
    throw new TypeError("a distributed rateLimiter.consume interface is required");
  }
  if (typeof authorize !== "function") {
    throw new TypeError("an authorization callback is required for every MFA operation");
  }
  if (typeof requireRecentAuthentication !== "function") {
    throw new TypeError("a recent-authentication callback is required for MFA security changes");
  }
  const recoveryVersion = textId(recoveryKeyId, "recoveryKeyId", 64);
  const serviceIssuer = textId(issuer, "issuer", 128);
  if (typeof now !== "function") throw new TypeError("now must be a function");

  async function authorized(principalId, action, authContext, requireRecent = false) {
    if (!authContext || typeof authContext !== "object" || Array.isArray(authContext)) return false;
    try {
      if (await authorize({ principalId, action, authContext }) !== true) return false;
      if (requireRecent && await requireRecentAuthentication({ principalId, action, authContext }) !== true) return false;
      return true;
    } catch {
      return false;
    }
  }

  async function allowed(action, principalId, factorId, limit, windowMs) {
    try {
      const key = ["mfa", action, principalId, factorId || "none"].join(":");
      const result = await rateLimiter.consume(key, { limit, windowMs });
      return result?.allowed === true;
    } catch {
      return false;
    }
  }

  return Object.freeze({
    async beginTotpEnrollment({ principalId, email, authContext } = {}) {
      const principal = textId(principalId, "principalId");
      const label = textId(email, "email", 320);
      if (!await authorized(principal, "mfa:enroll", authContext, true)) return null;
      if (!await allowed("enroll", principal, null, 3, 60 * 60 * 1000)) return null;
      const factorId = randomUUID();
      const secret = totp.generateSecret();
      const uri = totp.generateUri({ issuer: serviceIssuer, label, secret });
      const encrypted = await secretCipher.encrypt({ principalId: principal, factorId, secret });
      const created = await store.createTotpFactor({
        factorId,
        principalId: principal,
        secretCiphertext: encrypted.ciphertext,
        encryptionKeyId: encrypted.keyId
      });
      if (!created) return null;
      return Object.freeze({ factorId, uri });
    },

    async confirmTotpEnrollment({ principalId, factorId, token, authContext } = {}) {
      const principal = textId(principalId, "principalId");
      const factor = textId(factorId, "factorId");
      if (!await authorized(principal, "mfa:enroll", authContext, true)) return false;
      if (!await allowed("confirm", principal, factor, 5, 5 * 60 * 1000)) return false;
      const record = await store.findTotpFactor({ principalId: principal, factorId: factor });
      if (!record || record.verifiedAt) return false;
      const secret = await secretCipher.decrypt({
        principalId: principal,
        factorId: factor,
        keyId: record.encryptionKeyId,
        ciphertext: record.secretCiphertext
      });
      const timestamp = now();
      if (!Number.isFinite(timestamp)) throw new TypeError("now() must return a finite timestamp");
      const result = await totp.verifyCode({
        secret,
        token,
        ...(record.lastTotpStep === null ? {} : { afterTimeStep: record.lastTotpStep }),
        epoch: Math.floor(timestamp / 1000)
      });
      if (!result.valid) return false;
      return store.activateTotpFactor({
        principalId: principal,
        factorId: factor,
        timeStep: result.timeStep,
        verifiedAt: new Date(timestamp)
      });
    },

    async verifyTotp({ principalId, factorId, token, authContext } = {}) {
      const principal = textId(principalId, "principalId");
      const factor = textId(factorId, "factorId");
      if (!await authorized(principal, "mfa:verify", authContext)) return false;
      if (!await allowed("verify", principal, factor, 5, 5 * 60 * 1000)) return false;
      const record = await store.findTotpFactor({ principalId: principal, factorId: factor });
      if (!record || !record.verifiedAt) return false;
      const secret = await secretCipher.decrypt({
        principalId: principal,
        factorId: factor,
        keyId: record.encryptionKeyId,
        ciphertext: record.secretCiphertext
      });
      const timestamp = now();
      if (!Number.isFinite(timestamp)) throw new TypeError("now() must return a finite timestamp");
      const result = await totp.verifyCode({
        secret,
        token,
        ...(record.lastTotpStep === null ? {} : { afterTimeStep: record.lastTotpStep }),
        epoch: Math.floor(timestamp / 1000)
      });
      if (!result.valid) return false;
      return store.consumeTotpStep({
        principalId: principal,
        factorId: factor,
        timeStep: result.timeStep
      });
    },

    async generateRecoveryCodes({ principalId, factorId, count = 10, authContext } = {}) {
      const principal = textId(principalId, "principalId");
      if (!Number.isInteger(count) || count < 8 || count > 20) {
        throw new RangeError("recovery code count must be between 8 and 20");
      }
      const factor = textId(factorId, "factorId");
      if (!await authorized(principal, "mfa:recovery:issue", authContext, true)) return null;
      if (!await allowed("recovery-issue", principal, factor, 3, 60 * 60 * 1000)) return null;
      const records = await store.findTotpFactor({ principalId: principal, factorId: factor });
      if (!records || !records.verifiedAt) return null;
      const issued = await Promise.all(Array.from({ length: count }, () =>
        createOpaqueToken({
          keyId: recoveryVersion,
          keyring: recoveryKeyring,
          ...(randomBytesImpl ? { randomBytesImpl } : {})
        })
      ));
      const saved = await store.replaceRecoveryCodes({
        principalId: principal,
        codes: issued.map(item => ({ codeHash: item.digest, keyId: item.keyId }))
      });
      if (!saved) return null;
      return Object.freeze(issued.map(item => item.token));
    },

    async consumeRecoveryCode({ principalId, code, authContext } = {}) {
      const principal = textId(principalId, "principalId");
      if (!await authorized(principal, "mfa:recovery:use", authContext)) return false;
      if (!await allowed("recovery-use", principal, null, 5, 5 * 60 * 1000)) return false;
      const derived = await deriveOpaqueTokenDigest({ token: code, keyring: recoveryKeyring }).catch(() => null);
      if (!derived) return false;
      return store.consumeRecoveryCode({
        principalId: principal,
        codeHash: derived.digest,
        keyId: derived.keyId,
        consumedAt: new Date(now())
      });
    },

    async disableTotpFactor({ principalId, factorId, authContext } = {}) {
      const principal = textId(principalId, "principalId");
      const factor = textId(factorId, "factorId");
      if (!await authorized(principal, "mfa:disable", authContext, true)) return false;
      if (!await allowed("disable", principal, factor, 3, 60 * 60 * 1000)) return false;
      return store.disableTotpFactor({
        principalId: principal,
        factorId: factor,
        disabledAt: new Date(now())
      });
    }
  });
}
