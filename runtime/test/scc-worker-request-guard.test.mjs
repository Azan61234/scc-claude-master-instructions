import test from "node:test";
import assert from "node:assert/strict";
import { createSccWorkerRequestGuard } from "../src/scc-worker-request-guard.mjs";
const authorization = "Bearer scc1.worker-v1." + "a".repeat(43);
function request(headers = {}, body = {}) {
  return { headers: new Headers({ authorization, ...headers }), body };
}
test("worker request guard derives scope from trusted task routing, not request body", async () => {
  const calls = [];
  const guard = createSccWorkerRequestGuard({
    serviceBearerGuard: { async authenticateRequest(input) {
      calls.push(input); return { subject: "worker-1", scopes: ["jobs:execute"] };
    } },
    async resolveTrustedTaskContext(req) {
      assert.equal(req.body.tenantId, "attacker-tenant");
      return { tenantId: "tenant-a", projectId: "project-a", requiredScope: "jobs:execute" };
    }
  });
  const result = await guard.authenticateRequest({
    request: request({}, { tenantId: "attacker-tenant", projectId: "attacker-project", scope: "admin" })
  });
  assert.deepEqual(calls, [{ authorization, tenantId: "tenant-a", projectId: "project-a", requiredScope: "jobs:execute" }]);
  assert.equal(result.identity.subject, "worker-1");
  assert.equal(result.tenantId, "tenant-a");
  assert.equal(result.projectId, "project-a");
  assert.equal(result.requiredScope, "jobs:execute");
});
test("worker request guard rejects missing, malformed and ambiguous authorization headers", async () => {
  let resolverCalls = 0;
  const guard = createSccWorkerRequestGuard({
    serviceBearerGuard: { async authenticateRequest() { throw new Error("must not be called"); } },
    async resolveTrustedTaskContext() {
      resolverCalls++; return { tenantId: "t", projectId: "p", requiredScope: "jobs:execute" };
    }
  });
  assert.equal(await guard.authenticateRequest({ request: null }), null);
  assert.equal(await guard.authenticateRequest({ request: { headers: {} } }), null);
  assert.equal(await guard.authenticateRequest({
    request: { headers: { authorization: [authorization, authorization] } }
  }), null);
  assert.equal(resolverCalls, 0);
});
test("worker request guard fails closed on missing task scope or resolver errors", async () => {
  const serviceBearerGuard = { async authenticateRequest() { return { subject: "worker" }; } };
  for (const resolveTrustedTaskContext of [
    async () => ({ tenantId: "t", projectId: "p" }),
    async () => null,
    async () => { throw new Error("private routing details"); }
  ]) {
    const guard = createSccWorkerRequestGuard({ serviceBearerGuard, resolveTrustedTaskContext });
    assert.equal(await guard.authenticateRequest({ request: request() }), null);
  }
});
test("worker request guard rejects invalid configuration", () => {
  assert.throws(() => createSccWorkerRequestGuard(), /serviceBearerGuard/);
  assert.throws(() => createSccWorkerRequestGuard({
    serviceBearerGuard: { authenticateRequest() {} }
  }), /resolveTrustedTaskContext/);
});
