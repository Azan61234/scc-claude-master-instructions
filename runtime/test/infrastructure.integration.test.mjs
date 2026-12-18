import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createPostgresOutboxStore } from "../src/postgres-outbox-store.mjs";
import { createPostgresTaskStore } from "../src/postgres-task-store.mjs";
import { createRedisStreamQueue } from "../src/redis-stream-queue.mjs";
import { createOutboxRelay } from "../src/outbox-relay.mjs";
import { getIntegrationTestConfig } from "./integration-test-config.mjs";

const integrationConfig = getIntegrationTestConfig({ requireRedis: true });

test("PostgreSQL RLS + Redis Streams recover a publish-before-mark crash without duplicate task execution", {
  skip: !integrationConfig && "Local unit-test run: configure disposable PostgreSQL and Redis services to opt into infrastructure integration tests"
}, async () => {
  for (const name of ["SCC_PG_ADMIN_URL", "SCC_PG_APP_URL"]) {
    assert.equal(new URL(process.env[name]).pathname, "/scc_test", `${name} must target the disposable scc_test database`);
  }
  const { Pool } = await import("pg");
  const { createClient } = await import("redis");
  const admin = new Pool({ connectionString: integrationConfig.pgAdminUrl, max: 2 });
  const app = new Pool({ connectionString: integrationConfig.pgAppUrl, max: 4 });
  const redis = createClient({ url: integrationConfig.redisUrl });
  const tenantId = `it-${randomUUID()}`;
  const projectId = `project-${randomUUID()}`;
  const concurrentProjectId = `project-${randomUUID()}`;
  const stream = `scc:it:${randomUUID().replaceAll("-", "")}`;
  const pendingStream = `scc:pending:${randomUUID().replaceAll("-", "")}`;
  const here = dirname(fileURLToPath(import.meta.url));
  const migrationDir = resolve(here, "../migrations");
  const ownerA = "relay-owner-token-A-0001";
  const ownerB = "relay-owner-token-B-0002";

  try {
    await redis.connect();
    for (const name of ["003_task_runs.sql", "004_task_outbox.sql", "005_worker_fencing.sql", "006_durable_retries.sql"]) {
      await admin.query(await readFile(resolve(migrationDir, name), "utf8"));
    }
    await admin.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scc_runtime_test') THEN
          CREATE ROLE scc_runtime_test LOGIN PASSWORD 'scc_runtime_test' NOSUPERUSER NOBYPASSRLS;
        END IF;
      END $$;
    `);
    await admin.query("ALTER ROLE scc_runtime_test PASSWORD 'scc_runtime_test' NOSUPERUSER NOBYPASSRLS");
    await admin.query("GRANT USAGE ON SCHEMA public TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE, DELETE ON scc_task_runs, scc_task_outbox TO scc_runtime_test");
    await admin.query("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO scc_runtime_test");

    const outbox = createPostgresOutboxStore({ pool: app });
    const tasks = createPostgresTaskStore({ pool: app });
    const queue = createRedisStreamQueue({ client: redis, stream, group: "scc-it-workers" });
    const role = await app.query(`SELECT current_user, r.rolsuper, r.rolbypassrls
      FROM pg_roles r WHERE r.rolname = current_user`);
    assert.equal(role.rows[0].current_user, "scc_runtime_test");
    assert.equal(role.rows[0].rolsuper, false, "integration role must not be a superuser");
    assert.equal(role.rows[0].rolbypassrls, false, "integration role must not bypass RLS");

    await outbox.enqueue({
      tenantId, projectId: concurrentProjectId, planId: "plan-1", taskId: "concurrent-claim",
      specialistId: "integration.test", idempotencyKey: "integration:concurrent"
    });
    // Hold the candidate row lock in one real transaction. A second relay claim
    // must skip it rather than block or claim the same row.
    const blocker = await app.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT set_config('scc.tenant_id', $1, true), set_config('scc.project_id', $2, true)", [tenantId, concurrentProjectId]);
      const locked = await blocker.query(
        "SELECT id FROM scc_task_outbox WHERE tenant_id = $1 AND project_id = $2 AND idempotency_key = $3 FOR UPDATE",
        [tenantId, concurrentProjectId, "integration:concurrent"]
      );
      assert.equal(locked.rowCount, 1);
      const skipped = await outbox.claim({ tenantId, projectId: concurrentProjectId, ownerToken: ownerA, limit: 10, leaseMs: 5000 });
      assert.deepEqual(skipped, [], "SKIP LOCKED must skip a row held by another transaction");
      await blocker.query("COMMIT");
    } catch (error) {
      await blocker.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      blocker.release();
    }
    const afterUnlock = await outbox.claim({ tenantId, projectId: concurrentProjectId, ownerToken: ownerB, limit: 10, leaseMs: 5000 });
    assert.equal(afterUnlock.length, 1, "the row must become claimable after the competing transaction releases it");
    await outbox.release({ tenantId, projectId: concurrentProjectId, id: afterUnlock[0].id, ownerToken: ownerB });

    await outbox.enqueue({
      tenantId, projectId, planId: "plan-2", taskId: "crash-recovery",
      specialistId: "integration.test", idempotencyKey: "integration:crash"
    });
    const crashClaim = await outbox.claim({ tenantId, projectId, ownerToken: ownerA, limit: 1, leaseMs: 1000 });
    assert.equal(crashClaim.length, 1);
    await queue.publish({
      tenantId, projectId, planId: crashClaim[0].plan_id,
      taskId: crashClaim[0].task_id, idempotencyKey: crashClaim[0].idempotency_key
    });
    // Simulate process death after Redis accepted the event but before PostgreSQL markPublished.
    await new Promise(resolveDelay => setTimeout(resolveDelay, 1100));
    const relay = createOutboxRelay({ outbox, queue, ownerToken: ownerA });
    const result = await relay.dispatch({ tenantId, projectId, limit: 10, leaseMs: 5000 });
    assert.equal(result.published, 1, "the expired crash row should be relayed again");
    assert.equal(result.failed, 0);

    const events = await redis.xRange(stream, "-", "+");
    const duplicate = events.filter(event => event.message.idempotencyKey === "integration:crash");
    assert.equal(duplicate.length, 2, `publish-before-mark recovery is at-least-once and may duplicate; events=${JSON.stringify(events)}`);
    assert.equal(new Set(duplicate.map(event => event.message.idempotencyKey)).size, 1);

    // Both Redis messages reference one durable task. The task ledger grants
    // one execution lease; the duplicate sees the terminal state and cannot run again.
    const workerId = "integration-worker-token-0001";
    const taskClaim = await tasks.claim({
      tenantId, projectId, planId: "plan-2", taskId: "crash-recovery", workerId, leaseMs: 5000
    });
    assert.ok(taskClaim);
    assert.ok(await tasks.finish({
      tenantId, projectId, planId: "plan-2", taskId: "crash-recovery",
      workerId, fencingToken: String(taskClaim.fencing_token), status: "succeeded"
    }));
    const duplicateClaim = await tasks.claim({
      tenantId, projectId, planId: "plan-2", taskId: "crash-recovery",
      workerId: "integration-worker-token-0002", leaseMs: 5000
    });
    assert.equal(duplicateClaim, null, "a duplicate Redis delivery must not execute a succeeded task again");
    assert.equal((await tasks.get({ tenantId, projectId, planId: "plan-2", taskId: "crash-recovery" })).status, "succeeded");

    const otherTenant = await outbox.claim({
      tenantId: `other-${randomUUID()}`, projectId, ownerToken: ownerB, limit: 10
    });
    assert.deepEqual(otherTenant, [], "RLS must hide another tenant's rows");

    // Exercise consumer-group pending recovery with a separate stream.
    const pendingQueue = createRedisStreamQueue({ client: redis, stream: pendingStream, group: "scc-it-pending" });
    await pendingQueue.publish({
      tenantId, projectId, planId: "plan-pending", taskId: "pending-recovery",
      idempotencyKey: "integration:pending"
    });
    const firstRead = await pendingQueue.read({ consumer: "crashed-consumer", count: 1, blockMs: 1000 });
    const abandoned = firstRead?.[0]?.messages?.[0];
    assert.ok(abandoned, "first consumer should receive the stream entry");
    await new Promise(resolveDelay => setTimeout(resolveDelay, 1100));
    const recovered = await pendingQueue.claimPending({ consumer: "recovery-consumer", minIdleMs: 1000, count: 10 });
    assert.equal(recovered.messages?.length, 1);
    assert.equal(recovered.messages[0].id, abandoned.id);
    await pendingQueue.ack(abandoned.id);
  } finally {
    for (const cleanupProjectId of [projectId, concurrentProjectId]) {
      try {
        const client = await app.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT set_config('scc.tenant_id', $1, true), set_config('scc.project_id', $2, true)", [tenantId, cleanupProjectId]);
          await client.query("DELETE FROM scc_task_outbox WHERE tenant_id = $1 AND project_id = $2", [tenantId, cleanupProjectId]);
          await client.query("DELETE FROM scc_task_runs WHERE tenant_id = $1 AND project_id = $2", [tenantId, cleanupProjectId]);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally { client.release(); }
      } catch { /* preserve the test's original failure */ }
    }
    try { await redis.del(stream, pendingStream); } catch {}
    await redis.quit().catch(() => {});
    await app.end();
    await admin.end();
  }
});
