import test from "node:test";
import assert from "node:assert/strict";
import { createSccSecretKeyring } from "../src/scc-secret-keyring.mjs";

test("SCC keyring loads allowlisted canonical base64url secrets and caches key versions", async () => {
  const encoded = Buffer.alloc(32, 7).toString("base64url");
  const calls = [];
  const keyring = createSccSecretKeyring({
    secretProvider: {
      async getRequired(name) {
        calls.push(name);
        return encoded;
      }
    },
    keyMap: { "session-v1": "SCC_SESSION_HMAC_V1" }
  });
  const first = await keyring.getKey("session-v1");
  first.fill(0);
  const second = await keyring.getKey("session-v1");
  assert.deepEqual(second, Buffer.alloc(32, 7));
  assert.deepEqual(calls, ["SCC_SESSION_HMAC_V1"]);
});

test("keyring rejects unknown versions and invalid mappings", async () => {
  const provider = { async getRequired() { return Buffer.alloc(32).toString("base64url"); } };
  assert.throws(() => createSccSecretKeyring({ secretProvider: provider }), /keyMap/);
  assert.throws(() => createSccSecretKeyring({
    secretProvider: provider, keyMap: { "../session": "SCC_SESSION_HMAC_V1" }
  }), /key ID/);
  assert.throws(() => createSccSecretKeyring({
    secretProvider: provider, keyMap: { "session-v1": "bad-name" }
  }), /secret name/);
  assert.throws(() => createSccSecretKeyring({
    secretProvider: provider,
    keyMap: { "session-v1": "SCC_SESSION_HMAC_V1", "session-v2": "SCC_SESSION_HMAC_V1" }
  }), /distinct/);
  const keyring = createSccSecretKeyring({
    secretProvider: provider, keyMap: { "session-v1": "SCC_SESSION_HMAC_V1" }
  });
  await assert.rejects(keyring.getKey("session-v2"), /Unknown SCC key version/);
});

test("keyring rejects weak, malformed and non-canonical secret material", async () => {
  for (const secret of [
    "not base64url!",
    Buffer.alloc(16, 1).toString("base64url"),
    Buffer.alloc(65, 1).toString("base64url"),
    Buffer.alloc(32, 1).toString("base64url") + "="
  ]) {
    const keyring = createSccSecretKeyring({
      secretProvider: { async getRequired() { return secret; } },
      keyMap: { "session-v1": "SCC_SESSION_HMAC_V1" }
    });
    await assert.rejects(keyring.getKey("session-v1"), /base64url|32-64/);
  }
});

test("keyring propagates missing-secret failures without fallback", async () => {
  const keyring = createSccSecretKeyring({
    secretProvider: { async getRequired() { throw new Error("secret unavailable"); } },
    keyMap: { "session-v1": "SCC_SESSION_HMAC_V1" }
  });
  await assert.rejects(keyring.getKey("session-v1"), /secret unavailable/);
});
