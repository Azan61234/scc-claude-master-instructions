# SCC Master Operating System — Implementation Roadmap

**Target:** Hybrid Claude-native + SCC runtime.  
**Optimisation:** Balanced intelligence, speed and cost.  
**Status:** Phased delivery; dates and estimates require discovery.

## Phase 0 — Repository integrity and foundations

- Correct malformed Markdown and maintain one canonical token-efficiency policy.
- Add registry schema, starter catalogue, dated model examples and automated validation.
- Add CI and versioning conventions.

**Exit criteria:** Clean links, valid JSON, passing registry tests and reproducible Skill packaging.

## Phase 1 — Reliable policy/control foundation

- Deterministic model-tier routing with explicit escalation.
- Logical specialist discovery from the registry.
- Per-task budget reservation and usage settlement.
- Payload-bound approval verification and safe task planning.

**Exit criteria:** Contract tests pass; model IDs and routing are reviewed before live use.

## Phase 2 — Provider and tool execution adapters (merged)

- [x] Anthropic Messages API adapter with normalized responses and request IDs.
- [x] Typed tool registry, input validation and task-scoped allowlists.
- [x] Payload-bound approval enforcement for write tools.
- [x] Bounded retry, cancellation, timeout and token-budget coordination.
- [x] Payload-minimized task telemetry.
- [ ] Live API smoke test after SCC supplies/configures an API key and confirms an available model ID.
- [ ] Read-only pilot using one approved tool adapter.
- [ ] Runtime integration tests against the chosen deployment environment.

**Exit criteria:** Single-user pilot; no unapproved external writes; provider calls, routing, budgets and failures are observable and tested.

## Phase 3 — Project memory and evaluation (foundation implemented)

- [x] Storage-adapter memory service with tenant/project scoping, provenance, expiry and bounded retrieval.
- [x] Append-only revisions with conflict flags and supersession links.
- [x] Deterministic evaluation runner with versioned suites, assertions and bounded execution.
- [x] PostgreSQL reference migration and production-adapter security requirements.
- [x] Add an authenticated memory-service wrapper that derives tenant/project scope from trusted server-side identity context and checks live `memory:read` / `memory:write` permissions on every operation.
- [x] Integration-test the PostgreSQL memory adapter with authenticated tenant/project scope, RLS under a non-owner non-superuser `NOBYPASSRLS` role, cross-scope isolation, live permission removal and session revocation.
- [ ] Add retention/deletion, encryption, backup/restore and audit workflows.
- [ ] Add human-reviewed golden datasets, model-specific graders and cost-per-success reporting.

**Exit criteria:** Reproducible evaluations and verified project isolation against a real isolated PostgreSQL environment.

## Phase 4 — Selective multi-agent execution

- Supervisor and specialist execution contracts.
- Parallelize independent tasks only.
- Share explicit artifacts, not unbounded shared context.
- Concurrency, queue, cancellation and duplicate-work controls.

**Exit criteria:** Multi-agent workflows outperform the single-agent baseline enough to justify added cost and complexity.

## Phase 5 — Scale the specialist catalogue

- Expand domains based on measured task demand.
- Require owner, verifier, permissions and evals for every active role.
- Deprecate duplicate or unused roles; track coverage and successful reuse.

**Exit criteria:** 1,000+ discoverable logical capabilities only when validated use cases justify them. No requirement for 1,000 concurrent sessions.

## Phase 6 — Distributed worker execution (foundation implemented)

- [x] Tenant-scoped PostgreSQL transactional outbox with idempotency keys and bounded claims.
- [x] Redis Streams transport with consumer groups, acknowledgements and pending-message recovery.
- [x] PostgreSQL worker claims with expiring leases and fencing tokens.
- [x] Worker coordinator persists terminal state before acknowledging queue messages.
- [x] Bounded production relay scheduler with trusted tenant/project scope discovery and graceful shutdown.
- [x] Automated PostgreSQL lease heartbeat renewal with cancellation on lease loss.
- [x] PostgreSQL-authoritative retry metadata, bounded exponential backoff with injectable jitter, and durable retry outbox events.
- [x] Permanent failures and exhausted retry attempts enter a durable dead-letter terminal state.
- [x] Outbox relay eligibility respects PostgreSQL `next_attempt_at`; Redis remains transport only.
- [x] Relay crash-window integration test (Redis publish succeeds, process stops before PostgreSQL mark; expired outbox lease safely republishes).
- [x] Real PostgreSQL/Redis CI integration tests for RLS under a non-owner, non-superuser, `NOBYPASSRLS` role, deterministic `SKIP LOCKED` behavior and Redis pending-message recovery.
- [x] PostgreSQL task claim/fencing rejects duplicate execution after a terminal task transition.
- [ ] Downstream side-effect idempotency/fencing contracts for each production tool adapter.

