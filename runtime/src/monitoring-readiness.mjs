const REQUIRED_EVIDENCE = Object.freeze([
  "monitoring_identity",
  "tls_transport",
  "alert_delivery",
  "slo_baseline",
  "incident_runbook",
  "access_review"
]);

/**
 * Evaluate whether deployment-owned monitoring controls have reviewable evidence.
 * This is a readiness contract only; it does not configure or probe infrastructure.
 */
export function evaluateMonitoringReadiness({ evidence } = {}) {
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) {
    throw new TypeError("evidence must be an object");
  }

  const checks = REQUIRED_EVIDENCE.map((control) => {
    const item = evidence[control];
    const valid = item && typeof item === "object" && !Array.isArray(item) &&
      item.status === "verified" &&
      typeof item.evidenceRef === "string" && item.evidenceRef.trim().length > 0 &&
      typeof item.reviewedAt === "string" &&
      /^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?Z$/.test(item.reviewedAt) &&
      Number.isFinite(Date.parse(item.reviewedAt));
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

export const MONITORING_READINESS_CONTROLS = REQUIRED_EVIDENCE;
