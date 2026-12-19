import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const TOKEN_PREFIX = "scc-csrf-v1";
const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;
const DIGEST = /^[a-f0-9]{64}$/;

function keyBuffer(value) {
  const key = Buffer.isBuffer(value) ? value :
    (value instanceof Uint8Array ? Buffer.from(value) : null);
  if (!key || key.length < 32) throw new TypeError("CSRF key must contain at least 32 bytes");
  return key;
}

function sessionDigest(value) {
  if (typeof value !== "string" || !DIGEST.test(value)) {
    throw new TypeError("sessionDigest must be a 64-character lowercase hex verifier");
  }
  return value;
}

/**
 * Framework-neutral browser CSRF/origin guard. It issues a session-bound
 * synchronizer token; callers expose it to same-origin application code and
 * require it in a custom header for every unsafe browser request.
 */
export function createBrowserRequestGuard({
  allowedOrigins,
  keyring,
  activeKeyId,
  randomBytesImpl = randomBytes
} = {}) {
  if (!Array.isArray(allowedOrigins) || allowedOrigins.length === 0 || allowedOrigins.length > 32) {
    throw new TypeError("allowedOrigins must contain 1-32 exact origins");
  }
  const origins = new Set();
  for (const value of allowedOrigins) {
    if (typeof value !== "string") throw new TypeError("each allowed origin must be a string");
    let parsed;
    try { parsed = new URL(value); } catch { throw new TypeError("allowed origin is invalid"); }
    if (parsed.origin !== value || !["https:", "http:"].includes(parsed.protocol) ||
        (parsed.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname))) {
      throw new TypeError("allowed origins must be exact HTTPS origins (loopback HTTP is development-only)");
    }
    origins.add(value);
  }
  if (!KEY_ID.test(activeKeyId ?? "")) throw new TypeError("activeKeyId is required");
  if (!keyring || typeof keyring.getKey !== "function") throw new TypeError("keyring.getKey is required");
  if (typeof randomBytesImpl !== "function") throw new TypeError("randomBytesImpl must be a function");

  async function signature(keyId, digest, nonce) {
    const key = keyBuffer(await keyring.getKey(keyId));
    return createHmac("sha256", key)
      .update(TOKEN_PREFIX + "." + keyId + "." + digest + "." + nonce, "utf8")
      .digest("hex");
  }

  return Object.freeze({
    isAllowedOrigin(origin) {
      return origins.has(origin);
    },

    async issueCsrfToken({ sessionDigest: rawDigest } = {}) {
      const digest = sessionDigest(rawDigest);
      const random = randomBytesImpl(32);
      if (!Buffer.isBuffer(random) || random.length !== 32) {
        throw new TypeError("randomBytesImpl must return exactly 32 bytes");
      }
      const nonce = random.toString("base64url");
      const mac = await signature(activeKeyId, digest, nonce);
      return TOKEN_PREFIX + "." + activeKeyId + "." + nonce + "." + mac;
    },

    async verifyRequest({ method, origin, csrfToken, sessionDigest: rawDigest } = {}) {
      if (typeof method !== "string") return false;
      const verb = method.toUpperCase();
      if (SAFE_METHODS.has(verb)) return true;
      if (!origins.has(origin)) return false;
      let digest;
      try { digest = sessionDigest(rawDigest); } catch { return false; }
      if (typeof csrfToken !== "string" || csrfToken.length > 256) return false;
      const parts = csrfToken.split(".");
      if (parts.length !== 4 || parts[0] !== TOKEN_PREFIX ||
          !KEY_ID.test(parts[1]) || !NONCE.test(parts[2]) || !DIGEST.test(parts[3])) return false;
      try {
        const expected = await signature(parts[1], digest, parts[2]);
        return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(parts[3], "hex"));
      } catch {
        return false;
      }
    }
  });
}
