import test from "node:test";
import assert from "node:assert/strict";
import { createSccServiceIdentityService } from "../src/scc-service-identity-service.mjs";

function fixture() {
  const credentials = new Map();
  let random = 0;
  const store = {
    async createServiceIdentity(input) {
      return {
        principalId: input.principalId, tenantId: input.tenantId,
        projectId: input.projectId, displayName: input.displayName
      };
    },
    async createServiceCredential(input) {
      if (input.rotatedFrom) {
        const old = credentials.get(input.rotatedFrom);
        if (!old || old.revoked) return null;
        old.revoked = true;
      }
      credentials.set(input.credentialHash, {
        ...input, revoked: false,
        tenantId: "tenant-a", projectId: "project-a"
      });
      return {
        principalId: input.principalId, tenantId: "tenant-a",
        projectId: "project-a", scopes: input.scopes, expiresAt: input.expiresAt
      };
    },
    async findActiveServiceCredential({ credentialHash, keyId, now }) {
      const value = credentials.get(credentialHash);
      if (!value || value.keyId !== keyId || value.revoked ||
          value.expiresAt <= now) return null;
      return {
        principalId: value.principalId, tenantId: value.tenantId,
        projectId: value.projectId, scopes: value.scopes, expiresAt: value.expiresAt
      };
    },
    async touchServiceCredential({ credentialHash }) {
      return credentials.has(credentialHash) && !credentials.get(credentialHash).revoked;
    },
    async revokeServiceCredential({ credentialHash, keyId }) {
      const value = credentials.get(credentialHash);
      if (!value || value.keyId !== keyId || value.revoked) return false;
      value.revoked = true;
      return true;
    },
    async disableServiceIdentity() { return true; }
  };
  const keyring = { async getKey() { return Buffer.alloc(32, 4); } };
  const service = createSccServiceIdentityService({
    store, keyring, credentialKeyId: "worker-v1",
    now: () => 1_700_000_000_000,
    randomBytesImpl: size => Buffer.alloc(size, ++random)
  });
  return { service, store, credentials };
}

test("service identity creation delegates to scoped PostgreSQL authorization", async () => {
  const f = fixture();
  const identity = await f.service.createIdentity({
    principalId: "worker-1", tenantId: "tenant-a", projectId: "project-a",
    displayName: "Memory worker", createdBy: "human-admin"
  });
  assert.deepEqual(identity, {
    principalId: "worker-1", tenantId: "tenant-a",
    projectId: "project-a", displayName: "Memory worker"
  });
});

test("service credentials store only keyed digests and authenticate with exact scopes", async () => {
  const f = fixture();
  const issued = await f.service.issueCredential({
    principalId: "worker-1", createdBy: "human-admin",
    scopes: ["memory:read", "memory:write"],
    expiresAt: new Date(1_700_000_060_000)
  });
  assert.match(issued.credential, /^scc1\.worker-v1\./);
  assert.equal([...f.credentials.keys()][0].length, 64);
  assert.equal(JSON.stringify([...f.credentials.values()][0]).includes(issued.credential), false);
  const identity = await f.service.authenticate({ credential: issued.credential });
  assert.equal(identity.subject, "worker-1");
  assert.equal(identity.isServiceIdentity, true);
  assert.equal(f.service.authorize({
    identity, scope: "memory:read", tenantId: "tenant-a", projectId: "project-a"
  }), true);
  assert.equal(f.service.authorize({
    identity, scope: "memory:admin", tenantId: "tenant-a", projectId: "project-a"
  }), false);
  assert.equal(f.service.authorize({
    identity, scope: "memory:read", tenantId: "tenant-b", projectId: "project-a"
  }), false);
});

test("service credential rotation atomically replaces the previous verifier", async () => {
  const f = fixture();
  const first = await f.service.issueCredential({
    principalId: "worker-1", createdBy: "human-admin", scopes: ["memory:read"],
    expiresAt: new Date(1_700_000_060_000)
  });
  const rotated = await f.service.rotateCredential({
    principalId: "worker-1", createdBy: "human-admin", scopes: ["memory:read", "memory:write"],
    expiresAt: new Date(1_700_000_060_000), previousCredential: first.credential
  });
  assert.ok(rotated);
  assert.equal(await f.service.authenticate({ credential: first.credential }), null);
  assert.equal((await f.service.authenticate({ credential: rotated.credential })).subject, "worker-1");
});

test("service credential revocation and identity disable fail closed", async () => {
  const f = fixture();
  const issued = await f.service.issueCredential({
    principalId: "worker-1", createdBy: "human-admin", scopes: ["memory:read"],
    expiresAt: new Date(1_700_000_060_000)
  });
  assert.equal(await f.service.revokeCredential({
    credential: issued.credential, revokedBy: "human-admin"
  }), true);
  assert.equal(await f.service.authenticate({ credential: issued.credential }), null);
  assert.equal(await f.service.revokeCredential({
    credential: issued.credential, revokedBy: "human-admin"
  }), false);
  assert.equal(await f.service.disableIdentity({
    principalId: "worker-1", disabledBy: "human-admin"
  }), true);
});

test("service identity service validates store, keyring and credential expiry", async () => {
  assert.throws(() => createSccServiceIdentityService(), /store/);
  const f = fixture();
  assert.throws(() => createSccServiceIdentityService({
    store: f.store, keyring: { getKey() {} }, credentialKeyId: "../bad"
  }), /credentialKeyId/);
  await assert.rejects(f.service.issueCredential({
    principalId: "worker-1", createdBy: "human-admin", scopes: ["memory:read"],
    expiresAt: new Date(1_700_000_000_000)
  }), /next 90 days/);
});
