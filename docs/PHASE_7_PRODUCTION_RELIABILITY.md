# Phase 7 — Production reliability foundation

## Scope delivered

- PostgreSQL side-effect ledger keyed by tenant, project, tool and idempotency key.
- Canonical SHA-256 request fingerprints; reusing a key with a different payload is rejected.
- Fencing-token-bound completion that also verifies the authoritative PostgreSQL task still has the matching active worker lease.
- A downstream idempotency contract for write adapters.
- Unknown remote outcomes are quarantined and never automatically replayed.
- Readiness/liveness probes with bounded dependency checks and payload-free output.
- Bounded-cardinality task/worker/outbox counters and gauges with an optional task-worker metrics sink.
- Prometheus text exposition for the fixed metric catalogue; no dynamic labels, tenant IDs, task IDs or arbitrary metric names.
- A framework-neutral `/metrics` HTTP handler permits GET only, requires an injected fail-closed monitoring authorization check, disables caching and returns payload-free errors. The production monitoring identity and network policy remain deployment responsibilities.
- An allowlisted secret-provider boundary; concrete vault/cloud integrations remain deployment adapters.
- Unit tests and an opt-in PostgreSQL RLS/fencing integration test using the dedicated non-owner runtime role.

## Critical delivery semantics

The ledger does **not** claim exactly-once execution across PostgreSQL and an external API. Those systems do not share an atomic transaction. Every production write adapter must pass the same stable idempotency key to the downstream service and use the task fencing token where the downstream system supports it.

If the process crashes after a remote write but before the ledger records success, the operation remains started. A repeat request returns in_progress_or_unknown and is blocked. If the adapter catches an error with an uncertain remote outcome, it marks the row indeterminate. Both states require reconciliation against the downstream provider before any retry. This intentionally trades automatic recovery for avoiding duplicate charges, messages, publications or other irreversible writes.

The ledger stores only a request hash, state, safe error code and optional bounded remote reference. It does not store prompts, credentials or raw tool outputs. Completion also verifies that the operation's worker ID and fencing token still match the active, unexpired task lease in PostgreSQL.

## Database deployment contract

Apply runtime/migrations/007_side_effect_idempotency.sql through the normal reviewed migration process. Grant SELECT, INSERT and UPDATE on scc_side_effect_operations to the dedicated application role. The runtime role must not own the table, be superuser, or have BYPASSRLS. RLS is enabled and forced; tenant/project context is transaction-local and must originate from authenticated application context, never model or queue payloads.

The integration test is opt-in and uses only scc_test. It must never be pointed at staging or production. Passing CI does not authorize or perform a production migration.

## Health and secrets

createRuntimeHealth accepts injected dependency probes and returns only check names, status and duration. It does not expose exception messages, URLs or credentials. Liveness is independent from dependency readiness so orchestration can distinguish a live process from one that should receive no new work.

createSecretProvider is an allowlisted adapter boundary. Inject a production secret-manager client at composition time. Do not put secrets in Git, prompts, telemetry, queue messages, browser code or committed environment files. Rotate and scope credentials in the hosting platform; this repository does not create or access production secrets.

## Operational runbook minimum

Before a production pilot, operators must define and test:

1. Queue lag, oldest pending outbox age, active/expired worker leases, retry rate, dead-letter count and indeterminate side-effect count.
2. SLOs for task completion latency, success rate and availability; alert thresholds must be calibrated from a measured baseline.
3. A replay/reconciliation procedure for started/indeterminate side effects using downstream provider records.
4. PostgreSQL backup retention and restore drills; Redis persistence/failover expectations; recovery-point and recovery-time objectives.
5. Credential rotation, least-privilege access, audit retention and incident ownership.
6. Controlled rollout, pause/kill switch, rollback and post-incident review.

No numeric SLO, alert threshold or recovery objective is asserted here because production workload and topology have not yet been measured.

## Verification boundary

Unit tests use deterministic fakes. The PostgreSQL integration test is skipped unless isolated database URLs are configured. CI does not validate production secrets, network policy, backup/restore, failover, throughput, provider idempotency or deployment procedures. Production readiness still requires a reviewed environment-specific exercise.

## Phase 7.2 — Audited side-effect reconciliation

Migration `008_side_effect_reconciliation.sql` adds a tenant/project-scoped append-only resolution event ledger. The reconciliation store exposes bounded pending-operation listing, audit-history lookup and explicit resolution.

