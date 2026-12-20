import test from "node:test";
import assert from "node:assert/strict";
import { createSccServiceBearerGuard } from "../src/scc-service-bearer-guard.mjs";

function fixture() {
  const calls = [];
  const serviceIdentityService = {
    async authenticate({ credential }) {
      calls.push(["authenticate", credential]);
      if (credential !== "scc1.worker-v1." + "a".repeat(43)) return null;
      return {
        subject: "worker-1", tenantId: "tenant-a", projectId: "project-a",
        scopes: ["memory:read"], isServiceIdentity: true
      };
    },
    authorize(input) {
      calls.push(["authorize", input]);
      return input.identity.tenantId === input.tenantId &&
        input.identity.projectId === input.projectId &&
        input.identity.scopes.includes(input.scope);
    }
  };
  return {
    guard: createSccServiceBearerGuard({ serviceIdentityService }),
    calls
  };
}

test("service bearer guard authenticates exact project and required scope", async () => {
  const f = fixture();
  const identity = await f.guard.authenticateRequest({
    authorization: "Bearer scc1.worker-v1." + "a".repeat(43),
    tenantId: "tenant-a", projectId: "project-a", requiredScope: "memory:read"
  });
  assert.equal(identity.subject, "worker-1");
  assert.equal(f.calls[0][0], "authenticate");
  assert.equal(f.calls[1][0], "authorize");
});

test("service bearer guard rejects missing, malformed and wrong-scheme credentials", async () => {
  const f = fixture();
  for (const authorization of [
    undefined, "", "Basic abc", "Bearer", "Bearer token",
    "Bearer scc1.worker-v1.short", "Bearer scc1.worker-v1." + "a".repeat(43) + " extra"
  ]) {
    assert.equal(await f.guard.authenticateRequest({
      authorization, tenantId: "tenant-a", projectId: "project-a",
      requiredScope: "memory:read"
    }), null);
  }
  assert.equal(f.calls.length, 0, "malformed tokens must be rejected before credential lookup");
});

test("service bearer guard rejects tenant, project and scope mismatches", async () => {
  const f = fixture();
  const authorization = "Bearer scc1.worker-v1." + "a".repeat(43);
  assert.equal(await f.guard.authenticateRequest({
    authorization, tenantId: "tenant-b", projectId: "project-a", requiredScope: "memory:read"
  }), null);
  assert.equal(await f.guard.authenticateRequest({
    authorization, tenantId: "tenant-a", projectId: "project-b", requiredScope: "memory:read"
  }), null);
  assert.equal(await f.guard.authenticateRequest({
    authorization, tenantId: "tenant-a", projectId: "project-a", requiredScope: "memory:write"
  }), null);
});

test("service bearer guard fails closed on service authentication errors and invalid scope input", async () => {
  const f = fixture();
  assert.equal(await f.guard.authenticateRequest({
    authorization: "Bearer scc1.worker-v1." + "a".repeat(43),
    tenantId: "tenant-a", projectId: "project-a", requiredScope: ""
  }), null);
  assert.throws(() => createSccServiceBearerGuard(), /serviceIdentityService/);
});
