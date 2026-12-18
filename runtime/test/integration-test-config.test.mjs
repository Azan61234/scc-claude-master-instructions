import test from "node:test";
import assert from "node:assert/strict";
import { getIntegrationTestConfig } from "./integration-test-config.mjs";

const base = {
  SCC_PG_ADMIN_URL: "postgres://postgres:secret@localhost:5432/scc_test",
  SCC_PG_APP_URL: "postgres://scc_runtime_test:secret@localhost:5432/scc_test",
  SCC_REDIS_URL: "redis://localhost:6379"
};

test("integration config is optional only when no service variables are supplied locally", () => {
  assert.equal(getIntegrationTestConfig({ env: {} }), null);
});

test("required CI integration services fail closed when missing", () => {
  assert.throws(
    () => getIntegrationTestConfig({ env: { SCC_REQUIRE_INTEGRATION_TESTS: "1" }, requireRedis: true }),
    /missing: SCC_PG_ADMIN_URL, SCC_PG_APP_URL, SCC_REDIS_URL/
  );
});

test("partial integration configuration fails instead of silently skipping", () => {
  assert.throws(
    () => getIntegrationTestConfig({ env: { SCC_PG_ADMIN_URL: base.SCC_PG_ADMIN_URL } }),
    /configuration is incomplete/
  );
});

test("integration config accepts only the disposable database and distinct local roles", () => {
  const config = getIntegrationTestConfig({ env: base, requireRedis: true });
  assert.match(config.pgAdminUrl, /scc_test/);
  assert.match(config.pgAppUrl, /scc_test/);
  assert.equal(config.redisUrl, base.SCC_REDIS_URL);
});

test("integration config rejects a non-test PostgreSQL database", () => {
  assert.throws(
    () => getIntegrationTestConfig({
      env: { ...base, SCC_PG_APP_URL: "postgres://scc_runtime_test:secret@localhost:5432/production" }
    }),
    /only target the scc_test database/
  );
});

test("integration config rejects remote PostgreSQL and Redis endpoints", () => {
  assert.throws(
    () => getIntegrationTestConfig({
      env: { ...base, SCC_PG_ADMIN_URL: "postgres://postgres:secret@db.example.com:5432/scc_test" }
    }),
    /must target a loopback host/
  );
  assert.throws(
    () => getIntegrationTestConfig({
      env: { ...base, SCC_REDIS_URL: "redis://cache.example.com:6379" },
      requireRedis: true
    }),
    /must target a loopback host/
  );
});

test("integration config requires a distinct app role", () => {
  assert.throws(
    () => getIntegrationTestConfig({
      env: { ...base, SCC_PG_APP_URL: base.SCC_PG_ADMIN_URL }
    }),
    /distinct least-privilege roles/
  );
});
