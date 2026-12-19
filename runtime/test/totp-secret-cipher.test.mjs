import test from "node:test";
import assert from "node:assert/strict";
import { createTotpSecretCipher } from "../src/totp-secret-cipher.mjs";

const keyring = {
  async getKey(id) {
    if (id === "mfa-v1") return Buffer.alloc(32, 1);
    if (id === "mfa-v2") return Buffer.alloc(32, 2);
    throw new Error("unknown MFA key");
  }
};

test("TOTP seed encryption round-trips with principal/factor-bound authenticated data", async () => {
  const cipher = createTotpSecretCipher({
    keyring, activeKeyId: "mfa-v2",
    randomBytesImpl: size => Buffer.alloc(size, 9)
  });
  const encrypted = await cipher.encrypt({
    principalId: "human-1", factorId: "totp-1", secret: "JBSWY3DPEHPK3PXP"
  });
  assert.equal(encrypted.keyId, "mfa-v2");
  assert.equal(Buffer.isBuffer(encrypted.ciphertext), true);
  assert.equal(encrypted.ciphertext.includes(Buffer.from("JBSWY3DPEHPK3PXP")), false);
  assert.equal(await cipher.decrypt({
    principalId: "human-1", factorId: "totp-1",
    keyId: encrypted.keyId, ciphertext: encrypted.ciphertext
  }), "JBSWY3DPEHPK3PXP");
});

test("TOTP ciphertext cannot be moved to another principal or factor", async () => {
  const cipher = createTotpSecretCipher({ keyring, activeKeyId: "mfa-v1" });
  const encrypted = await cipher.encrypt({
    principalId: "human-1", factorId: "totp-1", secret: "JBSWY3DPEHPK3PXP"
  });
  await assert.rejects(cipher.decrypt({
    principalId: "human-2", factorId: "totp-1",
    keyId: encrypted.keyId, ciphertext: encrypted.ciphertext
  }), /authentication failed/);
  await assert.rejects(cipher.decrypt({
    principalId: "human-1", factorId: "totp-2",
    keyId: encrypted.keyId, ciphertext: encrypted.ciphertext
  }), /authentication failed/);
});

test("TOTP ciphertext tampering is detected", async () => {
  const cipher = createTotpSecretCipher({ keyring, activeKeyId: "mfa-v1" });
  const encrypted = await cipher.encrypt({
    principalId: "human-1", factorId: "totp-1", secret: "JBSWY3DPEHPK3PXP"
  });
  const altered = Buffer.from(encrypted.ciphertext);
  altered[altered.length - 1] ^= 1;
  await assert.rejects(cipher.decrypt({
    principalId: "human-1", factorId: "totp-1",
    keyId: encrypted.keyId, ciphertext: altered
  }), /authentication failed/);
});

test("old MFA encryption key versions remain decryptable during rotation", async () => {
  const oldCipher = createTotpSecretCipher({ keyring, activeKeyId: "mfa-v1" });
  const newCipher = createTotpSecretCipher({ keyring, activeKeyId: "mfa-v2" });
  const old = await oldCipher.encrypt({
    principalId: "human-1", factorId: "totp-1", secret: "JBSWY3DPEHPK3PXP"
  });
  assert.equal(await newCipher.decrypt({
    principalId: "human-1", factorId: "totp-1",
    keyId: old.keyId, ciphertext: old.ciphertext
  }), "JBSWY3DPEHPK3PXP");
});

test("TOTP cipher validates seed, key length, identifiers and ciphertext bounds", async () => {
  const cipher = createTotpSecretCipher({ keyring, activeKeyId: "mfa-v1" });
  await assert.rejects(cipher.encrypt({
    principalId: "human-1", factorId: "totp-1", secret: "short"
  }), /base32/);
  await assert.rejects(cipher.decrypt({
    principalId: "human-1", factorId: "totp-1", keyId: "mfa-v1", ciphertext: Buffer.alloc(12)
  }), /invalid length/);
  const weak = createTotpSecretCipher({
    keyring: { async getKey() { return Buffer.alloc(16); } },
    activeKeyId: "mfa-v1"
  });
  await assert.rejects(weak.encrypt({
    principalId: "human-1", factorId: "totp-1", secret: "JBSWY3DPEHPK3PXP"
  }), /exactly 32 bytes/);
});
