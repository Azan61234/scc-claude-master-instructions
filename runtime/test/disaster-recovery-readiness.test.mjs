import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateDisasterRecoveryReadiness,
  DISASTER_RECOVERY_READINESS_CONTROLS
} from "../src/disaster-recovery-readiness.mjs";

function completeEvidence() {
  return Object.fromEntries(DISASTER_RECOVERY_READINESS_CONTROLS.map((control) => {
    const item = {
      status: "verified",
      evidenceRef: "change-control/disaster-recovery/" + control,
      reviewedAt: "2026-12-28T12:00:00Z"
    };
    if (control === "restore_test" || control === "failover_validation") {
      item.outcome = "passed";
    }
    if (control === "rpo_validation" || control === "rto_validation") {
      item.measuredSeconds = 120;
      item.targetSeconds = 300;
    }
    return [control, item];
  }));
}

test("disaster recovery readiness requires verified evidence for every control", () => {
  const result = evaluateDisasterRecoveryReadiness({ evidence: completeEvidence() });
  assert.equal(result.status, "ready_for_review");
  assert.deepEqual(result.missing, []);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.checks), true);
  assert.equal(Object.isFrozen(result.checks[0]), true);
});

test("missing, pending and incomplete evidence fail closed", () => {
  const evidence = completeEvidence();
  delete evidence.backup_isolation;
  evidence.retention_review.status = "pending";
  evidence.backup_encryption.evidenceRef = " ";
  const result = evaluateDisasterRecoveryReadiness({ evidence });
  assert.equal(result.status, "not_ready");
  assert.deepEqual(result.missing, [
    "backup_encryption",
    "backup_isolation",
    "retention_review"
  ]);
});

test("restore and failover controls require a passed outcome", () => {
  const evidence = completeEvidence();
  evidence.restore_test.outcome = "failed";
  evidence.failover_validation.outcome = "pending";
  const result = evaluateDisasterRecoveryReadiness({ evidence });
  assert.deepEqual(result.missing, ["restore_test", "failover_validation"]);
});

test("RPO and RTO evidence must be measured and meet approved targets", () => {
  const evidence = completeEvidence();
  evidence.rpo_validation.measuredSeconds = 301;
  evidence.rto_validation.targetSeconds = "300";
  const result = evaluateDisasterRecoveryReadiness({ evidence });
  assert.deepEqual(result.missing, ["rpo_validation", "rto_validation"]);
});

test("invalid evidence containers and timestamps are rejected or fail closed", () => {
  assert.throws(() => evaluateDisasterRecoveryReadiness(), /evidence must be an object/);
  assert.throws(() => evaluateDisasterRecoveryReadiness({ evidence: [] }), /evidence must be an object/);
  const evidence = completeEvidence();
  evidence.backup_policy.reviewedAt = "yesterday";
  assert.equal(
    evaluateDisasterRecoveryReadiness({ evidence }).missing.includes("backup_policy"),
    true
  );
});
