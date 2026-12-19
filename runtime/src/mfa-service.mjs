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
 * The caller must perform authorization and recent-password reauthentication
 * before beginning enrollment, replacing recovery codes or disabling a factor.
 */
export function createMfaService({
  store,
  totp,
  secretCipher,
  recoveryKeyring,
  recoveryKeyId,
  issuer = "Sapphire Consulting Corporation",
  now = Date.now,
  randomBytesImpl
} = {}) {
  const required = [
    "createTotpFactor", "findTotpFactor", "activateTotpFactor",
    "consumeTotpStep", "disableTotpFactor", "replaceRecoveryCodes",
    "consumeRecoveryCode", "revokeRecoveryCodes", "revokeAllSessions"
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
  const recoveryVersion = textId(recoveryKeyId, "recoveryKeyId", 64);
  const serviceIssuer = textId(issuer, "issuer", 128);
  if (typeof now !== "function") throw new TypeError("now must be a function");

  return Object.freeze({
    async beginTotpEnrollment({ principalId, email } = {}) {
      const principal = textId(principalId, "principalId");
      const label = textId(email, "email", 320);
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

    async confirmTotpEnrollment({ principalId, factorId, token } = {}) {
      const principal = textId(principalId, "principalId");
      const factor = textId(factorId, "factorId");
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

    async verifyTotp({ principalId, factorId, token } = {}) {
      const principal = textId(principalId, "principalId");
      const factor = textId(factorId, "factorId");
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

    async generateRecoveryCodes({ principalId, factorId, count = 10 } = {}) {
      const principal = textId(principalId, "principalId");
      if (!Number.isInteger(count) || count < 8 || count > 20) {
        throw new RangeError("recovery code count must be between 8 and 20");
      }
      const factor = textId(factorId, "factorId");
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

    async consumeRecoveryCode({ principalId, code } = {}) {
      const principal = textId(principalId, "principalId");
      const derived = await deriveOpaqueTokenDigest({ token: code, keyring: recoveryKeyring }).catch(() => null);
      if (!derived) return false;
      return store.consumeRecoveryCode({
        principalId: principal,
        codeHash: derived.digest,
        keyId: derived.keyId,
        consumedAt: new Date(now())
      });
    },

    async disableTotpFactor({ principalId, factorId } = {}) {
      const principal = textId(principalId, "principalId");
      const factor = textId(factorId, "factorId");
      const disabled = await store.disableTotpFactor({
        principalId: principal,
        factorId: factor,
        disabledAt: new Date(now())
      });
      if (!disabled) return false;
      await store.revokeRecoveryCodes({ principalId: principal, revokedAt: new Date(now()) });
      await store.revokeAllSessions({ principalId: principal, revokedAt: new Date(now()) });
      return true;
    }
  });
}
