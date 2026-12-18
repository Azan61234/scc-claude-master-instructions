import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresApprovalStore } from "../src/postgres-approval-store.mjs";

test("approval store requires PostgreSQL and a trusted authorization callback", () => {
  assert.throws(() => createPostgresApprovalStore(), /pg-compatible pool/);
  assert.throws(() => createPostgresApprovalStore({ pool: { connect() {} } }), /authorization callback/);
});

test("approval input validation and authorization fail before database access", async () => {
  let connects = 0;
  const store = createPostgresApprovalStore({
    pool: { async connect() { connects += 1; throw new Error("unexpected database access"); } },
    authorize: async () => false
  });
  const base = {
    tenantId: "tenant-a", projectId: "project-a", requestId: "request-a",
    action: "tool:publish_document", target: "workspace:docs",
    payloadHash: "a".repeat(64), requesterId: "requester-1",
    expiresAt: Date.now() + 60_000
  };
  assert.equal((await store.createRequest(base)).status, "forbidden");
  await assert.rejects(() => store.createRequest({ ...base, payloadHash: "bad" }), /SHA-256/);
  await assert.rejects(() => store.createRequest({ ...base, expiresAt: Date.now() - 1 }), /future/);
  await assert.rejects(() => store.decide({
    tenantId: "tenant-a", projectId: "project-a", requestId: "r",
    approverId: "approver-1", decision: "maybe", reason: "A sufficiently long reason"
  }), /decision must/);
  assert.equal(connects, 0);
});

test("approval TTL is bounded and authorization receives explicit scope and permission", async () => {
  const calls = [];
  const store = createPostgresApprovalStore({
    pool: { async connect() { throw new Error("unexpected database access"); } },
    authorize: async input => { calls.push(input); return false; },
    maxTtlMs: 60_000
  });
  await assert.rejects(() => store.createRequest({
    tenantId: "tenant-a", projectId: "project-a", action: "publish",
    target: "site:1", payloadHash: "b".repeat(64), requesterId: "user-1",
    expiresAt: Date.now() + 120_000
  }), /maximum TTL/);
  assert.equal(calls.length, 0);
  assert.equal(await store.createRequest({
    tenantId: "tenant-a", projectId: "project-a", action: "publish",
    target: "site:1", payloadHash: "b".repeat(64), requesterId: "user-1",
    expiresAt: Date.now() + 30_000
  }).then(x => x.status), "forbidden");
  assert.deepEqual(calls[0], {
    principalId: "user-1", permission: "approvals:request",
    tenantId: "tenant-a", projectId: "project-a"
  });
});

test("approval inbox requires a dedicated permission and bounded pagination", async () => {
  let permission;
  let connects = 0;
  const store = createPostgresApprovalStore({
    pool: { async connect() { connects += 1; throw new Error("unexpected database access"); } },
    authorize: async input => { permission = input.permission; return false; }
  });
  assert.equal((await store.listPending({ tenantId: "tenant-a", projectId: "project-a", readerId: "reader-1" })).status, "forbidden");
  assert.equal(permission, "approvals:inbox:read");
  await assert.rejects(() => store.listPending({ tenantId: "tenant-a", projectId: "project-a", readerId: "reader-1", limit: 101 }), /limit must/);
  assert.equal(connects, 0);
});

test("approval event listing requires an explicit audit-read permission", async () => {
  let permission;
  const store = createPostgresApprovalStore({
    pool: { async connect() { throw new Error("unexpected database access"); } },
    authorize: async input => { permission = input.permission; return false; }
  });
  const result = await store.listEvents({
    tenantId: "tenant-a", projectId: "project-a", requestId: "r", readerId: "reader-1"
  });
  assert.equal(result.status, "forbidden");
  assert.equal(result.events.length, 0);
  assert.equal(permission, "approvals:audit:read");
});
