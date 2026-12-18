const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function parseLocalTestUrl(raw, name, protocols) {
  let url;
  try { url = new URL(raw); } catch { throw new Error(name + " must be a valid URL"); }
  if (!protocols.includes(url.protocol)) throw new Error(name + " uses an unsupported protocol");
  if (!LOOPBACK_HOSTS.has(url.hostname)) throw new Error(name + " must target a loopback host");
  return url;
}

/**
 * Fail-closed configuration for disposable integration services.
 * Local unit-test runs may omit all integration URLs; CI opts in explicitly
 * with SCC_REQUIRE_INTEGRATION_TESTS=1 and must then provide every service.
 */
export function getIntegrationTestConfig({ env = process.env, requireRedis = false } = {}) {
  const names = ["SCC_PG_ADMIN_URL", "SCC_PG_APP_URL", ...(requireRedis ? ["SCC_REDIS_URL"] : [])];
  const present = names.filter(name => typeof env[name] === "string" && env[name].trim());
  const missing = names.filter(name => !present.includes(name));
  const required = env.SCC_REQUIRE_INTEGRATION_TESTS === "1";

  if (missing.length) {
    if (required || present.length) {
      throw new Error("Integration test configuration is incomplete; missing: " + missing.join(", "));
    }
    return null;
  }

  const admin = parseLocalTestUrl(env.SCC_PG_ADMIN_URL, "SCC_PG_ADMIN_URL", ["postgres:", "postgresql:"]);
  const app = parseLocalTestUrl(env.SCC_PG_APP_URL, "SCC_PG_APP_URL", ["postgres:", "postgresql:"]);
  if (admin.pathname !== "/scc_test" || app.pathname !== "/scc_test") {
    throw new Error("PostgreSQL integration tests may only target the scc_test database");
  }
  if (admin.hostname !== app.hostname || admin.port !== app.port) {
    throw new Error("PostgreSQL admin and app URLs must target the same local test service");
  }
  if (admin.username === app.username) {
    throw new Error("PostgreSQL admin and app URLs must use distinct least-privilege roles");
  }

  let redisUrl = null;
  if (requireRedis) {
    const redis = parseLocalTestUrl(env.SCC_REDIS_URL, "SCC_REDIS_URL", ["redis:", "rediss:"]);
    redisUrl = redis.toString();
  }

  return Object.freeze({
    pgAdminUrl: admin.toString(),
    pgAppUrl: app.toString(),
    redisUrl
  });
}
