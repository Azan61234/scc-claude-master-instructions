import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function requiredId(value, name) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new TypeError(name + " must contain 1-128 URL-safe characters");
  }
  return value;
}

function totpSecret(value) {
  if (typeof value !== "string" || value.length < 16 || value.length > 128 ||
      !/^[A-Z2-7]+=*$/i.test(value)) {
    throw new TypeError("TOTP secret must be a 16-128 character base32 value");
  }
  return value.toUpperCase().replace(/=+$/, "");
}

async function encryptionKey(keyring, keyId) {
  if (!keyring || typeof keyring.getKey !== "function") {
    throw new TypeError("keyring.getKey(keyId) is required");
  }
  const value = await keyring.getKey(keyId);
  const key = Buffer.isBuffer(value) ? value :
    (value instanceof Uint8Array ? Buffer.from(value) : null);
  if (!key || key.length !== 32) throw new TypeError("AES-256-GCM key must be exactly 32 bytes");
  return key;
}

/**
 * Authenticated encryption for TOTP seeds using Node's AES-256-GCM primitive.
 * Associated data binds ciphertext to both principalId and factorId so copied
 * database rows cannot be decrypted under another account/factor context.
 */
export function createTotpSecretCipher({ keyring, activeKeyId, randomBytesImpl = randomBytes } = {}) {
  const keyId = requiredId(activeKeyId, "activeKeyId");
  if (typeof randomBytesImpl !== "function") throw new TypeError("randomBytesImpl must be a function");

  return Object.freeze({
    async encrypt({ principalId, factorId, secret } = {}) {
      const principal = requiredId(principalId, "principalId");
      const factor = requiredId(factorId, "factorId");
      const normalized = totpSecret(secret);
      const key = await encryptionKey(keyring, keyId);
      const iv = randomBytesImpl(12);
      if (!Buffer.isBuffer(iv) || iv.length !== 12) throw new TypeError("randomBytesImpl must return 12 bytes");
      const aad = Buffer.from("scc-totp:v1:" + principal + ":" + factor, "utf8");
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(aad);
      const encrypted = Buffer.concat([cipher.update(normalized, "utf8"), cipher.final()]);
      const ciphertext = Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
      return Object.freeze({ keyId, ciphertext });
    },

    async decrypt({ principalId, factorId, keyId: storedKeyId, ciphertext } = {}) {
      const principal = requiredId(principalId, "principalId");
      const factor = requiredId(factorId, "factorId");
      const version = requiredId(storedKeyId, "keyId");
      if (!(Buffer.isBuffer(ciphertext) || ciphertext instanceof Uint8Array)) {
        throw new TypeError("ciphertext must be a byte buffer");
      }
      const bytes = Buffer.from(ciphertext);
      if (bytes.length < 29 || bytes.length > 256) throw new TypeError("ciphertext has an invalid length");
      const key = await encryptionKey(keyring, version);
      const iv = bytes.subarray(0, 12);
      const tag = bytes.subarray(12, 28);
      const encrypted = bytes.subarray(28);
      const aad = Buffer.from("scc-totp:v1:" + principal + ":" + factor, "utf8");
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(tag);
        const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
        return totpSecret(plain);
      } catch {
        throw new Error("TOTP secret authentication failed");
      }
    }
  });
}
