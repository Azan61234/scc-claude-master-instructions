# Phase 6.4 — Relay supervision and infrastructure verification

## What this phase adds

- A bounded polling supervisor around the existing transactional outbox relay.
- Trusted scope discovery is injected by the application; tenant/project IDs are never read from queue payloads or model output.
- Per-cycle batch limits, configurable polling interval and lease duration.
- Error isolation between scope discovery and dispatch, with graceful AbortSignal shutdown.
- A real PostgreSQL + Redis Streams integration suite in CI.
- Integration assertions for PostgreSQL RLS under a non-owner, non-BYPASSRLS application role, concurrent outbox claims, and recovery after a simulated process crash between Redis publish and PostgreSQL mark-published.

## Delivery and crash semantics

PostgreSQL remains authoritative. Redis Streams is transport. A crash after Redis accepts a message but before the outbox row is marked published can produce duplicate messages; this is expected at-least-once delivery, not exactly-once. Consumers must claim the task in PostgreSQL using its lease and fencing token, and downstream side effects must independently enforce the task idempotency key/fence.

The integration test deliberately demonstrates this duplicate window. It does not claim that arbitrary external side effects are exactly-once.

## Running infrastructure tests locally

Provide an isolated test database and Redis instance, then set:

- `SCC_PG_ADMIN_URL`: migration/test-admin PostgreSQL connection.
- `SCC_PG_APP_URL`: connection as the dedicated `scc_runtime_test` role (non-owner, non-superuser, NOBYPASSRLS).
- `SCC_REDIS_URL`: isolated Redis URL.

Install the test-only clients with `npm install --no-save pg redis`, then run `node --test test/*.test.mjs` from `runtime/`. Without these variables the integration test is explicitly skipped; the ordinary unit suite remains dependency-free.

## Boundaries

- CI service containers validate real PostgreSQL and Redis behavior in an ephemeral environment, not production topology, failover, TLS, backups or capacity.
- Migrations are applied only to the ephemeral CI database by the integration test. No SCC production database or credentials are used.
- Production deployment, persistent relay process management and downstream side-effect adapters remain out of scope.
