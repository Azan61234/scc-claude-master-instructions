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
    sessionHash: digest, keyId: "session-v2", now: new Date(), idleTimeoutMs: 60_000
  });
  assert.equal(session.principalId, "human-1");
  assert.equal(session.keyId, "session-v2");
  assert.equal(Object.hasOwn(session, "credential"), false);
  assert.match(pool.calls[0].sql, /UPDATE scc_auth_sessions AS s/);
  assert.match(pool.calls[0].sql, /s\.last_seen_at > NOW\(\) - \(\$4 \* INTERVAL '1 millisecond'\)/);
  assert.equal(pool.calls[0].values[3], 60_000);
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

test("MFA policy and one-time login challenge repository methods are scoped", async () => {
  const pool = fakePool({ rows: [{ principal_id: "human-1" }], rowCount: 1 });
  const store = createPostgresIdentityStore({ pool });
  assert.equal(await store.setMfaRequired({
    principalId: "human-1", required: true
  }), true);
  assert.match(pool.calls[0].sql, /mfa_required = \$2/);
  assert.match(pool.calls[0].sql, /verified_at IS NOT NULL AND f\.disabled_at IS NULL/);
  assert.equal(await store.createAuthChallenge({
    challengeHash: digest, keyId: "challenge-v1",
    principalId: "human-1", expiresAt: new Date(Date.now() + 60_000)
  }), true);
  assert.match(pool.calls[1].sql, /u\.mfa_required = TRUE/);
  assert.equal((await store.findActiveAuthChallenge({
    challengeHash: digest, keyId: "challenge-v1"
  })).principalId, "human-1");
  assert.equal((await store.consumeAuthChallenge({
    challengeHash: digest, keyId: "challenge-v1"
  })).principalId, "human-1");
  assert.match(pool.calls.at(-1).sql, /consumed_at IS NULL/);
});

test("email verification token consumption is transactional and single-use", async () => {
  const pool = fakePool({ rows: [{ principal_id: "human-1" }], rowCount: 1 });
  const store = createPostgresIdentityStore({ pool });
  assert.equal(await store.createEmailVerificationToken({
    tokenHash: digest, keyId: "verify-v1", principalId: "human-1",
    expiresAt: new Date(Date.now() + 60_000)
  }), true);
  assert.match(pool.calls.find(call => call.sql.includes("INSERT INTO scc_email_verification_tokens")).sql, /email_verified_at IS NULL/);
  assert.equal(await store.consumeEmailVerificationToken({
    tokenHash: digest, keyId: "verify-v1"
  }), true);
  assert.equal(pool.calls.some(call => call.sql.includes("COALESCE(email_verified_at")), true);
  assert.equal(pool.calls.filter(call => call.sql === "BEGIN").length, 2);
});

test("password setup/reset token writes Argon2id hashes and revokes sessions", async () => {
  const pool = fakePool({ rows: [{ principal_id: "human-1" }], rowCount: 1 });
  const store = createPostgresIdentityStore({ pool });
  assert.equal(await store.createPasswordSetupToken({
    tokenHash: digest, keyId: "setup-v1", principalId: "human-1",
    expiresAt: new Date(Date.now() + 60_000)
  }), true);
  assert.match(pool.calls.find(call => call.sql.includes("INSERT INTO scc_password_reset_tokens")).sql, /password_hash IS NULL/);
  const hash = "$argon2id$test-encoded-password-hash";
  assert.equal(await store.consumePasswordResetToken({
    tokenHash: digest, keyId: "setup-v1", passwordHash: hash
  }), true);
  assert.equal(pool.calls.some(call => call.sql.includes("SET password_hash = $2")), true);
  assert.equal(pool.calls.some(call => call.sql.includes("UPDATE scc_auth_sessions")), true);
  await assert.rejects(store.consumePasswordResetToken({
    tokenHash: digest, keyId: "setup-v1", passwordHash: "bcrypt-hash"
  }), /Argon2id/);
});

