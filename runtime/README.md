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
- Write tools are dispatched only through the guarded pipeline: authenticated approval, active task lease/fencing, durable side-effect ledger and downstream idempotency.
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

A model tool-use block is returned as `tool_calls_pending`. It is not automatically executed. The caller must dispatch each call through dispatchToolCall. Public registry lookups expose metadata only, not raw executable adapters. Every write requires a durable side-effect store, trusted task/worker/fencing context, downstream idempotency support and an exact-payload approval. The legacy in-memory approval mode remains available only for tests/local compatibility and still cannot bypass the side-effect ledger. No tool implementations or production credentials are bundled by default.

## Unified write execution (Phase 7.5)

- `dispatchToolCall` is the only supported production route for registry write tools; public registry lookup returns metadata without exposing `execute`.
- Write dispatch requires the PostgreSQL side-effect ledger, trusted tenant/project/plan/task/worker/idempotency/fencing context, a fixed target and an adapter that declares downstream idempotency.
- The ledger claims the operation against the active task lease first. Durable approval is then consumed for the exact action, target and payload hash immediately before the provider call.
- If approval is denied or cannot be consumed, `abortBeforeExecution` changes the unexecuted claim to retryable only while the same worker still owns the active lease. If that release cannot be proven, the operation remains blocked for reconciliation.
- Successful duplicate operations replay from the ledger without another provider call. Unknown provider outcomes remain indeterminate and require evidence-backed reconciliation.

See [Phase 7.5 unified write pipeline](../docs/PHASE_7_5_UNIFIED_WRITE_PIPELINE.md).

## SCC-owned password hashing

- The runtime exposes `createArgon2PasswordHasher` in `src/argon2-password-hasher.mjs`.
- Install the optional native peer with `npm install argon2@0.45.3`, then pass the imported package module to the adapter.
- Argon2id is fixed as the only accepted variant. The current baseline is 64 MiB memory, 3 iterations, 4 lanes and a 32-byte output.
- Benchmark the parameters on the actual deployment hardware and cap concurrent password verifications to prevent memory-exhaustion attacks. Do not expose raw password hashing as an agent tool.
- CI installs the pinned package and runs a real native hash/verify test in addition to the adapter unit tests.

```js
import argon2 from "argon2";
import { createArgon2PasswordHasher } from "./src/argon2-password-hasher.mjs";

const passwordHasher = createArgon2PasswordHasher({ argon2 });
```

## SCC secret keyring and MFA seed protection

- `createSccSecretKeyring` adapts the existing allowlisted `createSecretProvider` interface. Map stable key IDs to distinct uppercase secret names and provide canonical base64url-encoded random key material (32-64 bytes).
- Key material is cached in process and returned as copies. Key rotation uses a new key ID and secret name; retain old versions until sessions/tokens/factors using them have expired or been re-encrypted.
- `createTotpSecretCipher` uses Node AES-256-GCM and binds encrypted TOTP seed data to the principal and factor IDs. Only ciphertext and key ID belong in PostgreSQL.
- `createTotpProvider` wraps pinned `otplib@13.6.0` and the Node crypto plugin; `createMfaService` implements enrollment, replay-safe verification, single-use recovery codes and atomic factor disable/session revocation.
- `createRedisRateLimiter` provides atomic shared fixed-window limits and fails closed on Redis errors. MFA operations require this distributed limiter; password-login throttling and route-level IP/account policies still need to be wired.
- MFA operations are guarded by live session revalidation or an active password-verified challenge; enrollment, recovery-code issuance and factor disable require recent password reauthentication.
- human-auth-service.mjs provides invitation, email verification, password setup/reset, password login, MFA challenge and logout orchestration. browser-request-guard.mjs enforces exact-origin and session-bound CSRF checks for unsafe browser requests.
- scc-service-identity-service.mjs provisions project-bound machine identities and one-time credentials, authenticates them and enforces exact tenant/project/scope checks. PostgreSQL creation, rotation, revocation and disable paths recheck human administrator permissions and write audit events.
- scc-identity-http-handler.mjs supplies Fetch-compatible routes for login, MFA challenge, logout, password setup/reset and email verification. It enforces exact Origin, CSRF on authenticated logout, bounded JSON bodies, no-store headers and cookie-only session delivery.
- Argon2id hashing/verification is concurrency-limited with a bounded queue. The HTTP adapter requires a trusted getClientIp callback.
- The adapter now includes permission-checked project invitations, password reauthentication, MFA enrollment/recovery/policy routes and a strict service bearer guard for worker APIs. Enabling MFA revokes existing sessions; disabling a mandatory factor requires an authorized project policy change.
- The adapter and bearer guard are not mounted to a live server. SCC email delivery, secure credential handoff, trusted proxy configuration, HSTS/CSP/CORS edge settings, session rotation, production secret-manager deployment and operational monitoring remain required.

