# Phase 7.23 — Monitoring Readiness Evidence Contract

## Implemented

- Added a deterministic readiness evaluator for six deployment-owned controls: monitoring identity, TLS transport, alert delivery, measured SLO baseline, incident runbook and access review.
- A control passes only when its evidence is marked `verified`, has a non-empty evidence reference and includes a valid UTC ISO-8601 review timestamp.
- Missing, pending or incomplete evidence is reported as `not_ready`; the evaluator never infers readiness from configuration intent.
- Added unit tests for complete evidence, missing/pending evidence, malformed containers and invalid review timestamps.

## Evidence required before an environment can be reviewed

| Control | Minimum evidence to attach |
| --- | --- |
| Monitoring identity | Named service identity, least-privilege scope, owner, rotation/revocation procedure and successful authenticated-scrape test. |
| TLS transport | Public endpoint certificate validation, trusted proxy boundary and proof that credentials cannot traverse an untrusted hop. |
| Alert delivery | End-to-end test alert, destination ownership, deduplication/escalation behavior and failure handling. |
| SLO baseline | Named service indicators, data source, measurement window, sample period, observed baseline and approved target/guardrail. |
| Incident runbook | Trigger, severity, owner/on-call route, diagnosis steps, containment, recovery, communications and post-incident review. |
| Access review | Reviewed dashboard/metrics access, retained evidence of approver and review date, and documented remediation of excess access. |

## SLO and alert policy

Do not choose production thresholds from unit tests or generic examples. Establish a representative observation period first. Define availability and latency indicators from actual request/worker outcomes, then record the source, denominator, exclusions, measurement window and target. Current fixed runtime counters/gauges do not by themselves provide request latency distributions or a reliable time-windowed error-budget calculation. Add suitable histograms or externally measured indicators before claiming latency SLOs or burn-rate alerts.

## Boundaries

This module is a pure evidence evaluator. It does not connect to a monitoring vendor, authenticate a scrape, validate certificates, send notifications, query production telemetry, approve SLO targets or establish operational readiness by itself. `ready_for_review` means only that all six evidence records are present and structurally valid; an authorized human must still review the evidence and approve the deployment.

## Verification

Run `npm test` in `runtime/`. This phase makes no production configuration changes and does not authorize deployment.
