import { evaluateKeyRetirement } from "./credential-key-retirement.mjs";

const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;

function keyList(value, name) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32) {
    throw new RangeError(name + " must contain between 1 and 32 key IDs");
  }
  const result = value.map((id, index) => {
    if (typeof id !== "string" || !KEY_ID.test(id)) {
      throw new TypeError(name + "[" + index + "] is invalid");
    }
    return id;
  });
  if (new Set(result).size !== result.length) throw new TypeError(name + " must be unique");
  return result;
}

/**
 * Build a fail-closed rotation readiness decision. This is a planning gate,
 * not a secret-manager operation or proof that external consumers are safe.
 */
export function evaluateCredentialRotationReadiness({
  retiringKeyIds,
  activeKeyIds,
  usage,
  externalConsumerReview
} = {}) {
  const retiring = keyList(retiringKeyIds, "retiringKeyIds");
  const active = keyList(activeKeyIds, "activeKeyIds");
  const activeSet = new Set(active);
  const inventory = evaluateKeyRetirement({ keyIds: retiring, usage });

  const reviewComplete = externalConsumerReview?.completed === true &&
    typeof externalConsumerReview.reference === "string" &&
    externalConsumerReview.reference.trim().length > 0 &&
    externalConsumerReview.reference.trim().length <= 256;

  return Object.freeze(inventory.map(item => {
    const blockers = [];
    if (activeSet.has(item.keyId)) blockers.push("key is still configured for active issuance");
    if (item.activeReferences > 0) blockers.push("live identity references remain");
    if (!reviewComplete) blockers.push("external consumer review is not evidenced");
    return Object.freeze({
      keyId: item.keyId,
      activeReferences: item.activeReferences,
      activeForIssuance: activeSet.has(item.keyId),
      externalConsumerReviewComplete: reviewComplete,
      retirementEligible: blockers.length === 0,
      blockers: Object.freeze(blockers)
    });
  }));
}
