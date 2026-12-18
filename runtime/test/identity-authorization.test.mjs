import test from "node:test";
import assert from "node:assert/strict";
import {
  createApprovalAuthorizationAdapter,
  createIdentityAuthorizationService
} from "../src/identity-authorization.mjs";

function fixture(overrides = {}) {
  let session = {
    subject: "user-1", sessionId: "session-1",
    expiresAt: 2_000_000, revoked: false
  };
  let membership = {
    tenantId: "tenant-a", projectId: "project-a",
    active: true, permissions: ["approvals:request", "approvals:decide"]
  };
  const calls = { verify: 0, membership: 0, decisions: [] };
  const service = createIdentityAuthorizationService({
    verifyCredential: async ({ credential }) => {
      calls.verify += 1;
      assert.equal(credential, "opaque-session-token");
      return overrides.verify ? overrides.verify(session) : session;
    },
    resolveMembership: async scope => {
      calls.membership += 1;
      assert.deepEqual(scope, {
        subject: "user-1", tenantId: "tenant-a", projectId: "project-a"
      });
      return overrides.membership ? overrides.membership(membership) : membership;
    },
    now: () => 1_000_000,
    onDecision: event => calls.decisions.push(event)
  });
  return {
    service, calls,
    setSession(value) { session = value; },
    setMembership(value) { membership = value; }
  };
}

test("identity service requires trusted session and membership resolvers", () => {
  assert.throws(() => createIdentityAuthorizationService(), /verifyCredential/);
  assert.throws(() => createIdentityAuthorizationService({ verifyCredential() {} }), /resolveMembership/);
});

test("authentication returns an opaque identity without exposing credentials", async () => {
  const f = fixture();
  const identity = await f.service.authenticate({ credential: "opaque-session-token" });
  assert.equal(identity.subject, "user-1");
  assert.equal(identity.sessionId, "session-1");
  assert.equal(Object.hasOwn(identity, "credential"), false);
  assert.equal(JSON.stringify(identity).includes("opaque-session-token"), false);
  assert.equal(Object.isFrozen(identity), true);
});

test("invalid, revoked, expired and malformed sessions fail closed", async () => {
  const f = fixture();
  assert.equal(await f.service.authenticate({ credential: "" }), null);
  f.setSession({ subject: "user-1", sessionId: "s", expiresAt: 2_000_000, revoked: true });
  assert.equal(await f.service.authenticate({ credential: "opaque-session-token" }), null);
  f.setSession({ subject: "user-1", sessionId: "s", expiresAt: 999_999 });
  assert.equal(await f.service.authenticate({ credential: "opaque-session-token" }), null);
  f.setSession({ subject: "", sessionId: "s", expiresAt: 2_000_000 });
  assert.equal(await f.service.authenticate({ credential: "opaque-session-token" }), null);
});

test("authorization requires an identity issued by this service", async () => {
  const f = fixture();
  assert.equal(await f.service.authorize({
    identity: { subject: "user-1", sessionId: "session-1" },
    permission: "approvals:request", tenantId: "tenant-a", projectId: "project-a"
  }), false);
  assert.equal(f.calls.membership, 0);
});

test("authorization revalidates the session and live membership for every decision", async () => {
  const f = fixture();
  const identity = await f.service.authenticate({ credential: "opaque-session-token" });
  assert.equal(await f.service.authorize({
    identity, permission: "approvals:request", tenantId: "tenant-a", projectId: "project-a"
  }), true);
  assert.equal(f.calls.verify, 2);
  assert.equal(f.calls.membership, 1);

  f.setMembership({
    tenantId: "tenant-a", projectId: "project-a", active: true,
    permissions: ["approvals:decide"]
  });
  assert.equal(await f.service.authorize({
    identity, permission: "approvals:request", tenantId: "tenant-a", projectId: "project-a"
  }), false);
  assert.equal(f.calls.membership, 2);
});

test("session revocation and membership removal take effect immediately", async () => {
  const f = fixture();
  const identity = await f.service.authenticate({ credential: "opaque-session-token" });
  f.setSession({ subject: "user-1", sessionId: "session-1", expiresAt: 2_000_000, revoked: true });
  assert.equal(await f.service.authorize({
    identity, permission: "approvals:request", tenantId: "tenant-a", projectId: "project-a"
  }), false);
  assert.equal(f.calls.membership, 0);
});

test("cross-tenant, cross-project and missing permission checks are denied", async () => {
  const f = fixture();
  const identity = await f.service.authenticate({ credential: "opaque-session-token" });
  for (const scope of [
    { tenantId: "tenant-b", projectId: "project-a" },
    { tenantId: "tenant-a", projectId: "project-b" },
    { tenantId: "tenant-a", projectId: "project-a", permission: "approvals:consume" }
  ]) {
    assert.equal(await f.service.authorize({
      identity, permission: scope.permission ?? "approvals:request",
      tenantId: scope.tenantId, projectId: scope.projectId
    }), false);
  }
});

test("membership lookup errors fail closed", async () => {
  const f = fixture({ membership: () => { throw new Error("database unavailable"); } });
  const identity = await f.service.authenticate({ credential: "opaque-session-token" });
  assert.equal(await f.service.authorize({
    identity, permission: "approvals:request", tenantId: "tenant-a", projectId: "project-a"
  }), false);
});

test("approval adapter only forwards a matching trusted authenticated identity", async () => {
  const f = fixture();
  const identity = await f.service.authenticate({ credential: "opaque-session-token" });
  const adapter = createApprovalAuthorizationAdapter({
    identityService: f.service,
    getAuthenticatedIdentity: async ({ principalId }) =>
      principalId === "user-1" ? identity : null
  });
  assert.equal(await adapter({
    principalId: "user-1", permission: "approvals:request",
    tenantId: "tenant-a", projectId: "project-a"
  }), true);
  assert.equal(await adapter({
    principalId: "attacker", permission: "approvals:request",
    tenantId: "tenant-a", projectId: "project-a"
  }), false);
});

test("approval adapter fails closed when trusted request context is unavailable", async () => {
  const f = fixture();
  const adapter = createApprovalAuthorizationAdapter({
    identityService: f.service,
    getAuthenticatedIdentity: async () => { throw new Error("no request context"); }
  });
  assert.equal(await adapter({
    principalId: "user-1", permission: "approvals:request",
    tenantId: "tenant-a", projectId: "project-a"
  }), false);
});