Only two outcomes are accepted:

- `confirmed_succeeded`: provider evidence confirms the external action happened. The operation becomes `succeeded`, and future attempts replay the recorded result reference rather than executing again.
- `confirmed_not_executed`: provider evidence confirms no external action happened. The operation becomes `retryable`; a later worker must first hold a fresh active task lease and fencing token before the existing idempotency key can be acquired again.

Every resolution requires a unique resolution ID, authenticated operator identity, reason and provider evidence reference. Repeating an identical resolution ID and payload is idempotent; reusing it with different details is rejected. Events are retained in a separate RLS-protected audit table. The store refuses to reconcile while the task still has an active worker lease, locks the task before the side-effect row to preserve execution lock order, and uses PostgreSQL's clock for lease decisions. For either confirmed outcome, it atomically returns an eligible non-terminal failed/cancelled/expired-running/queued task to queued and inserts a durable task-outbox dispatch in the same transaction as the side-effect status and audit event. This lets the task resume: a confirmed success reuses the saved provider reference, while confirmed non-execution may safely attempt the same key again. It does not revive dead-lettered tasks. A confirmed non-execution is rejected if the task is already succeeded.

**Security boundary:** the composition root must derive tenant/project scope and operator identity from authenticated application context. Never accept them from model output, a task payload or an untrusted browser field. The evidence reference is an identifier, not proof by itself; an authorized human must inspect the provider's authoritative records before resolving. The module does not call providers or independently verify evidence.

**Retry guarantee:** a retry is enabled only after an explicit `confirmed_not_executed` resolution. This is not exactly-once delivery; the provider-specific idempotency key remains mandatory. If provider evidence is unavailable or ambiguous, leave the operation unresolved.

CI integration coverage exercises active-worker blocking, both resolution outcomes, audit idempotency/conflict, RLS isolation, atomic task/outbox recovery, replay after confirmed success, and a fresh-fence retry after confirmed non-execution.


## Phase 7.3 — Provider-specific idempotency adapters

The first concrete adapter targets Stripe API v1 POST operations. It pins requests to `https://api.stripe.com/v1`, accepts a fixed endpoint path at construction, obtains `STRIPE_SECRET_KEY` from the injected allowlisted secret provider, sends the stable `Idempotency-Key` header and does not retry internally. The adapter never logs credentials or persists raw provider response bodies.

Stripe's API v1 saves the first response after endpoint execution begins (including 500 responses), rejects parameter mismatches for a reused key, and may remove keys once they are at least 24 hours old. The adapter uses a conservative 23-hour maximum age. The PostgreSQL ledger checks `created_at` before reclaiming a reconciled retryable operation; if the provider key may have expired, the claim returns `provider_key_expired` without modifying the row. A new business operation requires a new key and fresh authorization. This prevents an old key from silently becoming a new payment after provider-side retention expires.

Stripe does not enforce SCC's fencing token. The task lease/fence remains enforced by the local PostgreSQL ledger; the provider-side idempotency key protects duplicate POST execution. This is explicitly not remote fencing. The adapter is an opt-in reference implementation, not a claim that every Stripe endpoint or business workflow is safe without endpoint-specific schema, approval and reconciliation design. No live Stripe account, key or network request is used in tests.


## Phase 7.4 — Durable approval authority

Migration 009_durable_approvals.sql adds a tenant/project-scoped approval request ledger and append-only event history. Requests bind immutable action, target, SHA-256 payload fingerprint, requester identity and bounded expiry. A separately authorized approver must decide; self-approval is rejected. Approved requests are consumed atomically once, immediately before write-tool execution. Replays, denials, expiry and payload/scope mismatches fail closed.

createPostgresApprovalStore requires an injected authorization callback for request, decide, consume and audit-read permissions. The callback must verify authenticated server identity and tenant/project membership. Principal and scope values must come from trusted application context, never model output, queue payloads or browser fields. The legacy in-memory approval path remains for compatibility only; production dispatch must set requireDurableApproval: true.

The approval request table uses RLS and constrained state transitions; the audit table is append-only. The runtime DB role requires SELECT/INSERT/UPDATE on requests and SELECT/INSERT on events, with no DELETE grant. Apply the migration only through the reviewed deployment process. The repository does not provide an identity provider, RBAC administration, approval UI or production deployment.

See PHASE_7_4_DURABLE_APPROVALS.md.
