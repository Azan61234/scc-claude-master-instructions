import test from "node:test";
import assert from "node:assert/strict";
import { createTotpProvider } from "../src/totp-provider.mjs";

let totp;
let crypto;
try {
  [totp, crypto] = await Promise.all([
    import("otplib"),
    import("@otplib/plugin-crypto-node")
  ]);
  crypto = crypto.crypto;
} catch {
  totp = null;
  crypto = null;
}

test("real otplib provider generates and verifies interoperable TOTP with replay step metadata", {
  skip: !totp || !crypto ? "Install otplib@13.6.0 and @otplib/plugin-crypto-node@13.6.0" : false
}, async () => {
  const provider = createTotpProvider({ totp, crypto });
  const secret = provider.generateSecret();
  assert.ok(secret.length >= 26);
  const epoch = 1_700_000_000;
  const token = await provider.generateCode({ secret, epoch });
  const result = await provider.verifyCode({ secret, token, epoch });
  assert.equal(result.valid, true);
  assert.equal(Number.isSafeInteger(result.timeStep), true);
  assert.match(provider.generateUri({
    issuer: "Sapphire Consulting Corporation",
    label: "identity@example.test",
    secret
  }), /^otpauth:\/\/totp\//);
});