## Production approvals

- createPostgresApprovalStore provides a tenant/project-scoped durable request, independent decision, one-time consumption and append-only audit lifecycle.
- Production write dispatch must set requireDurableApproval: true and inject an authorization callback backed by authenticated server-side identity and tenant membership.
- The legacy in-memory approval object is retained only for compatibility/local tests and is rejected when durable approval is required.
- Apply migration 009_durable_approvals.sql through the reviewed migration process. Grant the runtime role SELECT/INSERT/UPDATE on scc_approval_requests and SELECT/INSERT on scc_approval_events; do not grant DELETE.

See docs/PHASE_7_4_DURABLE_APPROVALS.md.

## Remaining work

This is a hybrid runtime foundation, not yet a complete production agent platform. Live identity-provider integration, approval UX, tenant-scoped memory operations, provider-specific adapters, monitoring export, backup/restore, disaster recovery and deployment operations remain separate milestones.

## Phase 3 memory and evaluation foundations

- Storage-adapter memory service with tenant/project scope, provenance, bounded expiry, conflict visibility and append-only revisions.
- Test-only in-memory adapter; it is not durable and must not be used for production.
- `createAuthenticatedMemoryService` injects tenant/project scope from trusted server-side identity context and revalidates `memory:read` / `memory:write` permissions on each call; untrusted caller scope fields are overwritten.
- The opt-in PostgreSQL memory integration test verifies RLS isolation with the non-owner `NOBYPASSRLS` runtime role, live permission changes and session revocation.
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

## Phase 7 production reliability foundation

- A PostgreSQL side-effect ledger binds external writes to tenant, project, task, worker and fencing token.
- Write adapters must declare downstream idempotency support and forward the stable idempotency key and fencing token to the provider.
- A repeated key with a different payload is rejected. Completed operations are replay-safe. An operation left started or marked indeterminate after an uncertain remote outcome is blocked for reconciliation; it is never automatically re-executed.
- The ledger stores a SHA-256 request fingerprint and optional bounded remote reference, not prompts or raw outputs.
- Readiness probes return dependency status and duration only; liveness remains independent.
- Bounded-cardinality worker counters/gauges cover task outcomes, lease loss, outbox activity, dead letters and side-effect uncertainty; task IDs, tenant IDs and arbitrary labels are excluded.
- The task worker accepts an optional metrics sink; instrumentation errors are isolated from task correctness.
- `renderPrometheusMetrics(snapshot)` exports the fixed counter/gauge catalogue as Prometheus text exposition. `createPrometheusMetricsHandler` serves GET `/metrics` only and requires an injected fail-closed monitoring authorization check; it emits no dynamic labels, disables caching and returns payload-free errors. The host must wire real monitoring identity and network policy.
- Secret access is an injected allowlisted provider boundary. Configure a production vault/cloud provider in the trusted composition root; no secret values are read from repository files or logged here.

Apply migration 007 through the normal reviewed migration process and grant SELECT/INSERT/UPDATE to the dedicated runtime role. Keep RLS enabled/forced and use a non-owner, non-superuser, NOBYPASSRLS role. See [Phase 7 reliability design](../docs/PHASE_7_PRODUCTION_RELIABILITY.md).

Run unit tests with `npm test`. The PostgreSQL side-effect integration test runs only when SCC_PG_ADMIN_URL and SCC_PG_APP_URL point to the disposable scc_test database. It does not target production.

**Not production-ready yet:** provider-specific idempotency adapters, authenticated operator UI/composition-root integration, actual secret-manager integrations, measured SLOs/alerts, backup-restore drills and production failover validation remain open.


## Side-effect reconciliation (Phase 7.2)

Apply migrations in order through `008_side_effect_reconciliation.sql`. Grant the dedicated runtime role SELECT/INSERT on `scc_side_effect_reconciliation_events` while retaining its existing task and side-effect ledger privileges. The role must remain non-owner, non-superuser and NOBYPASSRLS.

