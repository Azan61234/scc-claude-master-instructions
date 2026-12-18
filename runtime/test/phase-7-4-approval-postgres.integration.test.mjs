import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createPostgresApprovalStore } from "../src/postgres-approval-store.mjs";
import { createApprovalAuthorizationAdapter, createIdentityAuthorizationService } from "../src/identity-authorization.mjs";
import { createPostgresSideEffectStore } from "../src/postgres-side-effect-store.mjs";
import { payloadHash } from "../src/approval.mjs";
import { createToolRegistry, dispatchToolCall } from "../src/tool-registry.mjs";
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
    await admin.query("GRANT SELECT, UPDATE ON scc_task_runs TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_side_effect_operations TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_approval_requests TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT ON scc_approval_events TO scc_runtime_test");
    const role = await app.query("SELECT current_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user");
    assert.equal(role.rows[0]?.current_user, "scc_runtime_test");
    assert.equal(role.rows[0]?.rolsuper, false);
    assert.equal(role.rows[0]?.rolbypassrls, false);
    const deletePrivilege = await app.query("SELECT has_table_privilege(current_user, 'scc_approval_events', 'DELETE') AS can_delete");
    assert.equal(deletePrivilege.rows[0].can_delete, false, "runtime role must not delete approval audit");

    const tenantId = "tenant-" + randomUUID();
    const projectId = "project-" + randomUUID();
    const requestId = "approval-" + randomUUID();
    const hash = "a".repeat(64);
    const decisions = new Map([
      ["requester-1", new Set(["approvals:request", "approvals:decide", "approvals:consume", "approvals:audit:read"])],
      ["approver-1", new Set(["approvals:decide", "approvals:audit:read", "approvals:inbox:read"])],
      ["other-tenant-user", new Set(["approvals:request", "approvals:decide", "approvals:consume", "approvals:inbox:read", "approvals:audit:read"])]
    ]);
    const store = createPostgresApprovalStore({
      pool: app,
      authorize: async ({ principalId, permission }) =>
        decisions.get(principalId)?.has(permission) === true
    });
    const expiresAt = Date.now() + 5 * 60_000;
    const request = {
      tenantId, projectId, requestId, action: "tool:publish_document",
      target: "workspace:docs", payloadHash: hash, requesterId: "requester-1", expiresAt
    };
    assert.equal((await store.createRequest(request)).status, "pending");
    const inbox = await store.listPending({ tenantId, projectId, readerId: "approver-1", limit: 10 });
    assert.equal(inbox.status, "ok");
    assert.equal(inbox.requests.some(item => item.requestId === requestId), true);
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
    assert.equal((await store.listPending({
      tenantId: "other-tenant", projectId, readerId: "other-tenant-user"
    })).requests.length, 0, "RLS must hide another tenant's approval requests");

    const dispatchRequestId = "approval-dispatch-" + randomUUID();
    const dispatchInput = { documentId: "document-" + randomUUID() };
    const dispatchHash = payloadHash({ toolName: "publish_document", input: dispatchInput });
    assert.equal((await store.createRequest({
      tenantId, projectId, requestId: dispatchRequestId,
      action: "tool:publish_document", target: "workspace:docs",
      payloadHash: dispatchHash, requesterId: "requester-1", expiresAt: Date.now() + 5 * 60_000
    })).status, "pending");
    assert.equal((await store.decide({
      tenantId, projectId, requestId: dispatchRequestId, approverId: "approver-1",
      decision: "approve", reason: "Exact document and destination were reviewed"
    })).status, "approved");
    let dispatchCalls = 0;
    const registry = createToolRegistry([{
      name: "publish_document", description: "Publish one approved document",
      inputSchema: { type: "object", properties: { documentId: { type: "string" } },
        required: ["documentId"], additionalProperties: false },
      effect: "write", target: "workspace:docs", supportsIdempotency: true,
      execute: async () => { dispatchCalls += 1; return { reference: "published" }; }
    }]);
    const dispatchPlanId = "plan-dispatch-" + randomUUID();
    const dispatchTaskId = "task-dispatch-" + randomUUID();
    const dispatchWorkerId = "worker-dispatch-" + randomUUID();
    const dispatchIdempotencyKey = "publish-" + randomUUID();
    await admin.query(
      `INSERT INTO scc_task_runs
        (tenant_id, project_id, plan_id, task_id, specialist_id, status, attempt,
         worker_lease_owner, worker_lease_until, fencing_token)
       VALUES ($1, $2, $3, $4, 'test_specialist', 'running', 1, $5, NOW() + INTERVAL '2 minutes', 1)`,
      [tenantId, projectId, dispatchPlanId, dispatchTaskId, dispatchWorkerId]
    );
    const dispatchArgs = {
      toolCall: { name: "publish_document", input: dispatchInput },
      registry, allowedTools: ["publish_document"],
      approvalRequest: { requestId: dispatchRequestId, action: "tool:publish_document", target: "workspace:docs" },
      approvalStore: store, approvalContext: { tenantId, projectId, principalId: "requester-1" },
      sideEffectStore: createPostgresSideEffectStore({ pool: app }),
      executionContext: {
        tenantId, projectId, planId: dispatchPlanId, taskId: dispatchTaskId,
        workerId: dispatchWorkerId, idempotencyKey: dispatchIdempotencyKey, fencingToken: "1"
      },
      requireDurableApproval: true
    };
    assert.equal((await dispatchToolCall(dispatchArgs)).status, "executed");
    assert.equal((await dispatchToolCall(dispatchArgs)).status, "replayed");
    assert.equal(dispatchCalls, 1, "completed idempotent write must replay without another provider call or approval consumption");

    const expiredRequestId = "approval-expired-" + randomUUID();
    await admin.query(
      `INSERT INTO scc_approval_requests
         (tenant_id, project_id, request_id, action, target, payload_hash, requester_id, status, expires_at)
       VALUES ($1, $2, $3, 'tool:publish_document', 'workspace:docs', $4, 'requester-1', 'pending', NOW() - INTERVAL '1 minute')`,
      [tenantId, projectId, expiredRequestId, "d".repeat(64)]
    );
    assert.equal((await store.consume({
      tenantId, projectId, requestId: expiredRequestId, consumerId: "requester-1",
      action: "tool:publish_document", target: "workspace:docs", payloadHash: "d".repeat(64)
    })).status, "expired");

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

    // Exercise the real identity boundary through the PostgreSQL approval-store callback.
    const identityTenantId = "tenant-" + randomUUID();
    const identityProjectId = "project-" + randomUUID();
    const identitySessions = new Map([
      ["requester-token", { subject: "identity-requester", sessionId: "requester-session", expiresAt: Date.now() + 60_000 }],
      ["approver-token", { subject: "identity-approver", sessionId: "approver-session", expiresAt: Date.now() + 60_000 }]
    ]);
    const identityMemberships = new Map([
      ["identity-requester", { tenantId: identityTenantId, projectId: identityProjectId, active: true, permissions: ["approvals:request", "approvals:consume"] }],
      ["identity-approver", { tenantId: identityTenantId, projectId: identityProjectId, active: true, permissions: ["approvals:decide"] }]
    ]);
    const identityService = createIdentityAuthorizationService({
      verifyCredential: async ({ credential }) => identitySessions.get(credential) ?? null,
      resolveMembership: async ({ subject, tenantId: requestedTenant, projectId: requestedProject }) => {
        const membership = identityMemberships.get(subject);
        return membership?.tenantId === requestedTenant && membership?.projectId === requestedProject
          ? membership
          : null;
      }
    });
    const authenticatedIdentities = new Map([
      ["identity-requester", await identityService.authenticate({ credential: "requester-token" })],
      ["identity-approver", await identityService.authenticate({ credential: "approver-token" })]
    ]);
    const identityStore = createPostgresApprovalStore({
      pool: app,
      authorize: createApprovalAuthorizationAdapter({
        identityService,
        getAuthenticatedIdentity: async ({ principalId }) => authenticatedIdentities.get(principalId) ?? null
      })
    });
    const identityRequestId = "approval-identity-" + randomUUID();
    const identityRequest = {
      tenantId: identityTenantId, projectId: identityProjectId, requestId: identityRequestId,
      action: "tool:identity-protected-write", target: "workspace:identity-test",
      payloadHash: "f".repeat(64), requesterId: "identity-requester",
      expiresAt: Date.now() + 5 * 60_000
    };
    assert.equal((await identityStore.createRequest(identityRequest)).status, "pending");
    assert.equal((await identityStore.decide({
      tenantId: identityTenantId, projectId: identityProjectId, requestId: identityRequestId,
      approverId: "identity-approver", decision: "approve",
      reason: "Authenticated approver reviewed the exact request"
    })).status, "approved");
    identityMemberships.set("identity-requester", {
      tenantId: identityTenantId, projectId: identityProjectId, active: true,
      permissions: ["approvals:consume"]
    });
    assert.equal((await identityStore.createRequest({
      ...identityRequest, requestId: "approval-role-revoked-" + randomUUID()
    })).status, "forbidden", "live permission removal must deny the next approval request");
    identitySessions.delete("approver-token");
    assert.equal((await identityStore.decide({
      tenantId: identityTenantId, projectId: identityProjectId, requestId: "missing-after-revocation",
      approverId: "identity-approver", decision: "deny",
      reason: "Revoked approver must be rejected before database lookup"
    })).status, "forbidden", "session revocation must deny the next approval decision");

    await assert.rejects(() => admin.query(
      "UPDATE scc_approval_requests SET payload_hash = $4 WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3",
      [tenantId, projectId, requestId, "e".repeat(64)]
    ), /immutable/);
    await assert.rejects(() => admin.query(
      "UPDATE scc_approval_events SET reason = 'tampered' WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3",
      [tenantId, projectId, requestId]
    ), /append-only/);
    await assert.rejects(() => admin.query(
      "DELETE FROM scc_approval_events WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3",
      [tenantId, projectId, requestId]
    ), /append-only/);
    await assert.rejects(() => admin.query(
      "DELETE FROM scc_approval_requests WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3",
      [tenantId, projectId, requestId]
    ), /cannot be deleted/);
  } finally {
    await app.end();
    await admin.end();
  }
});
