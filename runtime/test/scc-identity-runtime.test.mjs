import test from "node:test";
import assert from "node:assert/strict";
import { createSccIdentityRuntime } from "../src/scc-identity-runtime.mjs";
import { createOpaqueToken } from "../src/opaque-token.mjs";

function fixture({ keyId = "session-v2", principalActive = true } = {}) {
  const sessions = new Map();
  let randomCounter = 0;
  const keyring = {
    async getKey(id) {
      if (id === "session-v1") return Buffer.alloc(32, 1);
      if (id === "session-v2") return Buffer.alloc(32, 2);
      throw new Error("unknown key id");
    }
  };
  const store = {
    async createSession(input) {
      if (!principalActive || input.principalId !== "human-1") return null;
      sessions.set(input.sessionHash, {
        sessionHash: input.sessionHash, sessionId: input.sessionHash,
        keyId: input.keyId, principalId: input.principalId,
        expiresAt: input.expiresAt, lastSeenAt: new Date(1_000_000), revokedAt: null
      });
      return { principalId: input.principalId };
    },
    async findActiveSession({ sessionHash, keyId, now, idleTimeoutMs }) {
      const session = sessions.get(sessionHash);
      const at = new Date(now).getTime();
      if (!session || session.keyId !== keyId || session.revokedAt ||
          new Date(session.expiresAt).getTime() <= at ||
          new Date(session.lastSeenAt).getTime() <= at - idleTimeoutMs) return null;
      session.lastSeenAt = new Date(at);
      return session;
    },
    async revokeSession({ sessionHash, keyId, revokedAt }) {
      const session = sessions.get(sessionHash);
      if (!session || session.keyId !== keyId || session.revokedAt) return false;
      session.revokedAt = revokedAt;
      return true;
    },
    async revokeAllSessions({ principalId, revokedAt }) {
      let count = 0;
      for (const session of sessions.values()) {
        if (session.principalId === principalId && !session.revokedAt) {
          session.revokedAt = revokedAt;
          count += 1;
        }
      }
      return count;
    },
    async resolveMembership({ subject, tenantId, projectId }) {
      return {
        tenantId, projectId, active: subject === "human-1",
        permissions: ["memory:read"]
      };
    }
  };
  const runtime = createSccIdentityRuntime({
    store, keyring, sessionKeyId: keyId, sessionTtlMs: 60_000, idleTimeoutMs: 60_000,
    now: () => 1_000_000,
    randomBytesImpl: size => Buffer.alloc(size, ++randomCounter)
  });
  return { runtime, store, sessions, keyring };
}

test("SCC runtime issues opaque sessions and authenticates through PostgreSQL verifier lookup", async () => {
  const f = fixture();
  const issued = await f.runtime.issueSession({ principalId: "human-1" });
  assert.match(issued.credential, /^scc1\.session-v2\./);
  assert.match(issued.cookie, /HttpOnly; Secure; SameSite=Lax/);
  const [stored] = [...f.sessions.values()];
  assert.equal(stored.principalId, "human-1");
  assert.equal(stored.sessionHash.length, 64);
  assert.equal(JSON.stringify(stored).includes(issued.credential), false);

  const identity = await f.runtime.authenticate({ credential: issued.credential });
  assert.equal(identity.subject, "human-1");
  assert.equal(await f.runtime.authorize({
    identity, permission: "memory:read", tenantId: "tenant-a", projectId: "project-a"
  }), true);
  assert.equal(await f.runtime.authorize({
    identity, permission: "memory:write", tenantId: "tenant-a", projectId: "project-a"
  }), false);
});

test("session revocation immediately invalidates an authenticated identity", async () => {
  const f = fixture();
  const issued = await f.runtime.issueSession({ principalId: "human-1" });
  const identity = await f.runtime.authenticate({ credential: issued.credential });
  assert.equal(await f.runtime.revokeSession({ credential: issued.credential }), true);
  assert.equal(await f.runtime.authenticate({ credential: issued.credential }), null);
  assert.equal(await f.runtime.authorize({
    identity, permission: "memory:read", tenantId: "tenant-a", projectId: "project-a"
  }), false);
});

test("session runtime accepts a previous key version during key rotation", async () => {
  const f = fixture({ keyId: "session-v2" });
  const oldToken = await createOpaqueToken({
    keyId: "session-v1", keyring: f.keyring,
    randomBytesImpl: size => Buffer.alloc(size, 44)
  });
  await f.store.createSession({
    sessionHash: oldToken.digest, keyId: oldToken.keyId,
    principalId: "human-1", expiresAt: new Date(1_060_000), lastSeenAt: new Date(1_000_000)
  });
  const identity = await f.runtime.authenticate({ credential: oldToken.token });
  assert.equal(identity.subject, "human-1");
  assert.equal(await f.runtime.revokeSession({ credential: oldToken.token }), true);
  assert.equal(await f.runtime.authenticate({ credential: oldToken.token }), null);
});

test("idle timeout rejects an inactive session before absolute expiry", async () => {
  const f = fixture();
  const issued = await f.runtime.issueSession({ principalId: "human-1" });
  const stored = [...f.sessions.values()][0];
  stored.lastSeenAt = new Date(900_000);
  assert.equal(await f.runtime.authenticate({ credential: issued.credential }), null);
});

test("runtime refuses to issue a session for an inactive or unknown principal", async () => {
  const f = fixture({ principalActive: false });
  assert.equal(await f.runtime.issueSession({ principalId: "human-1" }), null);
});

test("runtime validates dependencies, key identifier and session TTL", () => {
  assert.throws(() => createSccIdentityRuntime(), /store/);
  const f = fixture();
  assert.throws(() => createSccIdentityRuntime({
    store: f.store, keyring: f.keyring, sessionKeyId: "bad/key"
  }), /sessionKeyId/);
  assert.throws(() => createSccIdentityRuntime({
    store: f.store, keyring: f.keyring, sessionKeyId: "session-v2", sessionTtlMs: 1
  }), /sessionTtlMs/);
  assert.throws(() => createSccIdentityRuntime({
    store: f.store, keyring: f.keyring, sessionKeyId: "session-v2",
    sessionTtlMs: 60_000, idleTimeoutMs: 120_000
  }), /idleTimeoutMs/);
});
