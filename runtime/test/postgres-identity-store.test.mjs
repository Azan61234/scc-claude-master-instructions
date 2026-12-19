import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresIdentityStore } from "../src/postgres-identity-store.mjs";

function fakePool({ rows = [], rowCount = 1, failOn } = {}) {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (failOn && sql.includes(failOn)) throw new Error("database failure");
      return { rows, rowCount };
    },
    release() { calls.push({ sql: "RELEASE", values: [] }); }
  };
  return {
    calls,
    async connect() { return client; },
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (failOn && sql.includes(failOn)) throw new Error("database failure");
      return { rows, rowCount };
    }
  };
}

const digest = "a".repeat(64);

test("PostgreSQL identity store requires a pg-compatible pool", () => {
  assert.throws(() => createPostgresIdentityStore(), /pool/);
  assert.throws(() => createPostgresIdentityStore({ pool: {} }), /pool/);
});

test("human identity creation normalizes email and commits both principal records", async () => {
  const pool = fakePool();
  const store = createPostgresIdentityStore({ pool });
  const created = await store.createHumanIdentity({
    principalId: "human-1", email: " User@Example.COM ",
    passwordHash: "$argon2id$encoded-password-hash"
  });
  assert.deepEqual(created, { principalId: "human-1", email: "user@example.com" });
  assert.equal(pool.calls[0].sql, "BEGIN");
  assert.match(pool.calls[1].sql, /INSERT INTO scc_principals/);
  assert.match(pool.calls[2].sql, /INSERT INTO scc_human_users/);
  assert.deepEqual(pool.calls[2].values, [
    "human-1", "user@example.com", "$argon2id$encoded-password-hash", false
  ]);
  assert.equal(pool.calls[3].sql, "COMMIT");
  assert.equal(pool.calls.at(-1).sql, "RELEASE");
});

test("human identity creation rolls back if the second insert fails", async () => {
  const pool = fakePool({ failOn: "INSERT INTO scc_human_users" });
  const store = createPostgresIdentityStore({ pool });
  await assert.rejects(store.createHumanIdentity({
    principalId: "human-1", email: "user@example.com",
    passwordHash: "$argon2id$encoded-password-hash"
  }), /database failure/);
  assert.equal(pool.calls.some(call => call.sql === "ROLLBACK"), true);
  assert.equal(pool.calls.some(call => call.sql === "COMMIT"), false);
});

test("session creation accepts only keyed digests and refuses inactive principals", async () => {
  const pool = fakePool({ rowCount: 0 });
  const store = createPostgresIdentityStore({ pool });
  await assert.rejects(store.createSession({
    sessionHash: "not-a-digest", keyId: "session-v1",
    principalId: "human-1", expiresAt: new Date(Date.now() + 60_000)
  }), /HMAC hex digest/);
  const result = await store.createSession({
    sessionHash: digest, keyId: "session-v1",
    principalId: "human-1", expiresAt: new Date(Date.now() + 60_000)
  });
  assert.equal(result, null);
  const insert = pool.calls.find(call => call.sql.includes("INSERT INTO scc_auth_sessions"));
  assert.equal(insert.values[0], digest);
  assert.equal(insert.values[1], "session-v1");
  assert.equal(insert.values[2], "human-1");
});

test("active session lookup requires the matching key id and returns no raw credential", async () => {
  const pool = fakePool({ rows: [{
    session_hash: digest, key_id: "session-v2", principal_id: "human-1",
    created_at: new Date(1), last_seen_at: new Date(2),
    expires_at: new Date(Date.now() + 60_000), rotated_from: null
  }] });
  const store = createPostgresIdentityStore({ pool });
  const session = await store.findActiveSession({
    sessionHash: digest, keyId: "session-v2", now: new Date()
  });
  assert.equal(session.principalId, "human-1");
  assert.equal(session.keyId, "session-v2");
  assert.equal(Object.hasOwn(session, "credential"), false);
  assert.match(pool.calls[0].sql, /revoked_at IS NULL AND s\.expires_at > \$3/);
});

test("membership resolution binds trusted tenant/project context and deduplicates permissions", async () => {
  const pool = fakePool({ rows: [
    { tenant_id: "tenant-a", project_id: "project-a", membership_status: "active",
      principal_status: "active", tenant_status: "active", project_status: "active", permission_id: "memory:read" },
    { tenant_id: "tenant-a", project_id: "project-a", membership_status: "active",
      principal_status: "active", tenant_status: "active", project_status: "active", permission_id: "memory:read" },
    { tenant_id: "tenant-a", project_id: "project-a", membership_status: "active",
      principal_status: "active", tenant_status: "active", project_status: "active", permission_id: "memory:write" }
  ] });
  const store = createPostgresIdentityStore({ pool });
  const membership = await store.resolveMembership({
    subject: "human-1", tenantId: "tenant-a", projectId: "project-a"
  });
  assert.deepEqual(membership, {
    tenantId: "tenant-a", projectId: "project-a", active: true,
    permissions: ["memory:read", "memory:write"]
  });
  assert.deepEqual(pool.calls[1].values, ["tenant-a", "project-a"]);
  assert.deepEqual(pool.calls[2].values, ["human-1", "tenant-a", "project-a"]);
  assert.equal(pool.calls.at(-1).sql, "RELEASE");
});

test("membership resolution denies suspended tenants and archived projects", async () => {
  for (const statuses of [
    { tenant_status: "suspended", project_status: "active" },
    { tenant_status: "active", project_status: "archived" }
  ]) {
    const pool = fakePool({ rows: [{
      tenant_id: "tenant-a", project_id: "project-a", membership_status: "active",
      principal_status: "active", permission_id: "memory:read", ...statuses
    }] });
    const store = createPostgresIdentityStore({ pool });
    const membership = await store.resolveMembership({
      subject: "human-1", tenantId: "tenant-a", projectId: "project-a"
    });
    assert.equal(membership.active, false);
    assert.deepEqual(membership.permissions, ["memory:read"]);
  }
});

test("membership resolution returns inactive when no scoped membership exists", async () => {
  const pool = fakePool({ rows: [] });
  const store = createPostgresIdentityStore({ pool });
  assert.deepEqual(await store.resolveMembership({
    subject: "human-1", tenantId: "tenant-a", projectId: "project-a"
  }), {
    tenantId: "tenant-a", projectId: "project-a", active: false, permissions: []
  });
});

test("security audit input is bounded and tenant/project scope must be paired", async () => {
  const pool = fakePool();
  const store = createPostgresIdentityStore({ pool });
  await assert.rejects(store.recordSecurityEvent({
    eventId: "event-1", tenantId: "tenant-a", eventType: "login", outcome: "success"
  }), /must be supplied together/);
  await assert.rejects(store.recordSecurityEvent({
    eventId: "event-2", eventType: "login", outcome: "success",
    metadata: { data: "x".repeat(9000) }
  }), /8192 bytes/);
  await store.recordSecurityEvent({
    eventId: "event-3", actorPrincipalId: "human-1",
    eventType: "login", outcome: "success", metadata: { method: "password" }
  });
  assert.match(pool.calls.at(-1).sql, /INSERT INTO scc_security_audit_events/);
});
