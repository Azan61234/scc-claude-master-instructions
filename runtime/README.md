# SCC Runtime Foundation

This optional Node.js 22+ package provides the executable control layer for SCC's hybrid Claude-native/runtime architecture.

## Commands

```bash
cd runtime
npm test
npm run validate:registry
```

## Phase 2 execution adapters

- Anthropic Messages API adapter with normalized responses, request IDs, cancellation and explicit timeout handling.
- SDK retries disabled at the adapter boundary so the SCC coordinator owns the bounded retry policy.
- Typed tool registry with JSON-schema input checks and explicit per-task allowlists.
- Write tools require approval bound to the exact tool name and input payload.
- Task coordinator enforces the existing token budget ledger, supports cancellation/timeouts, returns model tool calls as pending rather than silently executing them, and emits payload-free telemetry.
- Mock-provider tests run without API credentials or paid model calls.

## Enable real Anthropic calls

Install the official SDK in the runtime environment:

```bash
npm install @anthropic-ai/sdk
```

Set `ANTHROPIC_API_KEY` through a secret manager or protected environment variable, then initialize `createAnthropicProviderFromEnv()`. Never commit keys or expose them to browser code.

The adapter accepts an explicit model ID. It does not validate model entitlement or availability; verify the configured ID against Anthropic's current model documentation and the target account before live calls.

## Safety boundary

A model tool-use block is returned as `tool_calls_pending`. It is not automatically executed. The caller must dispatch each call through the allowlisted tool registry. Write tools require an independently recorded, unexpired approval bound to the exact payload. No tool implementations or production credentials are bundled by default.

## Remaining work

This is a single-task execution foundation, not yet a persistent multi-agent runtime. Durable task state, production approval identity, tenant-scoped memory, queues, concurrency controls, provider/model evaluation and deployment operations remain separate milestones.

## Phase 3 memory and evaluation foundations

- Storage-adapter memory service with tenant/project scope, provenance, bounded expiry, conflict visibility and append-only revisions.
- Test-only in-memory adapter; it is not durable and must not be used for production.
- PostgreSQL reference schema at `migrations/001_project_memory.sql`; migrations are not run automatically.
- Deterministic evaluation runner with bounded suites and status/field/text assertions.
- Tests run without API credentials, network, database or paid model calls.

See [Phase 3 design and production gaps](../docs/PHASE_3_MEMORY_AND_EVALUATION.md). A production PostgreSQL adapter, authenticated tenant context, row-level security, retention, encryption and integration tests are still required.

## Phase 6 distributed workers and relay

- PostgreSQL is the source of truth for task state, outbox claims, leases and fencing tokens; Redis Streams is transport only.
- Outbox relay publication is at-least-once. A crash after Redis publish but before PostgreSQL mark-published can produce a duplicate; consumers must claim through the fenced task ledger and side-effect adapters must enforce idempotency.
- `createOutboxRelaySupervisor` runs bounded polling cycles over scopes supplied by trusted application context and supports AbortSignal shutdown.
- The infrastructure integration test applies migrations 003–006 to an ephemeral PostgreSQL service, connects through a non-owner, non-superuser, `NOBYPASSRLS` role, and verifies RLS isolation, deterministic row-lock skipping, Redis pending-message recovery, the publish-before-mark crash window and duplicate task-claim rejection.
- CI installs pinned `pg` and `redis` clients only for this integration job. Local tests skip the infrastructure suite unless `SCC_PG_ADMIN_URL`, `SCC_PG_APP_URL` and `SCC_REDIS_URL` are set to isolated test infrastructure.

See [Phase 6.4 relay and integration design](../docs/PHASE_6_4_RELAY_INTEGRATION.md). This does not establish exactly-once delivery or production readiness.
