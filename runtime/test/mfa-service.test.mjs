import test from "node:test";
import assert from "node:assert/strict";
import { createMfaService } from "../src/mfa-service.mjs";

function fixture() {
  let factor = null;
  let lastStep = null;
  let recovery = [];
  let random = 0;
  const calls = [];
  const store = {
    async createTotpFactor(input) { calls.push(["createFactor", input]); factor = { ...input, verifiedAt: null, lastTotpStep: null }; return true; },
    async findTotpFactor() { return factor; },
    async activateTotpFactor(input) { calls.push(["activate", input]); if (!factor || factor.verifiedAt) return false; factor.verifiedAt = input.verifiedAt; factor.lastTotpStep = input.timeStep; lastStep = input.timeStep; return true; },
    async consumeTotpStep(input) { calls.push(["consumeStep", input]); if (lastStep !== null && input.timeStep <= lastStep) return false; lastStep = input.timeStep; factor.lastTotpStep = input.timeStep; return true; },
    async disableTotpFactor(input) { calls.push(["disable", input]); factor = null; return true; },
    async replaceRecoveryCodes(input) { recovery = input.codes; calls.push(["replaceRecovery", input]); return true; },
    async consumeRecoveryCode(input) { calls.push(["consumeRecovery", input]); const index = recovery.findIndex(x => x.codeHash === input.codeHash && x.keyId === input.keyId); if (index < 0) return false; recovery.splice(index, 1); return true; }
  };
  const totp = {
    generateSecret() { return "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"; },
    generateUri(input) { return "otpauth://totp/" + input.issuer + ":" + input.label + "?secret=" + input.secret; },
    async verifyCode(input) {
      calls.push(["verifyCode", input]);
      return input.token === "123456" ? { valid: true, timeStep: 12345, epoch: 370350, delta: 0 } : { valid: false };
    }
  };
  const secretCipher = {
    async encrypt(input) { calls.push(["encrypt", input]); return { keyId: "mfa-v1", ciphertext: Buffer.alloc(32, 3) }; },
    async decrypt(input) { calls.push(["decrypt", input]); return "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"; }
  };
  const recoveryKeyring = { async getKey() { return Buffer.alloc(32, 8); } };
  const rateLimiter = { async consume() { return { allowed: true }; } };
  const service = createMfaService({
    store, totp, secretCipher, recoveryKeyring, recoveryKeyId: "recovery-v1",
    rateLimiter,
    authorize: async ({ principalId, authContext }) => authContext.subject === principalId,
    requireRecentAuthentication: async ({ principalId, authContext }) => authContext.subject === principalId && authContext.recent === true,
    now: () => 1_700_000_000_000,
    randomBytesImpl: size => Buffer.alloc(size, ++random)
  });
  return { service, store, calls, rateLimiter, get recovery() { return recovery; } };
}

test("MFA enrollment stores only encrypted TOTP seed and returns provisioning URI", async () => {
  const f = fixture();
  const enrollment = await f.service.beginTotpEnrollment({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, email: "user@example.test"
  });
  assert.ok(enrollment.factorId);
  assert.match(enrollment.uri, /^otpauth:\/\/totp\//);
  assert.equal(JSON.stringify(f.calls.find(x => x[0] === "createFactor")[1]).includes("JBSWY"), false);
  assert.equal(f.calls.find(x => x[0] === "createFactor")[1].encryptionKeyId, "mfa-v1");
});

test("MFA enrollment requires a valid TOTP and consumes its time step", async () => {
  const f = fixture();
  const enrollment = await f.service.beginTotpEnrollment({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, email: "user@example.test"
  });
  assert.equal(await f.service.confirmTotpEnrollment({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, factorId: enrollment.factorId, token: "000000"
  }), false);
  assert.equal(await f.service.confirmTotpEnrollment({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, factorId: enrollment.factorId, token: "123456"
  }), true);
  assert.equal(f.calls.some(x => x[0] === "activate"), true);
});

test("MFA verification is replay-safe through atomic time-step consumption", async () => {
  const f = fixture();
  const enrollment = await f.service.beginTotpEnrollment({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, email: "user@example.test"
  });
  await f.service.confirmTotpEnrollment({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, factorId: enrollment.factorId, token: "123456"
  });
  assert.equal(await f.service.verifyTotp({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, factorId: enrollment.factorId, token: "123456"
  }), false, "already-consumed enrollment step must not be accepted again");
  assert.equal(f.calls.some(x => x[0] === "consumeStep"), true);
});

test("recovery codes are shown once, stored as keyed digests and consumed once", async () => {
  const f = fixture();
  const enrollment = await f.service.beginTotpEnrollment({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, email: "user@example.test"
  });
  await f.service.confirmTotpEnrollment({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, factorId: enrollment.factorId, token: "123456"
  });
  const codes = await f.service.generateRecoveryCodes({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, factorId: enrollment.factorId, count: 8
  });
  assert.equal(codes.length, 8);
  assert.equal(f.recovery.length, 8);
  assert.equal(codes.some(code => f.recovery.some(record => record.codeHash === code)), false);
  assert.equal(await f.service.consumeRecoveryCode({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, code: codes[0]
  }), true);
  assert.equal(await f.service.consumeRecoveryCode({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, code: codes[0]
  }), false);
});

test("MFA operations fail closed when the distributed limiter denies or is unavailable", async () => {
  const f = fixture();
  f.rateLimiter.consume = async () => ({ allowed: false });
  assert.equal(await f.service.beginTotpEnrollment({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, email: "user@example.test"
  }), null);
  f.rateLimiter.consume = async () => { throw new Error("Redis unavailable"); };
  assert.equal(await f.service.verifyTotp({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, factorId: "totp-1", token: "123456"
  }), false);
});

test("MFA disable delegates atomic factor, recovery-code and session revocation", async () => {
  const f = fixture();
  const enrollment = await f.service.beginTotpEnrollment({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, email: "user@example.test"
  });
  assert.equal(await f.service.disableTotpFactor({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, factorId: enrollment.factorId
  }), true);
  assert.equal(f.calls.some(x => x[0] === "disable"), true);
});


test("MFA security changes require trusted authorization and recent reauthentication", async () => {
  const f = fixture();
  const denied = { subject: "other-user", recent: true };
  assert.equal(await f.service.beginTotpEnrollment({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, email: "user@example.test", authContext: denied
  }), null);
  assert.equal(await f.service.beginTotpEnrollment({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, email: "user@example.test", authContext: { subject: "human-1", recent: false }
  }), null);
  assert.equal(await f.service.beginTotpEnrollment({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, email: "user@example.test"
  }), null);
  assert.equal(f.calls.some(x => x[0] === "createFactor"), false);
});

test("MFA service refuses to construct without authorization and recent-authentication gates", () => {
  const f = fixture();
  assert.throws(() => createMfaService({
    store: f.store, totp: { generateSecret() {}, generateUri() {}, verifyCode() {} },
    secretCipher: { encrypt() {}, decrypt() {} },
    recoveryKeyring: { getKey() {} }, recoveryKeyId: "recovery-v1",
    rateLimiter: { consume() {} }
  }), /authorization callback/);
});

test("MFA service validates required dependencies and recovery code limits", async () => {
  assert.throws(() => createMfaService(), /store/);
  const f = fixture();
  await assert.rejects(f.service.generateRecoveryCodes({
    principalId: "human-1", authContext: { subject: "human-1", recent: true }, factorId: "totp-1", count: 2
  }), /between 8 and 20/);
});
