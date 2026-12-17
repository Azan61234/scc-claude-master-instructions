const RELEASE_IF_OWNER = `
  if redis.call("GET", KEYS[1]) == ARGV[1] then
    return redis.call("DEL", KEYS[1])
  end
  return 0
`;

const RENEW_IF_OWNER = `
  if redis.call("GET", KEYS[1]) == ARGV[1] then
    return redis.call("PEXPIRE", KEYS[1], ARGV[2])
  end
  return 0
`;

/**
 * Redis lease adapter. The supplied client must support set(key, value, {NX:true, PX:ms})
 * and eval(script, {keys, arguments}). A lease is advisory coordination, not a
 * substitute for database uniqueness, idempotency or authorization.
 */
export function createRedisLeaseCoordinator({ client, prefix = "scc:lease:", leaseMs = 30_000 } = {}) {
  if (!client || typeof client.set !== "function" || typeof client.eval !== "function") {
    throw new TypeError("Redis client with set and eval is required");
  }
  if (typeof prefix !== "string" || !prefix.trim()) throw new TypeError("prefix is required");
  if (!Number.isInteger(leaseMs) || leaseMs < 1000 || leaseMs > 300_000) {
    throw new RangeError("leaseMs must be between 1000 and 300000");
  }

  function key(resource) {
    if (typeof resource !== "string" || !/^[a-zA-Z0-9:_-]{1,180}$/.test(resource)) {
      throw new TypeError("resource must be a safe identifier");
    }
    return prefix + resource;
  }

  return Object.freeze({
    async acquire(resource, ownerToken, ttlMs = leaseMs) {
      if (typeof ownerToken !== "string" || ownerToken.length < 16 || ownerToken.length > 256) {
        throw new TypeError("ownerToken must be 16-256 characters");
      }
      if (!Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > 300_000) {
        throw new RangeError("ttlMs must be between 1000 and 300000");
      }
      const result = await client.set(key(resource), ownerToken, { NX: true, PX: ttlMs });
      return result === "OK";
    },
    async renew(resource, ownerToken, ttlMs = leaseMs) {
      if (!Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > 300_000) throw new RangeError("Invalid ttlMs");
      return Number(await client.eval(RENEW_IF_OWNER, {
        keys: [key(resource)], arguments: [ownerToken, String(ttlMs)]
      })) === 1;
    },
    async release(resource, ownerToken) {
      return Number(await client.eval(RELEASE_IF_OWNER, {
        keys: [key(resource)], arguments: [ownerToken]
      })) === 1;
    }
  });
}
