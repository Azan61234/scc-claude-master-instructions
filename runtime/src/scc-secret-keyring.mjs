const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,79}$/;

/**
 * Adapt SCC's existing allowlisted secret-provider boundary to the keyring
 * contract used by opaque sessions and authenticated encryption.
 *
 * Secret values must be canonical base64url encodings of at least 32 random
 * bytes. Values are cached in-process; rotate by adding a new key ID/name,
 * deploying it, switching the active issuance key, and retaining old mappings
 * until all credentials under the previous key have expired or been revoked.
 */
export function createSccSecretKeyring({ secretProvider, keyMap } = {}) {
  if (!secretProvider || typeof secretProvider.getRequired !== "function") {
    throw new TypeError("secretProvider.getRequired(name) is required");
  }
  if (!keyMap || typeof keyMap !== "object" || Array.isArray(keyMap)) {
    throw new TypeError("keyMap must map key IDs to allowlisted secret names");
  }
  const entries = Object.entries(keyMap);
  if (entries.length === 0 || entries.length > 32) {
    throw new RangeError("keyMap must contain between 1 and 32 key versions");
  }
  for (const [keyId, secretName] of entries) {
    if (!KEY_ID.test(keyId)) throw new TypeError("invalid key ID: " + keyId);
    if (typeof secretName !== "string" || !SECRET_NAME.test(secretName)) {
      throw new TypeError("invalid secret name for key ID: " + keyId);
    }
  }
  const names = new Set(entries.map(([, name]) => name));
  if (names.size !== entries.length) throw new TypeError("each key ID must map to a distinct secret name");

  const mapping = new Map(entries);
  const cache = new Map();

  return Object.freeze({
    async getKey(keyId) {
      if (!mapping.has(keyId)) throw new Error("Unknown SCC key version");
      if (!cache.has(keyId)) {
        const encoded = await secretProvider.getRequired(mapping.get(keyId));
        if (typeof encoded !== "string" || encoded.length > 128 ||
            !/^[A-Za-z0-9_-]+$/.test(encoded)) {
          throw new Error("SCC key secret must be canonical base64url");
        }
        const key = Buffer.from(encoded, "base64url");
        if (key.length < 32 || key.length > 64 || key.toString("base64url") !== encoded) {
          throw new Error("SCC key secret must decode to 32-64 canonical bytes");
        }
        cache.set(keyId, key);
      }
      return Buffer.from(cache.get(keyId));
    }
  });
}
