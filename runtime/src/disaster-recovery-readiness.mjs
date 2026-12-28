const REQUIRED_EVIDENCE = Object.freeze([
  "backup_policy",
  "backup_encryption",
  "backup_isolation",
  "restore_test",
  "rpo_validation",
  "rto_validation",
  "failover_validation",
  "retention_review"
]);

const OUTCOME_CONTROLS = new Set(["restore_test", "failover_validation"]);
const OBJECTIVE_CONTROLS = new Set(["rpo_validation", "rto_validation"]);

/**
 * Evaluate deployment-owned backup and disaster-recovery evidence.
 * This contract does not run backups, restore data, or test failover.
 */
export function evaluateDisasterRecoveryReadiness({ evidence } = {}) {
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) {
    throw new TypeError("evidence must be an object");
  }

  const checks = REQUIRED_EVIDENCE.map((control) => {
    const item = evidence[control];
    let valid = item && typeof item === "object" && !Array.isArray(item) &&
      item.status === "verified" &&
      typeof item.evidenceRef === "string" && item.evidenceRef.trim().length > 0 &&
      typeof item.reviewedAt === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(item.reviewedAt) &&
      Number.isFinite(Date.parse(item.reviewedAt));

    if (valid && OUTCOME_CONTROLS.has(control)) {
      valid = item.outcome === "passed";
    }

    if (valid && OBJECTIVE_CONTROLS.has(control)) {
      valid = Number.isSafeInteger(item.measuredSeconds) && item.measuredSeconds >= 0 &&
        Number.isSafeInteger(item.targetSeconds) && item.targetSeconds >= 0 &&
        item.measuredSeconds <= item.targetSeconds;
    }

    return Object.freeze({
      control,
      status: valid ? "verified" : "missing_or_unverified"
    });
  });

  const missing = checks.filter((item) => item.status !== "verified").map((item) => item.control);
  return Object.freeze({
    status: missing.length === 0 ? "ready_for_review" : "not_ready",
    checks: Object.freeze(checks),
    missing: Object.freeze(missing)
  });
}

export const DISASTER_RECOVERY_READINESS_CONTROLS = REQUIRED_EVIDENCE;
