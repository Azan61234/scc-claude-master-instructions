import test from "node:test";
import assert from "node:assert/strict";
import { createTotpProvider } from "../src/totp-provider.mjs";

const secret = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
function fixture(overrides = {}) {
  const calls = { generate: [], verify: [], uri: [] };
  const totp = {
    generateSecret: () => secret,
    async generate(options) {
      calls.generate.push(options);
      return "123456";
    },
    async verify(options) {
      calls.verify.push(options);
      return { valid: true, timeStep: 12345, epoch: 370350, delta: 0 };
    },
    generateURI(options) {
      calls.uri.push(options);
      return "otpauth://totp/SCC:user%40example.com?secret=" + options.secret;
    },
    ...overrides
  };
  return { totp, calls, crypto: { async hmac() { return Buffer.alloc(20); } } };
}

test("TOTP provider requires otplib and Node crypto plugin", () => {
  const f = fixture();
  assert.throws(() => createTotpProvider(), /otplib module/);
  assert.throws(() => createTotpProvider({ totp: f.totp }), /Node crypto plugin/);
});

test("TOTP secret generation uses Base32 and enforces a strong secret length", () => {
  const f = fixture();
  const provider = createTotpProvider({ totp: f.totp, crypto: f.crypto });
  assert.equal(provider.generateSecret(), secret);
  const weak = fixture({ generateSecret: () => "JBSWY3DPEHPK3PXP" });
  assert.throws(() => createTotpProvider({
    totp: weak.totp, crypto: weak.crypto
  }).generateSecret(), /invalid Base32/);
});

test("TOTP generation pins SHA-1, six digits and a 30-second period", async () => {
  const f = fixture();
  const provider = createTotpProvider({ totp: f.totp, crypto: f.crypto });
  assert.equal(await provider.generateCode({ secret, epoch: 1_700_000_000 }), "123456");
  assert.equal(f.calls.generate[0].algorithm, "sha1");
  assert.equal(f.calls.generate[0].digits, 6);
  assert.equal(f.calls.generate[0].period, 30);
  assert.equal(f.calls.generate[0].epoch, 1_700_000_000);
});

test("TOTP verification returns a replay-protection time step", async () => {
  const f = fixture();
  const provider = createTotpProvider({ totp: f.totp, crypto: f.crypto });
  const result = await provider.verifyCode({
    secret, token: "123456", afterTimeStep: 12344, epoch: 1_700_000_000
  });
  assert.deepEqual(result, { valid: true, timeStep: 12345, epoch: 370350, delta: 0 });
  assert.deepEqual(f.calls.verify[0].epochTolerance, [30, 0]);
  assert.equal(f.calls.verify[0].afterTimeStep, 12344);
  assert.deepEqual(await provider.verifyCode({ secret, token: "bad" }), { valid: false });
  await assert.rejects(provider.verifyCode({
    secret, token: "123456", afterTimeStep: -1
  }), /afterTimeStep/);
});

test("TOTP URI generation pins issuer, account label and standard parameters", () => {
  const f = fixture();
  const provider = createTotpProvider({ totp: f.totp, crypto: f.crypto });
  const uri = provider.generateUri({ issuer: "SCC", label: "user@example.com", secret });
  assert.match(uri, /^otpauth:\/\/totp\//);
  assert.equal(f.calls.uri[0].issuer, "SCC");
  assert.equal(f.calls.uri[0].label, "user@example.com");
  assert.equal(f.calls.uri[0].digits, 6);
  assert.equal(f.calls.uri[0].period, 30);
});
