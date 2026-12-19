import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserRequestGuard } from "../src/browser-request-guard.mjs";

const digest = "a".repeat(64);
const keyring = {
  async getKey(keyId) {
    if (keyId === "csrf-v1") return Buffer.alloc(32, 1);
    if (keyId === "csrf-v2") return Buffer.alloc(32, 2);
    throw new Error("unknown CSRF key");
  }
};

function guard(overrides = {}) {
  return createBrowserRequestGuard({
    allowedOrigins: ["https://sapphire-cc.com", "https://app.sapphire-cc.com"],
    keyring,
    activeKeyId: "csrf-v2",
    randomBytesImpl: size => Buffer.alloc(size, 7),
    ...overrides
  });
}

test("CSRF token is bound to session digest and exact allowed origin", async () => {
  const protection = guard();
  const token = await protection.issueCsrfToken({ sessionDigest: digest });
  assert.equal(await protection.verifyRequest({
    method: "POST", origin: "https://sapphire-cc.com",
    csrfToken: token, sessionDigest: digest
  }), true);
  assert.equal(await protection.verifyRequest({
    method: "POST", origin: "https://sapphire-cc.com",
    csrfToken: token, sessionDigest: "b".repeat(64)
  }), false);
  assert.equal(await protection.verifyRequest({
    method: "POST", origin: "https://evil.example",
    csrfToken: token, sessionDigest: digest
  }), false);
});

test("unsafe browser methods require exact Origin and synchronizer token", async () => {
  const protection = guard();
  const token = await protection.issueCsrfToken({ sessionDigest: digest });
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal(await protection.verifyRequest({
      method, origin: "https://sapphire-cc.com",
      csrfToken: token, sessionDigest: digest
    }), true);
    assert.equal(await protection.verifyRequest({
      method, origin: null, csrfToken: token, sessionDigest: digest
    }), false);
    assert.equal(await protection.verifyRequest({
      method, origin: "https://sapphire-cc.com", sessionDigest: digest
    }), false);
  }
});

test("safe methods do not require CSRF tokens", async () => {
  const protection = guard();
  for (const method of ["GET", "HEAD", "OPTIONS"]) {
    assert.equal(await protection.verifyRequest({ method }), true);
  }
});

test("CSRF tokens support key rotation and reject tampering", async () => {
  const old = guard({ activeKeyId: "csrf-v1" });
  const token = await old.issueCsrfToken({ sessionDigest: digest });
  const current = guard({ activeKeyId: "csrf-v2" });
  assert.equal(await current.verifyRequest({
    method: "POST", origin: "https://app.sapphire-cc.com",
    csrfToken: token, sessionDigest: digest
  }), true);
  const tampered = token.slice(0, -1) + (token.endsWith("0") ? "1" : "0");
  assert.equal(await current.verifyRequest({
    method: "POST", origin: "https://sapphire-cc.com",
    csrfToken: tampered, sessionDigest: digest
  }), false);
});

test("CSRF guard validates origin allowlist, session digest and key material", async () => {
  assert.throws(() => createBrowserRequestGuard({
    allowedOrigins: ["https://sapphire-cc.com/path"], keyring, activeKeyId: "csrf-v1"
  }), /exact HTTPS origins/);
  assert.throws(() => createBrowserRequestGuard({
    allowedOrigins: ["http://example.com"], keyring, activeKeyId: "csrf-v1"
  }), /exact HTTPS origins/);
  assert.throws(() => createBrowserRequestGuard({
    allowedOrigins: ["https://sapphire-cc.com"], keyring, activeKeyId: "bad/key"
  }), /activeKeyId/);
  const protection = guard();
  await assert.rejects(protection.issueCsrfToken({ sessionDigest: "bad" }), /sessionDigest/);
  assert.equal(await protection.verifyRequest({
    method: "POST", origin: "https://sapphire-cc.com",
    csrfToken: "malformed", sessionDigest: digest
  }), false);
});
