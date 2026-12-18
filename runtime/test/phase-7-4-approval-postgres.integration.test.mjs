import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createPostgresApprovalStore } from "../src/postgres-approval-store.mjs";
import { getIntegrationTestConfig } from "./integration-test-config.mjs";

const integrationConfig = getIntegrationTestConfig();

test("PostgreSQL durable approvals enforce RLS, separation of duties, one-time use and append-only audit", {
  skip: !integrationConfig && "Local unit-test run: set SCC_PG_ADMIN_URL and SCC_PG_APP_URL to opt into disposable integration tests"
}, async () => {
  const { Pool } = await import("pg");
  const admin = new Pool({ connectionString: integrationConfig.pgAdminUrl });
  const app = new Pool({ connectionString: integrationConfig.pgAppUrl });
  try {
    const database = await admin.query("SELECT current_database() AS name");
    assert.equal(database.rows[0].name, "scc_test", "approval integration tests require disposable scc_test");
    const here = dirname(fileURLToPath(import.meta.url));
    const migrationDir = resolve(here, "../migrations");
    for (const name of [
      "003_task_runs.sql", "004_task_outbox.sql", "005_worker_fencing.sql",
      "006_durable_retries.sql", "007_side_effect_idempotency.sql",
      "008_side_effect_reconciliation.sql", "009_durable_approvals.sql"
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
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_approval_requests TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT ON scc_approval_events TO scc_runtime_test");
    const role = await app.query("SELECT current_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user");
    assert.equal(role.rows[0]?.current_user, "scc_runtime_test");
    assert.equal(role.rows[0]?.rolsuper, false);
    assert.equal(role.rows[0]?.rolbypassrls, false);

    const tenantId = "tenant-" + randomUUID();
    const projectId = "project-" + randomUUID();
    const requestId = "approval-" + randomUUID();
    const hash = "a".repeat(64);
    const decisions = new Map([
      ["requester-1", new Set(["approvals:request", "approvals:consume", "approvals:audit:read"])],
      ["approver-1", new Set(["approvals:decide", "approvals:audit:read"])],
      ["other-tenant-user", new Set(["approvals:request", "approvals:decide", "approvals:consume", "approvals:audit:read"])]
    ]);
    const store = createPostgresApprovalStore({
      pool: app,
      authorize: async ({ principalId, permission, tenantId: scopeTenant }) =>
        scopeTenant === tenantId && decisions.get(principalId)?.has(permission) === true
    });
    const expiresAt = Date.now() + 5 * 60_000;
    const request = {
      tenantId, projectId, requestId, action: "tool:publish_document",
      target: "workspace:docs", payloadHash: hash, requesterId: "requester-1", expiresAt
    };
    assert.equal((await store.createRequest(request)).status, "pending");
    assert.equal((await store.createRequest(request)).status, "already_exists");
    assert.equal((await store.createRequest({ ...request, payloadHash: "b".repeat(64) })).status, "request_id_conflict");

    assert.equal((await store.decide({
      tenantId, projectId, requestId, approverId: "requester-1",
      decision: "approve", reason: "Requester cannot approve their own action"
    })).status, "self_approval_denied");
    assert.equal((await store.decide({
      tenantId, projectId, requestId, approverId: "approver-1",
      decision: "approve", reason: "Reviewed exact target and payload"
    })).status, "approved");
    assert.equal((await store.consume({
      tenantId, projectId, requestId, consumerId: "requester-1",
      action: "tool:publish_document", target: "workspace:docs", payloadHash: "c".repeat(64)
    })).status, "payload_or_scope_mismatch");
    assert.equal((await store.consume({
      tenantId, projectId, requestId, consumerId: "requester-1",
      action: "tool:publish_document", target: "workspace:docs", payloadHash: hash
    })).status, "consumed");
    assert.equal((await store.consume({
      tenantId, projectId, requestId, consumerId: "requester-1",
      action: "tool:publish_document", target: "workspace:docs", payloadHash: hash
    })).status, "already_consumed");

    const events = await store.listEvents({
      tenantId, projectId, requestId, readerId: "requester-1"
    });
    assert.equal(events.status, "ok");
    assert.deepEqual(events.events.map(event => event.eventType), ["requested", "approved", "consumed"]);
    assert.equal(events.events[1].actorId, "approver-1");
    assert.equal((await store.listEvents({
      tenantId: "other-tenant", projectId, requestId, readerId: "other-tenant-user"
    })).events.length, 0, "RLS must hide another tenant's approval audit");

    const denied = await store.createRequest({
      ...request, requestId: "approval-" + randomUUID(), requesterId: "requester-1"
    });
    assert.equal(denied.status, "pending");
    assert.equal((await store.decide({
      tenantId, projectId, requestId: denied.requestId, approverId: "approver-1",
      decision: "deny", reason: "Change is outside the approved scope"
    })).status, "denied");
    assert.equal((await store.consume({
      tenantId, projectId, requestId: denied.requestId, consumerId: "requester-1",
      action: request.action, target: request.target, payloadHash: hash
    })).status, "denied");

    await assert.rejects(() => app.query(
      "UPDATE scc_approval_events SET reason = 'tampered' WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3",
      [tenantId, projectId, requestId]
    ), /append-only/);
    await assert.rejects(() => app.query(
      "DELETE FROM scc_approval_events WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3",
      [tenantId, projectId, requestId]
    ), /append-only/);
    await assert.rejects(() => app.query(
      "DELETE FROM scc_approval_requests WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3",
      [tenantId, projectId, requestId]
    ), /cannot be deleted/);
  } finally {
    await app.end();
    await admin.end();
  }
});