Use `createPostgresSideEffectReconciliationStore({ pool })` from the authenticated application composition root. `listPending` returns a bounded page of started/indeterminate operations; `listEvents` returns the audit trail for one operation; `reconcile` accepts only `confirmed_succeeded` or `confirmed_not_executed`. Tenant/project scope and operator ID must come from authenticated server-side context, never model output or browser-supplied identity. Require a human to verify provider evidence before calling `reconcile`.

A confirmed success becomes terminal and atomically requeues an eligible non-terminal task so it can resume using the saved provider reference. Confirmed non-execution becomes retryable and atomically requeues the task plus its durable outbox dispatch; a new worker must hold a fresh active task lease/fencing token before it can acquire the existing idempotency key. Active task leases block reconciliation. Dead-lettered and already-succeeded tasks are not automatically revived. Ambiguous outcomes stay quarantined. This is an operator workflow primitive, not a provider integration or exactly-once guarantee.


## Provider-specific idempotency adapters (Phase 7.3)

The first concrete provider adapter is Stripe API v1. `createStripeApiV1WriteAdapter` uses a fixed Stripe HTTPS host and configured endpoint path, obtains `STRIPE_SECRET_KEY` only through the injected allowlisted secret provider, sends POST form parameters with the stable `Idempotency-Key`, and performs no internal retries. It returns only a bounded provider reference, object/status and request ID; provider error bodies and credentials are not logged or persisted.

Stripe API v1 stores the first response after endpoint execution begins, including 500 responses, compares parameters for key reuse, and may prune keys after they are at least 24 hours old. The adapter therefore declares a conservative 23-hour retry window. The PostgreSQL side-effect store checks the original operation `created_at` before reclaiming a reconciled `retryable` operation; expired provider keys return `provider_key_expired` without changing the ledger row or making a network call. Start a genuinely new business operation with a fresh key and approval instead of recycling an expired key.

Stripe does not consume SCC fencing tokens. SCC still validates the active task lease and fencing token locally before beginning the operation, while Stripe's idempotency key is the provider-side duplicate barrier. This is not remote fencing and does not make all Stripe endpoints automatically safe: configure one fixed endpoint per adapter, validate its input schema, and use only the documented Stripe API v1 contract. The adapter is opt-in; no Stripe credentials or live API calls are included in CI.

Tests use an injected fake fetch implementation and cover host/method/header pinning, nested form encoding, safe error handling, no internal retries, invalid inputs, wrapper policy propagation and PostgreSQL retention-expiry blocking. See [Phase 7 provider adapter design](../docs/PHASE_7_3_PROVIDER_IDEMPOTENCY.md).

## SCC identity and transactional email

- scc-transactional-mailer.mjs provides provider-neutral invitation, email-verification and password-reset templates through an injected sendMail transport. No SMTP provider or credentials are configured.
- secret-provider.mjs and scc-secret-keyring.mjs provide an allowlisted, fail-closed key-management boundary for opaque credentials and encryption keys.
- See Phase 7.12 for deployment requirements, including SPF/DKIM/DMARC, bounce handling, delivery monitoring and avoiding authentication-link tracking.

- scc-node-http-adapter.mjs bridges the Fetch-compatible auth handler into an existing Node http.Server, strips hop-by-hop/Host headers, and injects only a proxy-validated client IP. It does not start a server or configure TLS.
- See Phase 7.13 for the trusted proxy and mounting contract.

- scc-identity-subsystem.mjs composes all SCC-owned identity services, guards and handlers from injected infrastructure. Its preflight checks PostgreSQL, Redis, distinct allowlisted cryptographic keys, Argon2id, TOTP encryption and optional SMTP transport verification. It never starts a listener or reads .env files.
- See Phase 7.14 for the startup and deployment contract.

- scc-identity-stack.e2e.integration.test.mjs exercises the composed identity stack against disposable PostgreSQL/Redis with real Argon2id and otplib Node crypto: invitations, password setup/verification, sessions/CSRF, MFA enrollment/recovery, logout, password reset and scoped service credential rotation/revocation.
- See Phase 7.15 for verified coverage and remaining production gates.

- `loadSccIdentityMigrations()` and `applySccIdentityMigrations({ pool, migrations })` are the explicit deployment-time schema migration path; run them with a dedicated DDL-capable role before starting the application.
