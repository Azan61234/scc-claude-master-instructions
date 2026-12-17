# SCC Master Operating System — Implementation Roadmap

**Target:** Hybrid Claude-native + SCC runtime.  
**Optimisation:** Balanced intelligence, speed and cost.  
**Status:** Phased delivery; dates and estimates require discovery.

## Phase 0 — Repository integrity and foundations (in progress)

- Correct malformed Markdown from the earlier orchestration draft.
- Maintain one canonical token-efficiency policy.
- Add registry schema, starter catalogue and automated validation.
- Add dated model catalogue examples and official-source verification guidance.
- Add CI and versioning conventions.

**Exit criteria:** Clean links, valid JSON, passing registry tests and reproducible Skill packaging.

## Phase 1 — Reliable policy/control foundation (partially implemented)

- Deterministic model-tier routing with explicit escalation.
- Logical specialist discovery from the registry.
- Per-task token reservation and usage settlement primitives.
- Payload-bound approval request verification.
- Safe task planning that does not claim execution.
- Contract and regression tests.

**Implemented in this branch:** initial Node.js runtime primitives under `runtime/src/`. These are local policy/control components, not a production provider integration.

**Exit criteria:** Tests pass; model IDs and routing are verified against live provider availability; runtime behavior is reviewed for edge cases.

## Phase 2 — Provider and tool execution adapters

- Anthropic provider adapter using the supported SDK/API.
- Claude host adapter (where supported).
- Typed tool interfaces and least-privilege allowlists.
- Task lifecycle, cancellation and bounded retries.
- Runtime-enforced budgets and structured telemetry.
- Dry-run mode, then read-only pilot.

**Exit criteria:** Single-user pilot; no unapproved external writes; provider calls, routing, budgets and failures are observable and tested.

## Phase 3 — Project memory and evaluation

- Tenant-scoped project memory.
- Evidence provenance and freshness.
- Retrieval filtering and conflict handling.
- Versioned evaluation datasets.
- Regression tests for model, prompt and tool changes.
- Cost-per-success and human-correction reporting.

**Exit criteria:** Reproducible evaluations and verified isolation between projects.

## Phase 4 — Selective multi-agent execution

- Supervisor and specialist execution contracts.
- Parallelize independent tasks only.
- Shared state through explicit artifacts, not unbounded shared context.
- Concurrency, queue and cancellation controls.
- Duplicate-work detection and result synthesis.

**Exit criteria:** Multi-agent workflows outperform the single-agent baseline enough to justify additional cost and complexity.

## Phase 5 — Scale the specialist catalogue

- Expand domains based on actual task demand.
- Generate specialist variants from reusable templates.
- Require owner, verifier, permissions and evals for every active role.
- Deprecate duplicate or unused roles.
- Track coverage and successful reuse.

**Exit criteria:** 1,000+ discoverable logical capabilities only when validated use cases justify them. No requirement for 1,000 concurrent sessions.

## Phase 6 — Production operations

- System-specific security review and penetration testing.
- Backups, disaster recovery and incident response.
- Rate limits, quota management and cost alerts.
- Monitoring, SLOs and operational runbooks.
- Gradual rollout, rollback and model migration.
- Periodic access and retention reviews.

**Exit criteria:** Approved production readiness review with measurable SLOs, recovery evidence and accountable owners.

## Prioritisation rule

Prioritise by user value, risk reduction, reuse, evidence strength and implementation cost. Do not build a dashboard, vector database, agent swarm or 1,000-role catalogue before workflows and evaluations prove their value.
