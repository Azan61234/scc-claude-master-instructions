import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createPostgresSideEffectStore } from "../src/postgres-side-effect-store.mjs";

const enabled = Boolean(process.env.SCC_PG_ADMIN_URL && process.env.SCC_PG_APP_URL);
test("PostgreSQL side-effect ledger enforces tenant RLS, active fencing and idempotency", { skip: !enabled }, async () => {
  const { Pool } = await import("pg");
  const admin = new Pool({ connectionString: process.env.SCC_PG_ADMIN_URL });
  const app = new Pool({ connectionString: process.env.SCC_PG_APP_URL });
  try {
    const database = await admin.query("SELECT current_database() AS name");
    assert.equal(database.rows[0].name, "scc_test", "integration tests require the disposable scc_test database");
    await admin.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scc_runtime_test') THEN
        CREATE ROLE scc_runtime_test LOGIN PASSWORD 'scc_runtime_test' NOSUPERUSER NOBYPASSRLS;
      END IF;
    END $$`);
    const here = dirname(fileURLToPath(import.meta.url));
    const migration = await readFile(resolve(here, "../migrations/007_side_effect_idempotency.sql"), "utf8");
    await admin.query(migration);
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_side_effect_operations TO scc_runtime_test");
    const role = await app.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user");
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
