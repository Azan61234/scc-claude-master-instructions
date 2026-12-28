/**
 * Evaluate a PostgreSQL inspectKeyUsage result before an operator retires keys.
 * This module is deliberately pure: it never mutates keyrings or secrets.
 */
export function evaluateKeyRetirement({ keyIds, usage } = {}) {
  if (!Array.isArray(keyIds) || keyIds.length < 1 || keyIds.length > 32) {
    throw new RangeError("keyIds must contain between 1 and 32 versions");
  }
  const keys = keyIds.map((keyId, index) => {
    if (typeof keyId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(keyId)) {
      throw new TypeError("keyIds[" + index + "] is invalid");
    }
    return keyId;
  });
  if (new Set(keys).size !== keys.length) throw new TypeError("keyIds must be unique");
  if (!Array.isArray(usage)) throw new TypeError("usage must be an array");

  const allowed = new Set(keys);
  const seen = new Set();
  const totals = new Map(keys.map(keyId => [keyId, 0]));
  for (const row of usage) {
    if (!row || typeof row !== "object" ||
        typeof row.keyId !== "string" || !allowed.has(row.keyId) ||
        typeof row.purpose !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(row.purpose) ||
        !Number.isSafeInteger(row.activeCount) || row.activeCount < 0) {
      throw new TypeError("usage contains an invalid or out-of-scope reference count");
    }
    const identity = row.keyId + "\u0000" + row.purpose;
    if (seen.has(identity)) throw new TypeError("usage contains duplicate key/purpose rows");
    seen.add(identity);
    const total = totals.get(row.keyId) + row.activeCount;
    if (!Number.isSafeInteger(total)) throw new RangeError("aggregated reference count exceeds the safe integer range");
    totals.set(row.keyId, total);
  }

  return Object.freeze(keys.map(keyId => Object.freeze({
    keyId,
    activeReferences: totals.get(keyId),
    retirable: totals.get(keyId) === 0
  })));
}

export function assertKeysRetirable(input) {
  const decisions = evaluateKeyRetirement(input);
  const blocked = decisions.filter(item => !item.retirable);
  if (blocked.length) {
    const summary = blocked.map(item => item.keyId + ":" + item.activeReferences).join(", ");
    throw new Error("Key retirement blocked by live identity references (" + summary + ")");
  }
  return decisions;
}