test("TOTP repository validates encrypted factors and atomically consumes steps", async () => {
  const pool = fakePool({ rows: [{
    factor_id: "totp-1", principal_id: "human-1",
    secret_ciphertext: Buffer.alloc(32, 1), encryption_key_id: "mfa-v1",
    verified_at: null, last_totp_step: null
  }] });
  const store = createPostgresIdentityStore({ pool });
  assert.equal(await store.createTotpFactor({
    factorId: "totp-1", principalId: "human-1",
    secretCiphertext: Buffer.alloc(32, 1), encryptionKeyId: "mfa-v1"
  }), true);
  const factor = await store.findTotpFactor({ principalId: "human-1", factorId: "totp-1" });
  assert.equal(factor.factorId, "totp-1");
  assert.equal(factor.lastTotpStep, null);
  assert.match(pool.calls.find(call => call.sql.includes("INSERT INTO scc_mfa_factors")).sql, /SELECT \$1, u\.principal_id/);
  assert.equal(await store.activateTotpFactor({
    principalId: "human-1", factorId: "totp-1", timeStep: 100
  }), true);
  assert.equal(await store.consumeTotpStep({
    principalId: "human-1", factorId: "totp-1", timeStep: 101
  }), true);
  assert.equal(await store.disableTotpFactor({
    principalId: "human-1", factorId: "totp-1"
  }), true);
});

test("recovery codes are replaced transactionally and consumed once", async () => {
  const pool = fakePool({ rowCount: 1 });
  const store = createPostgresIdentityStore({ pool });
  const codes = Array.from({ length: 8 }, (_, index) => ({
    codeHash: (index + 1).toString(16).padStart(64, "0"),
    keyId: "recovery-v1"
  }));
  assert.equal(await store.replaceRecoveryCodes({
    principalId: "human-1", codes
  }), true);
  assert.equal(pool.calls[0].sql, "BEGIN");
  assert.match(pool.calls[1].sql, /verified_at IS NOT NULL AND disabled_at IS NULL/);
  assert.equal(pool.calls.filter(call => call.sql.includes("INSERT INTO scc_mfa_recovery_codes")).length, 8);
  assert.equal(pool.calls.at(-2).sql, "COMMIT");
  assert.equal(await store.consumeRecoveryCode({
    principalId: "human-1", codeHash: codes[0].codeHash, keyId: codes[0].keyId
  }), true);
  await assert.rejects(store.replaceRecoveryCodes({
    principalId: "human-1", codes: [...codes, codes[0]]
  }), /unique/);
});

test("key usage inspection counts only live identity references and validates key versions", async () => {
  const pool = fakePool({ rows: [
    { key_id: "session-v1", purpose: "human_session", active_count: 2 },
    { key_id: "session-v1", purpose: "service_credential", active_count: 1 },
    { key_id: "mfa-v1", purpose: "mfa_encryption", active_count: 3 }
  ] });
  const store = createPostgresIdentityStore({ pool });
  const usage = await store.inspectKeyUsage({ keyIds: ["session-v1", "mfa-v1"] });
  assert.deepEqual(usage, [
    { keyId: "session-v1", purpose: "human_session", activeCount: 2 },
    { keyId: "session-v1", purpose: "service_credential", activeCount: 1 },
    { keyId: "mfa-v1", purpose: "mfa_encryption", activeCount: 3 }
  ]);
  assert.match(pool.calls[0].sql, /scc_auth_sessions/);
  assert.match(pool.calls[0].sql, /scc_password_reset_tokens/);
  assert.match(pool.calls[0].sql, /scc_email_verification_tokens/);
  assert.match(pool.calls[0].sql, /scc_mfa_recovery_codes/);
  assert.match(pool.calls[0].sql, /scc_service_credentials/);
  assert.match(pool.calls[0].sql, /scc_mfa_factors/);
  assert.deepEqual(pool.calls[0].values[0], ["session-v1", "mfa-v1"]);
  await assert.rejects(store.inspectKeyUsage({ keyIds: [] }), /between 1 and 32/);
  await assert.rejects(store.inspectKeyUsage({ keyIds: ["session-v1", "session-v1"] }), /unique/);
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
