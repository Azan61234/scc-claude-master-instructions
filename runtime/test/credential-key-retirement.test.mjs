import test from "node:test";
import assert from "node:assert/strict";
import { evaluateKeyRetirement, assertKeysRetirable } from "../src/credential-key-retirement.mjs";

test("key retirement decision includes zero-use keys and aggregates all purposes", () => {
  const result = evaluateKeyRetirement({
    keyIds: ["session-v1", "mfa-v1", "unused-v1"],
    usage: [
      { keyId: "session-v1", purpose: "human_session", activeCount: 2 },
      { keyId: "session-v1", purpose: "service_credential", activeCount: 1 },
      { keyId: "mfa-v1", purpose: "mfa_encryption", activeCount: 0 }
    ]
  });
  assert.deepEqual(result, [
    { keyId: "session-v1", activeReferences: 3, retirable: false },
    { keyId: "mfa-v1", activeReferences: 0, retirable: true },
    { keyId: "unused-v1", activeReferences: 0, retirable: true }
  ]);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result[0]), true);
});

test("retirement assertion fails closed when any live reference remains", () => {
  assert.throws(() => assertKeysRetirable({
    keyIds: ["old-key"],
    usage: [{ keyId: "old-key", purpose: "human_session", activeCount: 1 }]
  }), /blocked by live identity references/);
});

test("retirement assertion accepts only a complete zero-reference result", () => {
  assert.deepEqual(assertKeysRetirable({
    keyIds: ["old-key", "unused-key"],
    usage: [{ keyId: "old-key", purpose: "human_session", activeCount: 0 }]
  }), [
    { keyId: "old-key", activeReferences: 0, retirable: true },
    { keyId: "unused-key", activeReferences: 0, retirable: true }
  ]);
});

test("aggregated reference counts cannot overflow safe integers", () => {
  assert.throws(() => evaluateKeyRetirement({
    keyIds: ["k1"], usage: [
      { keyId: "k1", purpose: "session", activeCount: Number.MAX_SAFE_INTEGER },
      { keyId: "k1", purpose: "service", activeCount: 1 }
    ]
  }), /exceeds the safe integer range/);
});

test("malformed, duplicate and out-of-scope inventory rows are rejected", () => {
  assert.throws(() => evaluateKeyRetirement({ keyIds: [], usage: [] }), /between 1 and 32/);
  assert.throws(() => evaluateKeyRetirement({ keyIds: ["k1", "k1"], usage: [] }), /unique/);
  assert.throws(() => evaluateKeyRetirement({
    keyIds: ["k1"], usage: [{ keyId: "k2", purpose: "session", activeCount: 0 }]
  }), /invalid or out-of-scope/);
  assert.throws(() => evaluateKeyRetirement({
    keyIds: ["k1"], usage: [{ keyId: "k1", purpose: "session", activeCount: -1 }]
  }), /invalid or out-of-scope/);
  assert.throws(() => evaluateKeyRetirement({
    keyIds: ["k1"], usage: [
      { keyId: "k1", purpose: "session", activeCount: 0 },
      { keyId: "k1", purpose: "session", activeCount: 0 }
    ]
  }), /duplicate/);
});
