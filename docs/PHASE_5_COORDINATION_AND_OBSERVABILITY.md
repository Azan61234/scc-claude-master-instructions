# Phase 5 — Distributed Coordination, Task Ledger & Observability

## Delivered

- Redis lease coordinator with atomic owner-checked renewal and release Lua scripts.
- PostgreSQL task lifecycle ledger with tenant/project scope and RLS.
- Explicit task transition rules and attempt tracking.
- Metadata-only task persistence: prompts and outputs are intentionally excluded.
- Privacy-minimized telemetry with strict field allowlist, metric validation and event cap.
- Unit tests for Redis command contracts, task state transitions and telemetry filtering.

## Integration requirements

- Supply a maintained Redis client from the trusted composition root; do not pass credentials or arbitrary Redis commands to model tools.
- Redis leases are advisory. Keep database uniqueness, idempotency keys and authorization as the correctness boundary.
- Use cryptographically random owner tokens and renew leases before expiry. Treat failed renewal as loss of ownership.
- Apply migration 003 using a dedicated PostgreSQL role that is not table owner, superuser or BYPASSRLS.
- Derive tenant/project identifiers from authenticated request context only.
- Telemetry sinks must be access-controlled and retain only the allowlisted aggregates.

## Not yet delivered / production blockers

- No Redis server or PostgreSQL instance was provisioned or contacted.
- No distributed queue/worker, outbox, crash recovery, fencing token or exactly-once guarantee.
- No real PostgreSQL RLS integration test or Redis integration test.
- No OpenTelemetry exporter, dashboard, alerting, SLOs, backup/restore or key rotation.
- The task ledger persists lifecycle metadata only; it does not persist arbitrary task input/output.
- A Redis lease alone does not guarantee exactly-once execution.

## Verification boundary

Tests use fake clients and local deterministic contracts. Production use requires integration tests against the exact Redis/PostgreSQL versions and application roles selected for deployment.
