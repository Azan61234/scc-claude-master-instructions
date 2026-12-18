# Phase 7 — Production reliability foundation

## Scope delivered

- PostgreSQL side-effect ledger keyed by tenant, project, tool and idempotency key.
- Canonical SHA-256 request fingerprints; reusing a key with a different payload is rejected.
- Fencing-token-bound completion that also verifies the authoritative PostgreSQL task still has the matching active worker lease.
- A downstream idempotency contract for write adapters.
- Unknown remote outcomes are quarantined and never automatically replayed.
- Readiness/liveness probes with bounded dependency checks and payload-free output.
- Bounded-cardinality task/worker/outbox counters and gauges with an optional task-worker metrics sink.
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
