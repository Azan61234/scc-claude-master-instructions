import test from "node:test";
import assert from "node:assert/strict";
import {
  createAuthenticatedMemoryService
} from "../src/authenticated-memory-service.mjs";
import { createInMemoryMemoryStore } from "../src/memory-service.mjs";
import { createIdentityAuthorizationService } from "../src/identity-authorization.mjs";

function record(overrides = {}) {
  return {
    key: "project.summary",
    value: "Trusted project data",
    classification: "project",
    source: { type: "decision", ref: "decision:1" },
    ...overrides
  };
}

test("authenticated memory overwrites caller-supplied tenant and project scope", async () => {
  const calls = [];
  const service = createAuthenticatedMemoryService({
    store: createInMemoryMemoryStore(),
    identityService: {
      async authorize(input) {
        calls.push(input);
        return input.tenantId === "tenant-trusted" &&
          input.projectId === "project-trusted" &&
          ["memory:read", "memory:write"].includes(input.permission);
      }
    },
    getAuthenticatedContext: async () => ({
      identity: { subject: "trusted-user" },
      tenantId: "tenant-trusted",
      projectId: "project-trusted"
    })
  });
  const saved = await service.remember(record({
    tenantId: "tenant-attacker",
    projectId: "project-attacker"
  }));
  assert.equal(saved.tenantId, "tenant-trusted");
  assert.equal(saved.projectId, "project-trusted");
  const rows = await service.retrieve({
    tenantId: "tenant-attacker",
    projectId: "project-attacker"
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tenantId, "tenant-trusted");
  assert.deepEqual(calls.map(call => call.permission), ["memory:write", "memory:read"]);
});

test("authenticated memory fails closed without trusted request context", async () => {
  const service = createAuthenticatedMemoryService({
    store: createInMemoryMemoryStore(),
    identityService: { async authorize() { return true; } },
    getAuthenticatedContext: async () => { throw new Error("no request context"); }
  });
  await assert.rejects(() => service.retrieve(), error => error.code === "UNAUTHENTICATED");
});

test("authenticated memory denies missing permissions and authorization failures", async () => {
  const service = createAuthenticatedMemoryService({
    store: createInMemoryMemoryStore(),
    identityService: { async authorize() { throw new Error("membership backend unavailable"); } },
    getAuthenticatedContext: async () => ({
      identity: {}, tenantId: "tenant-a", projectId: "project-a"
    })
  });
  await assert.rejects(() => service.remember(record()), error => error.code === "FORBIDDEN");
});

test("authenticated memory revalidates live identity and membership on every operation", async () => {
  let session = {
    subject: "user-a", sessionId: "session-a",
    expiresAt: 2_000_000, revoked: false
  };
  const membership = {
    tenantId: "tenant-a", projectId: "project-a",
    active: true, permissions: ["memory:read", "memory:write"]
  };
  const identityService = createIdentityAuthorizationService({
    verifyCredential: async () => session,
    resolveMembership: async () => membership,
    now: () => 1_000_000
  });
  const identity = await identityService.authenticate({ credential: "trusted-token" });
  const service = createAuthenticatedMemoryService({
    store: createInMemoryMemoryStore(),
    identityService,
    getAuthenticatedContext: async () => ({
      identity, tenantId: "tenant-a", projectId: "project-a"
    })
  });
  await service.remember(record());
  session = { ...session, revoked: true };
  await assert.rejects(() => service.retrieve(), error => error.code === "FORBIDDEN");
});

test("authenticated memory requires identity and scope dependencies", () => {
  assert.throws(() => createAuthenticatedMemoryService(), /identityService/);
  assert.throws(() => createAuthenticatedMemoryService({
    identityService: { authorize() {} }
  }), /getAuthenticatedContext/);
});
