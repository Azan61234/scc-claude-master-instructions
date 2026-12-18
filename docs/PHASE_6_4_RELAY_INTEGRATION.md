# Phase 6.4 — Relay supervision and infrastructure verification

## What this phase adds

- A bounded polling supervisor around the existing transactional outbox relay.
- Trusted scope discovery is injected by the application; tenant/project IDs are never read from queue payloads or model output.
- Per-cycle batch limits, configurable polling interval and lease duration.
- Error isolation between scope discovery and dispatch, with graceful AbortSignal shutdown.
- A real PostgreSQL + Redis Streams integration suite in CI.
- Integration assertions for PostgreSQL RLS under a non-owner, non-superuser, NOBYPASSRLS application role, deterministic concurrent row-lock behavior, pending-message recovery, and recovery after a simulated process crash between Redis publish and PostgreSQL mark-published.
- A PostgreSQL task-claim assertion showing duplicate Redis deliveries cannot re-execute a task after its fenced terminal transition.

## Delivery and crash semantics

PostgreSQL remains authoritative. Redis Streams is transport. A crash after Redis accepts a message but before the outbox row is marked published can produce duplicate messages; this is expected at-least-once delivery, not exactly-once. Consumers must claim the task in PostgreSQL using its lease and fencing token, and downstream side effects must independently enforce the task idempotency key/fence.

The integration test deliberately demonstrates this duplicate window, then verifies that the PostgreSQL task ledger grants only one execution claim and rejects a duplicate after terminal completion. Redis pending recovery is exercised separately with a consumer-group message left unacknowledged.

## Running infrastructure tests locally

Use an isolated PostgreSQL database named exactly `scc_test` and an isolated Redis instance. The test applies migrations 003–006 and creates/uses the dedicated `scc_runtime_test` application role. Do not point these tests at shared, staging or production infrastructure.

Set:

- `SCC_PG_ADMIN_URL`: administrator connection to the disposable `scc_test` database.
- `SCC_PG_APP_URL`: connection as `scc_runtime_test` (non-owner, non-superuser, NOBYPASSRLS).
- `SCC_REDIS_URL`: isolated Redis URL.

Install the test-only clients with `npm install --no-save --package-lock=false pg@8.16.3 redis@5.8.2`, then run `node --test test/*.test.mjs` from `runtime/`. Without these variables the integration test is explicitly skipped; the ordinary unit suite remains dependency-free.

## Boundaries

- CI service containers validate real PostgreSQL and Redis behavior in an ephemeral environment, not production topology, failover, TLS, backups or capacity.
- The test rejects PostgreSQL URLs whose database name is not exactly `scc_test`; migrations are applied only to this disposable database.
- Production deployment, persistent relay process management and downstream side-effect adapters remain out of scope.
- Duplicate publication remains possible by design. Production adapters that perform external writes must independently enforce idempotency/fencing before Phase 6 can be called production-ready.
