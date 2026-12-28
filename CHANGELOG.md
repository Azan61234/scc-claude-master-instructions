# Changelog

## Unreleased — SCC 2.1.0 hybrid orchestration foundation
- Added an evidence-gated backup and disaster-recovery readiness evaluator covering backup controls, restore/failover outcomes, measured RPO/RTO targets and retention review; actual drills remain deployment-owned.
- Added an evidence-gated monitoring readiness evaluator for deployment-owned identity, TLS, alert delivery, SLO baseline, incident runbook and access-review evidence; readiness remains subject to human and environment review.
- Added a bounded runtime alert evaluator for fixed-cardinality metrics with validated rules, immutable decisions and warning/critical aggregation; production thresholds and notification delivery remain deployment-owned.
- Added an evidence-gated credential-rotation readiness evaluator requiring issuance cutover, zero live identity references and external-consumer review.
- Added an identity key-retirement preflight inventory reporting live references by key version and credential purpose; expired, consumed, revoked and disabled references do not block retirement.
- Added a fail-closed key-retirement decision helper that aggregates live references and rejects malformed or out-of-scope inventory results.
- Added configurable human-session idle timeout enforcement with an atomic PostgreSQL check-and-touch query; idle, revoked, expired and inactive-principal sessions fail closed.
- Added a verified, dated Anthropic model catalogue example with runtime override guidance; model IDs must be rechecked before deployment.
- Added a machine-readable logical specialist registry, JSON Schema and dependency-free validation tooling.
- Added hybrid runtime, model routing, memory/context, evaluation, security threat model and phased implementation specifications.
- Added a starter set of specialist definitions as metadata, not claims of active runtime workers.
- Repaired malformed literal newline sequences in the earlier orchestration draft's README, task routing and token policy.
- Clarified the boundary between Claude-native Skills and runtime-enforced model switching, agent execution, memory, budgets and telemetry.
- Added CI validation for the agent registry and tests.
- Added an optional Node.js runtime foundation for deterministic model routing, registry discovery, per-task budget accounting, payload-bound approval checks and safe task planning.
- Added runtime unit tests and expanded CI to execute them. No Anthropic API calls or external actions are performed by this foundation.
- Added an authenticated identity boundary with opaque session contexts, per-decision session and tenant-membership revalidation, fail-closed permission checks and a durable-approval adapter.
- Added unit coverage for expired/revoked sessions, forged identities, cross-tenant/project access, permission changes and authorization-provider failures.

## 2.0.0 — 2026-12-11
- Centralised token-efficiency rules in `docs/TOKEN_EFFICIENCY.md`; removed duplicated long policy sections.
- Added task-to-file routing and an explicit fallback when repository access is unavailable.
- Standardised `/godmode seo` as the canonical command and documented aliases.
- Added version metadata and specialist standards for product design, branding, 3D/motion/VFX, international Arabic/RTL SEO and outreach compliance.
- Clarified that token/cost telemetry and budget alerts require Claude Code, API or an instrumented runtime.
- Added jurisdiction-aware outreach guardrails and official regulator references.
