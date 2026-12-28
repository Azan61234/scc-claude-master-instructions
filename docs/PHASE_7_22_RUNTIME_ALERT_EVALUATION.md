# Phase 7.22 — Bounded Runtime Alert Evaluation

## Implemented

- Added a pure evaluator for deployment-supplied threshold rules against the fixed SCC runtime metric snapshot.
- Supports only the existing allowlisted counter and gauge names; arbitrary metrics and dynamic labels are rejected.
- Validates rule IDs, uniqueness, severity, comparison operator and non-negative safe-integer thresholds.
- Returns immutable per-rule decisions and an aggregate `ok`, `warning` or `critical` status. Critical firing rules take precedence.
- Added unit coverage for counter/gauge thresholds, exact boundary semantics, aggregate severity, immutable output and malformed input.

## Operator guidance

- Define thresholds only after observing the target deployment and establishing a measured baseline. Values in examples or tests are not production recommendations.
- Prefer gauges for instantaneous backlog/lease/worker conditions. Counter thresholds in this evaluator are absolute process-lifetime totals; use a monitoring backend's rate/increase functions for windowed alerting.
- Keep alert rule IDs stable and low-cardinality. Do not attach tenant IDs, project IDs, task IDs, credentials, prompts or payloads.
- Treat missing/invalid snapshot values and invalid rule configuration as evaluation errors; do not silently convert them to zero or healthy status.
- Route notifications, deduplication, inhibition, escalation, on-call delivery and alert persistence through an approved monitoring platform.

## Boundaries

This helper does not collect metrics, persist alert state, calculate time windows, evaluate SLO burn rates, send notifications, or choose production thresholds. It does not establish a measured SLO baseline or production monitoring identity. Those remain deployment-specific work and require an approved monitoring integration and operational review.

## Verification

Run `npm test` in `runtime/`. This phase adds deterministic unit tests and does not authorize production deployment or alert delivery.
