import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateMonitoringReadiness,
  MONITORING_READINESS_CONTROLS
} from "../src/monitoring-readiness.mjs";

function completeEvidence() {
  return Object.fromEntries(MONITORING_READINESS_CONTROLS.map((control) => [
    control,
    {
      status: "verified",
      evidenceRef: "change-control/monitoring/" + control,
      reviewedAt: "2026-12-28T12:00:00Z"
    }
  ]));
}

test("monitoring readiness passes only when every control has verified evidence", () => {
  const result = evaluateMonitoringReadiness({ evidence: completeEvidence() });
  assert.equal(result.status, "ready_for_review");
  assert.deepEqual(result.missing, []);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.checks), true);
  assert.equal(Object.isFrozen(result.checks[0]), true);
});

test("missing, pending and incomplete evidence fail closed", () => {
  const evidence = completeEvidence();
  delete evidence.alert_delivery;
  evidence.slo_baseline = { status: "pending", evidenceRef: "draft", reviewedAt: "2026-12-28T12:00:00Z" };
  evidence.access_review = { status: "verified", evidenceRef: "   ", reviewedAt: "2026-12-28T12:00:00Z" };
  const result = evaluateMonitoringReadiness({ evidence });
  assert.equal(result.status, "not_ready");
  assert.deepEqual(result.missing, ["alert_delivery", "slo_baseline", "access_review"]);
});

test("invalid evidence container is rejected", () => {
  assert.throws(() => evaluateMonitoringReadiness(), /evidence must be an object/);
  assert.throws(() => evaluateMonitoringReadiness({ evidence: [] }), /evidence must be an object/);
});

test("review timestamps must be UTC ISO timestamps", () => {
  const evidence = completeEvidence();
  evidence.monitoring_identity.reviewedAt = "yesterday";
  assert.equal(
    evaluateMonitoringReadiness({ evidence }).missing.includes("monitoring_identity"),
    true
  );
});
