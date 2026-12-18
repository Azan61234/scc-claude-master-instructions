import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createPostgresSideEffectStore } from "../src/postgres-side-effect-store.mjs";
import { createPostgresSideEffectReconciliationStore } from "../src/postgres-side-effect-reconciliation-store.mjs";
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
      "007_side_effect_idempotency.sql",
      "008_side_effect_reconciliation.sql"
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
    await admin.query("GRANT SELECT, UPDATE ON scc_task_runs TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT ON scc_task_outbox TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_side_effect_operations TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT ON scc_side_effect_reconciliation_events TO scc_runtime_test");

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

    // A denied approval must release the claim only while the same fenced task
    // lease is still active; the provider is never called for this operation.
    const gatePlan = "plan-gate-" + randomUUID();
    const gateTask = "task-gate-" + randomUUID();
    const gateWorker = "worker-gate-" + randomUUID();
    const gateKey = "gate-" + randomUUID();
    await admin.query(
      `INSERT INTO scc_task_runs
        (tenant_id, project_id, plan_id, task_id, specialist_id, status, attempt,
         worker_lease_owner, worker_lease_until, fencing_token)
       VALUES ($1, $2, $3, $4, 'test_specialist', 'running', 1, $5, NOW() + INTERVAL '2 minutes', 1)`,
      [tenantId, projectId, gatePlan, gateTask, gateWorker]
    );
    const gateBase = {
      tenantId, projectId, planId: gatePlan, taskId: gateTask, workerId: gateWorker,
      toolName: "publish_document", idempotencyKey: gateKey,
      requestHash: "9".repeat(64), fencingToken: "1"
    };
    assert.equal((await store.begin(gateBase)).status, "acquired");
    assert.equal(await store.abortBeforeExecution({
      tenantId, projectId, toolName: gateBase.toolName, idempotencyKey: gateKey,
      planId: gatePlan, taskId: gateTask, workerId: gateWorker, fencingToken: "1"
    }), true);
    const releasedGate = await admin.query(
      `SELECT status, error_code FROM scc_side_effect_operations
        WHERE tenant_id = $1 AND project_id = $2 AND tool_name = $3 AND idempotency_key = $4`,
      [tenantId, projectId, gateBase.toolName, gateKey]
    );
    assert.equal(releasedGate.rows[0].status, "retryable");
    assert.equal(releasedGate.rows[0].error_code, "WRITE_AUTHORIZATION_NOT_CONSUMED");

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

    // Reconciliation must be evidence-backed, audited, tenant-scoped and unable
    // to race an active worker. A confirmed-not-executed outcome is the only
    // route that makes the same idempotency key eligible for a new fenced claim.
    const recoveryKey = "recovery-" + randomUUID();
    const recoveryBase = { ...base, idempotencyKey: recoveryKey, requestHash: "d".repeat(64) };
    assert.equal((await store.begin(recoveryBase)).status, "acquired");
    assert.equal(await store.markIndeterminate({
      tenantId, projectId, toolName: recoveryBase.toolName,
      idempotencyKey: recoveryKey, fencingToken: fence, errorCode: "UPSTREAM_TIMEOUT"
    }), true);

    const reconciliation = createPostgresSideEffectReconciliationStore({ pool: app });
    const pending = await reconciliation.listPending({ tenantId, projectId, limit: 10 });
    assert.equal(pending.some(item => item.idempotencyKey === recoveryKey), true);

    const activeAttempt = await reconciliation.reconcile({
      tenantId, projectId, planId, taskId, toolName: recoveryBase.toolName,
      idempotencyKey: recoveryKey, resolutionId: "resolution-active-" + randomUUID(),
      outcome: "confirmed_not_executed", operatorId: "operator-test",
      reason: "Provider lookup confirms no side effect was created",
      evidenceReference: "provider-audit-" + randomUUID()
    });
    assert.equal(activeAttempt.status, "active_execution");

    await admin.query(
      `UPDATE scc_task_runs SET status = 'failed', worker_lease_owner = NULL,
         worker_lease_until = NULL, finished_at = NOW()
       WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4`,
      [tenantId, projectId, planId, taskId]
    );
    const resolutionId = "resolution-" + randomUUID();
    const evidenceReference = "provider-audit-" + randomUUID();
    const resolution = {
      tenantId, projectId, planId, taskId, toolName: recoveryBase.toolName,
      idempotencyKey: recoveryKey, resolutionId,
      outcome: "confirmed_not_executed", operatorId: "operator-test",
      reason: "Provider lookup confirms no side effect was created",
      evidenceReference
    };
    assert.equal((await reconciliation.reconcile(resolution)).status, "reconciled_not_executed");
    assert.equal((await reconciliation.reconcile(resolution)).status, "already_resolved");
    assert.equal((await reconciliation.reconcile({
      ...resolution, reason: "Different reason but same resolution identifier"
    })).status, "resolution_id_conflict");
    const events = await reconciliation.listEvents({
      tenantId, projectId, toolName: recoveryBase.toolName, idempotencyKey: recoveryKey
    });
    assert.equal(events.length, 1);
    assert.equal(events[0].operatorId, "operator-test");
    assert.equal(events[0].evidenceReference, evidenceReference);
    assert.equal((await reconciliation.listPending({ tenantId, projectId, limit: 10 }))
      .some(item => item.idempotencyKey === recoveryKey), false);
    const queuedTask = await admin.query(
      `SELECT status FROM scc_task_runs
        WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4`,
      [tenantId, projectId, planId, taskId]
    );
    assert.equal(queuedTask.rows[0].status, "queued",
      "confirmed non-execution must requeue the task in the same transaction");
    const dispatch = await admin.query(
      `SELECT plan_id, task_id FROM scc_task_outbox
        WHERE tenant_id = $1 AND project_id = $2 AND idempotency_key = $3`,
      [tenantId, projectId, "side-effect-reconcile:" + resolutionId]
    );
    assert.equal(dispatch.rows.length, 1, "reconciliation must create a durable outbox dispatch");

    const nextWorker = "worker-retry-" + randomUUID();
    await admin.query(
      `UPDATE scc_task_runs SET status = 'running', attempt = attempt + 1,
         worker_lease_owner = $5, worker_lease_until = NOW() + INTERVAL '2 minutes',
         fencing_token = 2, finished_at = NULL
       WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4`,
      [tenantId, projectId, planId, taskId, nextWorker]
    );
    const retryClaim = await store.begin({
      ...recoveryBase, workerId: nextWorker, fencingToken: "2"
    });
    assert.equal(retryClaim.status, "acquired", "only confirmed non-execution permits a fenced retry");
    assert.equal(await store.complete({
      ...recoveryBase, workerId: nextWorker, fencingToken: "2", resultReference: "remote:recovered"
    }), true);
    assert.equal((await store.begin({
      ...recoveryBase, workerId: nextWorker, fencingToken: "2"

    })).status, "replayed");

    const successPlan = "plan-success-" + randomUUID();
    const successTask = "task-success-" + randomUUID();
    const successWorker = "worker-success-" + randomUUID();
    const successKey = "success-" + randomUUID();
    await admin.query(
      `INSERT INTO scc_task_runs
        (tenant_id, project_id, plan_id, task_id, specialist_id, status, attempt,
         worker_lease_owner, worker_lease_until, fencing_token)
       VALUES ($1, $2, $3, $4, 'test_specialist', 'running', 1, $5, NOW() + INTERVAL '2 minutes', 1)`,
      [tenantId, projectId, successPlan, successTask, successWorker]
    );
    const successBase = {
      tenantId, projectId, planId: successPlan, taskId: successTask, workerId: successWorker,
      toolName: "publish_document", idempotencyKey: successKey,
      requestHash: "e".repeat(64), fencingToken: "1"
    };
    assert.equal((await store.begin(successBase)).status, "acquired");
    assert.equal(await store.markIndeterminate({
      tenantId, projectId, toolName: successBase.toolName,
      idempotencyKey: successKey, fencingToken: "1", errorCode: "CONNECTION_RESET"
    }), true);
    await admin.query(
      `UPDATE scc_task_runs SET status = 'failed', worker_lease_owner = NULL,
         worker_lease_until = NULL, finished_at = NOW()
       WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4`,
      [tenantId, projectId, successPlan, successTask]
    );
    const successResolutionId = "resolution-success-" + randomUUID();
    const successEvidenceReference = "provider-document-" + randomUUID();
    const successResolution = await reconciliation.reconcile({
      tenantId, projectId, planId: successPlan, taskId: successTask,
      toolName: successBase.toolName, idempotencyKey: successKey,
      resolutionId: successResolutionId,
      outcome: "confirmed_succeeded", operatorId: "operator-test",
      reason: "Provider audit confirms the document was published",
      evidenceReference: successEvidenceReference
    });
    assert.equal(successResolution.status, "reconciled_succeeded");
    const successTaskState = await admin.query(
      `SELECT status FROM scc_task_runs
        WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4`,
      [tenantId, projectId, successPlan, successTask]
    );
    assert.equal(successTaskState.rows[0].status, "queued",
      "confirmed success must resume a non-terminal task so it can consume the saved result");
    const successDispatch = await admin.query(
      `SELECT id FROM scc_task_outbox
        WHERE tenant_id = $1 AND project_id = $2 AND idempotency_key = $3`,
      [tenantId, projectId, "side-effect-reconcile:" + successResolutionId]
    );
    assert.equal(successDispatch.rows.length, 1);

    const successRetryWorker = "worker-success-retry-" + randomUUID();
    await admin.query(
      `UPDATE scc_task_runs SET status = 'running', attempt = attempt + 1,
         worker_lease_owner = $5, worker_lease_until = NOW() + INTERVAL '2 minutes',
         fencing_token = 2, finished_at = NULL
       WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4`,
      [tenantId, projectId, successPlan, successTask, successRetryWorker]
    );
    assert.equal((await store.begin({
      ...successBase, workerId: successRetryWorker, fencingToken: "2"
    })).status, "replayed",
      "confirmed success must never trigger another downstream execution");
    assert.equal((await reconciliation.listEvents({
      tenantId: "other-tenant", projectId, toolName: successBase.toolName, idempotencyKey: successKey
    })).length, 0, "reconciliation audit events must remain tenant-scoped");

    // Stripe API v1 may prune idempotency keys after they are at least 24 hours
    // old. A reconciled retry outside the provider's conservative 23-hour window
    // must fail closed before the adapter can make another network request.
    const expiredPlan = "plan-expired-" + randomUUID();
    const expiredTask = "task-expired-" + randomUUID();
    const expiredWorker = "worker-expired-" + randomUUID();
    const expiredKey = "expired-" + randomUUID();
    await admin.query(
      `INSERT INTO scc_task_runs
        (tenant_id, project_id, plan_id, task_id, specialist_id, status, attempt,
         worker_lease_owner, worker_lease_until, fencing_token)
       VALUES ($1, $2, $3, $4, 'test_specialist', 'running', 1, $5, NOW() + INTERVAL '2 minutes', 1)`,
      [tenantId, projectId, expiredPlan, expiredTask, expiredWorker]
    );
    const expiredBase = {
      tenantId, projectId, planId: expiredPlan, taskId: expiredTask, workerId: expiredWorker,
      toolName: "stripe_payment_intents", idempotencyKey: expiredKey,
      requestHash: "f".repeat(64), fencingToken: "1"
    };
    assert.equal((await store.begin(expiredBase)).status, "acquired");
    assert.equal(await store.markIndeterminate({
      tenantId, projectId, toolName: expiredBase.toolName,
      idempotencyKey: expiredKey, fencingToken: "1", errorCode: "UPSTREAM_TIMEOUT"
    }), true);
    await admin.query(
      `UPDATE scc_task_runs SET status = 'failed', worker_lease_owner = NULL,
         worker_lease_until = NULL, finished_at = NOW()
       WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4`,
      [tenantId, projectId, expiredPlan, expiredTask]
    );
    const expiredResolutionId = "resolution-expired-" + randomUUID();
    assert.equal((await reconciliation.reconcile({
      tenantId, projectId, planId: expiredPlan, taskId: expiredTask,
      toolName: expiredBase.toolName, idempotencyKey: expiredKey,
      resolutionId: expiredResolutionId, outcome: "confirmed_not_executed",
      operatorId: "operator-test", reason: "Provider lookup confirms no payment was created",
      evidenceReference: "stripe-audit-" + randomUUID()
    })).status, "reconciled_not_executed");
    await admin.query(
      `UPDATE scc_side_effect_operations SET created_at = NOW() - INTERVAL '25 hours'
        WHERE tenant_id = $1 AND project_id = $2 AND tool_name = $3 AND idempotency_key = $4`,
      [tenantId, projectId, expiredBase.toolName, expiredKey]
    );
    const expiredRetryWorker = "worker-expired-retry-" + randomUUID();
    await admin.query(
      `UPDATE scc_task_runs SET status = 'running', attempt = attempt + 1,
         worker_lease_owner = $5, worker_lease_until = NOW() + INTERVAL '2 minutes',
         fencing_token = 2, finished_at = NULL
       WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND task_id = $4`,
      [tenantId, projectId, expiredPlan, expiredTask, expiredRetryWorker]
    );
    assert.equal((await store.begin({
      ...expiredBase, workerId: expiredRetryWorker, fencingToken: "2",
      maxIdempotencyAgeMs: 23 * 60 * 60 * 1000
    })).status, "provider_key_expired",
    "provider key retention expiry must block a retry before any downstream call");
  } finally {
    await app.end();
    await admin.end();
  }
});
