import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCredentialRotationReadiness } from "../src/credential-rotation-readiness.mjs";

test("rotation is eligible only after issuance moves, identity references reach zero and external review is evidenced", () => {
  const result = evaluateCredentialRotationReadiness({
    retiringKeyIds: ["session-v1", "totp-v1"],
    activeKeyIds: ["session-v2", "totp-v2"],
    usage: [
      { keyId: "session-v1", purpose: "human_session", activeCount: 0 },
      { keyId: "totp-v1", purpose: "mfa_encryption", activeCount: 0 }
    ],
    externalConsumerReview: { completed: true, reference: "change-review-2026-014" }
  });
  assert.equal(result.every(item => item.retirementEligible), true);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result[0].blockers), true);
});

test("rotation remains blocked while a retiring key is active for issuance", () => {
  const [result] = evaluateCredentialRotationReadiness({
    retiringKeyIds: ["session-v1"],
    activeKeyIds: ["session-v1"],
    usage: [],
    externalConsumerReview: { completed: true, reference: "review-1" }
  });
  assert.equal(result.retirementEligible, false);
  assert.deepEqual(result.blockers, ["key is still configured for active issuance"]);
});

test("rotation remains blocked by live references and missing external review evidence", () => {
  const [result] = evaluateCredentialRotationReadiness({
    retiringKeyIds: ["old-v1"],
    activeKeyIds: ["new-v2"],
    usage: [{ keyId: "old-v1", purpose: "human_session", activeCount: 2 }],
    externalConsumerReview: { completed: true, reference: " " }
  });
  assert.equal(result.retirementEligible, false);
  assert.deepEqual(result.blockers, [
    "live identity references remain",
    "external consumer review is not evidenced"
  ]);
});

test("rotation readiness rejects malformed and duplicate key inventories", () => {
  assert.throws(() => evaluateCredentialRotationReadiness({
    retiringKeyIds: [], activeKeyIds: ["new-v2"], usage: []
  }), /between 1 and 32/);
  assert.throws(() => evaluateCredentialRotationReadiness({
    retiringKeyIds: ["old-v1"], activeKeyIds: ["new-v2", "new-v2"], usage: []
  }), /must be unique/);
  assert.throws(() => evaluateCredentialRotationReadiness({
    retiringKeyIds: ["old-v1"], activeKeyIds: ["new-v2"],
    usage: [{ keyId: "other-v1", purpose: "session", activeCount: 0 }]
  }), /out-of-scope/);
});
