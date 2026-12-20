import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const TOKEN_PREFIX = "scc1";
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function keyBytes(value) {
  const key = Buffer.isBuffer(value) ? value :
    (value instanceof Uint8Array ? Buffer.from(value) : null);
  if (!key || key.length < 32) throw new TypeError("keyring key must contain at least 32 bytes");
  return key;
}

async function loadKey(keyring, keyId) {
  if (!keyring || typeof keyring.getKey !== "function") {
    throw new TypeError("keyring.getKey(keyId) is required");
  }
  return keyBytes(await keyring.getKey(keyId));
}

function parseToken(token) {
  if (typeof token !== "string" || token.length > 256) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX ||
      !KEY_ID_PATTERN.test(parts[1]) || !SECRET_PATTERN.test(parts[2])) return null;
  return { keyId: parts[1] };
}

function digestToken(token, key) {
  return createHmac("sha256", key).update(token, "utf8").digest("hex");
}

/**
 * Issue a random, versioned opaque credential. The key identifier is public
 * metadata; the random secret is returned once and must never be persisted.
 * The caller stores only digest + keyId in PostgreSQL.
 */
export async function createOpaqueToken({
  keyId, keyring, randomBytesImpl = randomBytes
} = {}) {
  if (typeof keyId !== "string" || !KEY_ID_PATTERN.test(keyId)) {
    throw new TypeError("keyId must contain 1-64 URL-safe characters");
  }
  if (typeof randomBytesImpl !== "function") throw new TypeError("randomBytesImpl must be a function");
  const key = await loadKey(keyring, keyId);
  const secret = randomBytesImpl(32);
  if (!Buffer.isBuffer(secret) || secret.length !== 32) {
    throw new TypeError("randomBytesImpl must return exactly 32 bytes");
  }
  const token = TOKEN_PREFIX + "." + keyId + "." + secret.toString("base64url");
  return Object.freeze({ token, keyId, digest: digestToken(token, key) });
}

/** Re-derive a stored verifier using the key version embedded in the token. */
export async function deriveOpaqueTokenDigest({ token, keyring } = {}) {
  const parsed = parseToken(token);
  if (!parsed) return null;
  const key = await loadKey(keyring, parsed.keyId);
  return Object.freeze({
    keyId: parsed.keyId,
    digest: digestToken(token, key)
  });
}

/** Compare fixed-length SHA-256 digests without data-dependent string comparison. */
export function equalTokenDigests(left, right) {
  if (typeof left !== "string" || typeof right !== "string" ||
      !/^[a-f0-9]{64}$/.test(left) || !/^[a-f0-9]{64}$/.test(right)) return false;
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

/**
 * Build a host-only session cookie. __Host- cookies require Secure, Path=/
 * and no Domain attribute. HTTPS is mandatory; clear it on logout with max-age=0.
 */
export function buildSessionCookie(token, { maxAgeSeconds = 60 * 60 * 8, clear = false } = {}) {
  if (!clear && (typeof token !== "string" || !parseToken(token))) {
    throw new TypeError("token is not a valid SCC opaque token");
  }
  if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 0 || maxAgeSeconds > 31_536_000) {
    throw new RangeError("maxAgeSeconds must be between 0 and one year");
  }
  const age = clear ? 0 : maxAgeSeconds;
  const value = clear ? "" : token;
  return "__Host-scc_session=" + value +
    "; Path=/; Max-Age=" + age + "; HttpOnly; Secure; SameSite=Lax";
}
