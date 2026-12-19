import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSessionCookie,
  createOpaqueToken,
  deriveOpaqueTokenDigest,
  equalTokenDigests
} from "../src/opaque-token.mjs";

const keyring = {
  async getKey(keyId) {
    if (keyId === "session-v1") return Buffer.alloc(32, 7);
    if (keyId === "session-v2") return Buffer.alloc(32, 8);
    throw new Error("unknown key version");
  }
};

test("opaque token uses cryptographic random bytes and persists only a keyed digest", async () => {
  const issued = await createOpaqueToken({
    keyId: "session-v1", keyring,
    randomBytesImpl: size => Buffer.alloc(size, 9)
  });
  assert.match(issued.token, /^scc1\.session-v1\.[A-Za-z0-9_-]{43}$/);
  assert.match(issued.digest, /^[a-f0-9]{64}$/);
  assert.equal(issued.token.includes(issued.digest), false);
  const derived = await deriveOpaqueTokenDigest({ token: issued.token, keyring });
  assert.deepEqual(derived, { keyId: "session-v1", digest: issued.digest });
  assert.equal(equalTokenDigests(issued.digest, derived.digest), true);
});

test("opaque token rejects weak keys, invalid key IDs and malformed randomness", async () => {
  await assert.rejects(createOpaqueToken({
    keyId: "session-v1", keyring: { getKey: async () => Buffer.alloc(16) }
  }), /at least 32 bytes/);
  await assert.rejects(createOpaqueToken({ keyId: "../key", keyring }), /keyId/);
  await assert.rejects(createOpaqueToken({
    keyId: "session-v1", keyring, randomBytesImpl: () => Buffer.alloc(31)
  }), /exactly 32 bytes/);
  assert.equal(await deriveOpaqueTokenDigest({ token: "not-a-token", keyring }), null);
});

test("key identifier selects the correct key version for rotation", async () => {
  const v1 = await createOpaqueToken({
    keyId: "session-v1", keyring,
    randomBytesImpl: size => Buffer.alloc(size, 3)
  });
  const v2 = await createOpaqueToken({
    keyId: "session-v2", keyring,
    randomBytesImpl: size => Buffer.alloc(size, 3)
  });
  assert.notEqual(v1.digest, v2.digest);
  assert.equal((await deriveOpaqueTokenDigest({ token: v1.token, keyring })).digest, v1.digest);
  assert.equal((await deriveOpaqueTokenDigest({ token: v2.token, keyring })).digest, v2.digest);
});

test("digest comparison validates fixed-size hex and uses equality semantics", async () => {
  const issued = await createOpaqueToken({
    keyId: "session-v1", keyring,
    randomBytesImpl: size => Buffer.alloc(size, 5)
  });
  assert.equal(equalTokenDigests(issued.digest, issued.digest), true);
  assert.equal(equalTokenDigests(issued.digest, "z".repeat(64)), false);
  assert.equal(equalTokenDigests(issued.digest, "a".repeat(63)), false);
});

test("session cookie is host-only, secure, HttpOnly and SameSite=Lax", async () => {
  const issued = await createOpaqueToken({
    keyId: "session-v1", keyring,
    randomBytesImpl: size => Buffer.alloc(size, 4)
  });
  const cookie = buildSessionCookie(issued.token, { maxAgeSeconds: 900 });
  assert.match(cookie, /^__Host-scc_session=/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Max-Age=900/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.equal(cookie.includes("Domain="), false);
  assert.equal(buildSessionCookie(undefined, { clear: true }), "__Host-scc_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax");
});

test("cookie builder rejects malformed tokens and unsafe max age", () => {
  assert.throws(() => buildSessionCookie("bad"), /valid SCC opaque token/);
  assert.throws(() => buildSessionCookie("scc1.session-v1." + "a".repeat(43), {
    maxAgeSeconds: 31_536_001
  }), /maxAgeSeconds/);
});
