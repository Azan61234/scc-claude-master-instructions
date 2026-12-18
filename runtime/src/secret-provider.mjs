const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,79}$/;

/**
 * Thin secret-manager boundary. The application injects a provider backed by
 * its deployment platform (for example a cloud secret manager or vault).
 * This module never reads .env files, logs values, or silently falls back.
 */
export function createSecretProvider({ provider, allowedNames = [] } = {}) {
  if (!provider || typeof provider.get !== "function") throw new TypeError("A secret provider with get(name) is required");
  if (!Array.isArray(allowedNames) || allowedNames.length === 0 ||
      allowedNames.some(name => typeof name !== "string" || !SECRET_NAME.test(name))) {
    throw new TypeError("allowedNames must contain valid secret identifiers");
  }
  const allowed = new Set(allowedNames);
  return Object.freeze({
    async getRequired(name) {
      if (!allowed.has(name)) throw new Error("Secret is not allowlisted");
      const value = await provider.get(name);
      if (typeof value !== "string" || value.length === 0) throw new Error("Required secret is unavailable");
      return value;
    }
  });
}
