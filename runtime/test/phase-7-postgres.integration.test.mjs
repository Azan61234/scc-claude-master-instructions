import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createPostgresSideEffectStore } from "../src/postgres-side-effect-store.mjs";
import { getIntegrationTestConfig } from "./integration-test-config.mjs";

const integrationConfig = getIntegrationTestConfig();
test("PostgreSQL side-effect ledger enforces tenant RLS, active fencing and idempotency", {
  skip: !integrationConfig && "Local unit-test run: set SCC_PG_ADMIN_URL and SCC_PG_APP_URL to opt into disposable integration tests"
}, async () => {
  const { Pool } = await import("pg");
  const admin = new Pool({ connectionString: integrationConfig.pgAdminUrl });
  const app = new Pool({ connectionString: integrationConfig.pgAppUrl });
  try {
    const database = await admin.query("SELECT current_database() AS name");
    assert.equal(database.rows[0].name, "scc_test", "integration tests require the disposable scc_test database");

    // This test must be independently runnable: the side-effect store depends
    // on the task-run schema and fencing columns introduced by migrations 003-006.
    const here = dirname(fileURLToPath(import.meta.url));
    const migrationDir = resolve(here, "../migrations");
    for (const name of [
      "003_task_runs.sql",
      "004_task_outbox.sql",
      "005_worker_fencing.sql",
      "006_durable_retries.sql",
      "007_side_effect_idempotency.sql"
    ]) {
      await admin.query(await readFile(resolve(migrationDir, name), "utf8"));
    }

    await admin.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scc_runtime_test') THEN
        CREATE ROLE scc_runtime_test LOGIN PASSWORD 'scc_runtime_test' NOSUPERUSER NOBYPASSRLS;
      END IF;
    END $$`);
    await admin.query("ALTER ROLE scc_runtime_test PASSWORD 'scc_runtime_test' NOSUPERUSER NOBYPASSRLS");
    await admin.query("GRANT USAGE ON SCHEMA public TO scc_runtime_test");
    await admin.query("GRANT SELECT ON scc_task_runs TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_side_effect_operations TO scc_runtime_test");

    const role = await app.query("SELECT current_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user");
    assert.equal(role.rows[0]?.current_user, "scc_runtime_test");
    assert.equal(role.rows[0]?.rolsuper, false);
    assert.equal(role.rows[0]?.rolbypassrls, false);

    const tenantId = "tenant-" + randomUUID();
    const projectId = "project-" + randomUUID();
    const planId = "plan-" + randomUUID();
    const taskId = "task-" + randomUUID();
    const workerId = "worker-" + randomUUID();
    const idempotencyKey = "effect-" + randomUUID();
    const fence = "1";
    await admin.query(
      `INSERT INTO scc_task_runs
        (tenant_id, project_id, plan_id, task_id, specialist_id, status, attempt,
         worker_lease_owner, worker_lease_until, fencing_token)
       VALUES ($1, $2, $3, $4, 'test_specialist', 'running', 1, $5, NOW() + INTERVAL '2 minutes', $6)`,
      [tenantId, projectId, planId, taskId, workerId, fence]
    );

    const store = createPostgresSideEffectStore({ pool: app });
    const base = {
      tenantId, projectId, planId, taskId, workerId,
      toolName: "publish_invoice", idempotencyKey,
      requestHash: "a".repeat(64), fencingToken: fence
    };
    assert.equal((await store.begin(base)).status, "acquired");
    assert.equal((await store.begin(base)).status, "in_progress_or_unknown");
    assert.equal((await store.begin({ ...base, requestHash: "b".repeat(64) })).status, "key_conflict");

    assert.equal(await store.complete({
      ...base, resultReference: "remote:ref-1"
    }), true);
    assert.equal((await store.begin(base)).status, "replayed");

    const otherScope = await store.begin({
      ...base,
      tenantId: "other-" + randomUUID(),
      projectId: "other-project",
      planId: "other-plan",
      taskId: "other-task",
      workerId: "other-worker-" + randomUUID(),
      idempotencyKey: "other-" + randomUUID(),
      requestHash: "c".repeat(64)
    });
    assert.equal(otherScope.status, "stale_fence", "another tenant cannot borrow the first tenant's task lease");
  } finally {
    await app.end();
    await admin.end();
  }
});
