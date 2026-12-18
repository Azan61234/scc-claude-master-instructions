import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createAuthenticatedMemoryService } from "../src/authenticated-memory-service.mjs";
import { createIdentityAuthorizationService } from "../src/identity-authorization.mjs";
import { createPostgresMemoryStore } from "../src/postgres-memory-store.mjs";
import { getIntegrationTestConfig } from "./integration-test-config.mjs";

const integrationConfig = getIntegrationTestConfig();

test("PostgreSQL memory enforces RLS through live authenticated tenant/project scope", {
  skip: !integrationConfig && "Local unit-test run: set SCC_PG_ADMIN_URL and SCC_PG_APP_URL to opt into disposable integration tests"
}, async () => {
  const { Pool } = await import("pg");
  const admin = new Pool({ connectionString: integrationConfig.pgAdminUrl });
  const app = new Pool({ connectionString: integrationConfig.pgAppUrl });
  const tenantA = "tenant-" + randomUUID();
  const projectA = "project-" + randomUUID();
  const tenantB = "tenant-" + randomUUID();
  const projectB = "project-" + randomUUID();
  const tokenA = "memory-token-a";
  const tokenB = "memory-token-b";
  const sessions = new Map([
    [tokenA, { subject: "memory-user-a", sessionId: "session-a", expiresAt: Date.now() + 5 * 60_000 }],
    [tokenB, { subject: "memory-user-b", sessionId: "session-b", expiresAt: Date.now() + 5 * 60_000 }]
  ]);
  const memberships = new Map([
    ["memory-user-a", { tenantId: tenantA, projectId: projectA, active: true, permissions: ["memory:read", "memory:write"] }],
    ["memory-user-b", { tenantId: tenantB, projectId: projectB, active: true, permissions: ["memory:read", "memory:write"] }]
  ]);

  try {
    const database = await admin.query("SELECT current_database() AS name");
    assert.equal(database.rows[0].name, "scc_test", "memory integration tests require disposable scc_test");
    const here = dirname(fileURLToPath(import.meta.url));
    const migrationDir = resolve(here, "../migrations");
    for (const name of ["001_project_memory.sql", "002_project_memory_rls.sql"]) {
      await admin.query(await readFile(resolve(migrationDir, name), "utf8"));
    }
    await admin.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scc_runtime_test') THEN
        CREATE ROLE scc_runtime_test LOGIN PASSWORD 'scc_runtime_test' NOSUPERUSER NOBYPASSRLS;
      END IF;
    END $$`);
    await admin.query("ALTER ROLE scc_runtime_test PASSWORD 'scc_runtime_test' NOSUPERUSER NOBYPASSRLS");
    await admin.query("GRANT USAGE ON SCHEMA public TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_project_memory TO scc_runtime_test");

    const role = await app.query(`SELECT current_user, r.rolsuper, r.rolbypassrls
      FROM pg_roles r WHERE r.rolname = current_user`);
    assert.equal(role.rows[0].current_user, "scc_runtime_test");
    assert.equal(role.rows[0].rolsuper, false);
    assert.equal(role.rows[0].rolbypassrls, false);

    const identityService = createIdentityAuthorizationService({
      verifyCredential: async ({ credential }) => sessions.get(credential) ?? null,
      resolveMembership: async ({ subject, tenantId, projectId }) => {
        const membership = memberships.get(subject);
        return membership?.tenantId === tenantId && membership?.projectId === projectId
          ? membership
          : null;
      }
    });
    const identityA = await identityService.authenticate({ credential: tokenA });
    const identityB = await identityService.authenticate({ credential: tokenB });
    const store = createPostgresMemoryStore({ pool: app });
    const serviceA = createAuthenticatedMemoryService({
      store, identityService,
      getAuthenticatedContext: async () => ({ identity: identityA, tenantId: tenantA, projectId: projectA })
    });
    const serviceB = createAuthenticatedMemoryService({
      store, identityService,
      getAuthenticatedContext: async () => ({ identity: identityB, tenantId: tenantB, projectId: projectB })
    });

    const saved = await serviceA.remember({
      tenantId: tenantB, projectId: projectB,
      key: "project.summary", value: "Tenant A private summary",
      classification: "project",
      source: { type: "decision", ref: "decision:" + randomUUID() }
    });
    assert.equal(saved.tenantId, tenantA, "caller-supplied tenant must be overwritten by authenticated context");
    assert.equal(saved.projectId, projectA, "caller-supplied project must be overwritten by authenticated context");

    const rowsA = await serviceA.retrieve({ tenantId: tenantB, projectId: projectB });
    assert.equal(rowsA.length, 1);
    assert.equal(rowsA[0].value, "Tenant A private summary");
    assert.equal(rowsA[0].tenantId, tenantA);
    assert.deepEqual(await serviceB.retrieve(), [], "another tenant/project must not see this memory");

    memberships.set("memory-user-a", {
      tenantId: tenantA, projectId: projectA, active: true, permissions: ["memory:write"]
    });
    await assert.rejects(() => serviceA.retrieve(), error => error.code === "FORBIDDEN");
    sessions.delete(tokenA);
    await assert.rejects(() => serviceA.remember({
      key: "revoked.write", value: "must not persist",
      source: { type: "decision", ref: "decision:revoked" }
    }), error => error.code === "FORBIDDEN");
    assert.deepEqual(await serviceB.retrieve(), []);
  } finally {
    await admin.query("DELETE FROM scc_project_memory WHERE tenant_id = ANY($1::text[])", [[tenantA, tenantB]]).catch(() => {});
    await app.end();
    await admin.end();
  }
});