**Exit criteria:** Relay-level at-least-once delivery, duplicate recovery, task claim fencing and RLS behavior are exercised in CI. Full Phase 6 production readiness still requires downstream side-effect idempotency contracts and production-topology/failover validation.

## Phase 7 — Production operations (reliability foundation implemented)

- [x] Tenant/project-scoped PostgreSQL side-effect ledger with payload fingerprints and fencing-token-bound completion.
- [x] Downstream idempotency contract: write adapters must pass a stable idempotency key; uncertain outcomes are quarantined rather than replayed.
- [x] Readiness/liveness probes with bounded dependency checks and payload-free responses.
- [x] Allowlisted secret-provider boundary with no ambient-environment fallback.
- [x] Unit tests plus PostgreSQL RLS/fencing integration coverage.
- [x] Audited manual reconciliation for indeterminate side effects with evidence-backed outcomes, operator identity, RLS audit history and safe task recovery.
- [x] Stripe API v1 reference adapter with fixed host/path, stable provider idempotency key and conservative retention guard.
- [x] Durable approval request/decision/consumption lifecycle with separation of duties, exact payload binding, one-time use, tenant RLS and append-only audit.
- [x] Unified write dispatch binds durable approval to the active fenced task and side-effect ledger; raw write adapters are hidden from public registry lookup and denied pre-execution claims are safely released.
- [x] Reusable authenticated identity boundary with opaque session contexts, per-decision session revalidation, live tenant/project membership and permission checks, and fail-closed approval-store adapter.
- [x] Add SCC-owned identity schema foundation: principals, human users, tenants/projects, roles/permissions, memberships, session/token verifiers, encrypted MFA-factor metadata, service credentials, append-only security audit and forced tenant/project RLS; add PostgreSQL integration coverage. See [Phase 7.7](PHASE_7_7_SCC_IDENTITY_DATA_FOUNDATION.md).
- [x] Add PostgreSQL identity repository, keyed opaque session tokens, host-only secure cookie builder, session issue/authenticate/revoke runtime and live tenant/project permission resolution; verify session revocation, previous-key rotation and RLS in unit/PostgreSQL integration tests.
- [x] Add maintained Argon2id password-hasher adapter, allowlisted SCC secret-manager keyring, AES-256-GCM TOTP seed encryption, pinned otplib provider, TOTP enrollment/verification, replay protection, one-time recovery codes and atomic MFA disable/session revocation; all covered by unit and PostgreSQL integration tests.
- [x] Add atomic Redis fixed-window rate limiter and require fail-closed distributed throttling for TOTP enrollment, verification, recovery-code use/issuance and factor disable.
- [x] Require trusted-context authorization for every MFA operation and recent reauthentication for enrollment, recovery-code issuance and factor disable; revalidate live sessions and active login challenges before MFA verification.
- [x] Implement invitation-only human account creation, one-time password setup/reset and email verification, Argon2id login with dummy-hash verification, account/IP rate limits, MFA login challenges, session issuance/logout and session-bound CSRF/exact-origin guard; verify with PostgreSQL/Redis integration and unit tests.
- [x] Implement project-bound service identities, administrator permission checks, least-privilege scope subset enforcement, opaque expiring credentials, atomic rotation, authentication, exact tenant/project/scope authorization, revocation and disable audit trails.
- [x] Add Fetch-compatible SCC login/MFA/logout/password/email routes, exact-Origin enforcement, session-bound CSRF for authenticated writes, JSON body limits, no-store/security headers and host-only cookie delivery; bound Argon2id concurrency and queue.
- [x] Add a Node http.Server bridge for the Fetch-compatible identity handler, explicit HTTPS public origin, hop-by-hop/Host header stripping, and trusted proxy IP injection with spoofed internal-header removal.
- [x] Compose the complete SCC identity stack through one injected composition root and fail-closed startup preflight for PostgreSQL, Redis, unique secret versions, Argon2id, TOTP encryption and mail transport verification; require public origin to be allowlisted.
- [x] Add a full composed-stack end-to-end CI scenario against disposable PostgreSQL/Redis with real Argon2id and otplib Node crypto, covering invitation, password setup/verification, login/session/CSRF, MFA enrollment/recovery, logout, password reset, service identity, exact scope authorization, rotation and revocation.
- [x] Add an explicit SCC identity migration runner with advisory locking, per-version SHA-256 ledger checks, atomic migration transactions, checksum-drift rejection and rollback tests; use it in PostgreSQL and full-stack E2E integration setup.
- [x] Add a transport-neutral worker request guard that derives tenant/project/scope only from trusted task-routing context; add fail-closed tests for spoofed body fields, malformed credentials and missing context.
- [x] Enforce configurable human-session idle expiry and atomically refresh `last_seen_at` only when the session is active, absolutely unexpired and within its idle window; reject invalid timeout configuration and test idle expiry.
- [x] Add a PostgreSQL live key-usage inventory across human sessions, password/email tokens, MFA recovery codes, service credentials and active MFA encryption factors; require zero live references before retiring a key version. See [Phase 7.19](PHASE_7_19_CREDENTIAL_ROTATION.md).
- [x] Add a fail-closed key-retirement decision gate that aggregates the Phase 7.19 inventory, rejects malformed/out-of-scope results and blocks retirement while any identity reference remains. See [Phase 7.20](PHASE_7_20_KEY_RETIREMENT_GUARD.md).
- [x] Add an evidence-gated credential-rotation readiness evaluator requiring issuance cutover, zero live identity references and external-consumer review. See [Phase 7.21](PHASE_7_21_CREDENTIAL_ROTATION_READINESS.md).
- [ ] Mount the composed Node handler on the real SCC HTTPS server and bearer guard in worker transports; configure trusted proxy allowlist and an approved SCC SMTP/mail gateway (sender domain, SPF/DKIM/DMARC, bounces/complaints and monitoring), secure one-time credential handoff, breached-password screening, periodic session-token rotation, production secret-manager configuration, automated credential rotation/alerting and deployment-specific smoke tests.
- [x] Configure human-session idle expiry and atomic activity refresh; see [Phase 7.18](PHASE_7_18_SCC_SESSION_LIFECYCLE.md).
- [ ] Add approval UX, notifications, escalation and reviewed break-glass policy.
- [ ] External-service adapters and downstream business-contract tests for each production write workflow.
- [ ] Production secret-manager integration, credential rotation and least-privilege review.
- [x] Bounded-cardinality Prometheus text exporter for the fixed runtime counters/gauges; no dynamic labels or tenant/task identifiers.
- [x] Framework-neutral `/metrics` handler requiring an injected fail-closed monitoring authorization check.
- [x] Add a bounded runtime alert evaluator for allowlisted counters/gauges, validated threshold rules, immutable decisions and aggregate severity; keep thresholds deployment-measured and notifications external. See [Phase 7.22](PHASE_7_22_RUNTIME_ALERT_EVALUATION.md).
- [x] Add an evidence-gated monitoring readiness contract for monitoring identity, TLS transport, alert delivery, measured SLO baseline, incident runbook and access review; no production readiness is inferred from repository checks. See [Phase 7.23](PHASE_7_23_MONITORING_READINESS.md).
- [x] Add a backup and disaster-recovery evidence contract for backup policy, encryption, isolation, restore tests, measured RPO/RTO, failover validation and retention review; no actual recovery drill or production readiness is inferred. See [Phase 7.24](PHASE_7_24_DISASTER_RECOVERY_READINESS.md).
- [ ] Complete deployment-specific monitoring identity integration, alert thresholds, measured SLO baselines and incident runbooks.
- [ ] Backup/restore and disaster-recovery drills; production topology/failover validation.
- [ ] Controlled rollout, pause/kill switch, rollback and access/retention reviews.

**Exit criteria:** Approved environment-specific readiness review with authenticated authorization, measurable SLOs, verified downstream idempotency, and demonstrated recovery/rollback evidence. Repository code and ephemeral CI tests alone do not satisfy production readiness.

## Prioritisation rule

Prioritise by user value, risk reduction, reuse, evidence strength and implementation cost. Do not build a dashboard, vector database, agent swarm or 1,000-role catalogue before workflows and evaluations prove their value.
