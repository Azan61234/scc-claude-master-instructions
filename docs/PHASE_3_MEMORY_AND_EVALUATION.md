# Phase 3 — Project Memory & Evaluation

## Scope delivered in this slice

- A storage-adapter-based memory service with mandatory tenant/project scope.
- Provenance on every record: source type, source reference and observation time.
- Append-only revisions with explicit conflict flags and supersession links.
- Bounded retrieval, expiry/freshness filtering and classification allowlists.
- A deterministic evaluation runner with versioned suites, assertions, bounded case counts and per-case error capture.
- A PostgreSQL reference migration; no database connection or migration is executed by the runtime automatically.

## Memory contract

The adapter implements `append(record)` and `list({ tenantId, projectId, key?, limit })`. The runtime supplies a test-only in-memory adapter and a PostgreSQL adapter with transaction-local tenant/project scope and RLS enforcement. `createAuthenticatedMemoryService` binds the service to a trusted server-side identity context and checks live `memory:read` / `memory:write` permissions for every operation; caller-supplied tenant/project fields are overwritten. The host must implement `getAuthenticatedContext()` from trusted request/task state, never browser or model-supplied fields.

Only `project`, `internal` and `public` classifications are accepted. Restricted data, credentials, secrets and unnecessary personal data must not be stored. Records require provenance, have bounded expiry, and are append-only. Conflicting new values are retained as a new revision and surfaced with `conflict: true`; the service does not silently resolve factual disagreements.

The current retrieval contract returns the latest active record per key within the exact tenant/project scope. Expired records are excluded by default. A production adapter must preserve ordering and enforce the same filters before returning data.

## Evaluation contract

Evaluation suites are JSON-compatible objects with a stable `id`, optional `version`, and bounded cases. Supported deterministic assertions:

- `status_equals`
- `field_equals`
- `text_includes`

The caller injects `executeCase`; the runner does not call a model, spend tokens, or execute tools by itself. Reports include pass rate, failures, errors, skips and durations. These deterministic checks are a baseline, not a substitute for human review or calibrated semantic evaluation.

## Production requirements not included

- Production database credentials, connection pooling, reviewed migration execution and hosting configuration.
- Production identity-provider integration and deployment of the RLS policy; the reusable trusted-context wrapper and isolated PostgreSQL integration test are implemented.
- Encryption/key management, retention/deletion workflows, backup/restore and audit log integration.
- Redis cache or queue integration.
- Semantic retrieval/vector search; add only if measured retrieval quality requires it.
- Human-reviewed golden datasets, model-specific graders and cost-per-success telemetry integration.
- Live Anthropic calls and multi-agent concurrency.

## Acceptance tests

Run `cd runtime && npm test`. Unit tests use no API key, network, database or paid model call. The opt-in PostgreSQL integration test runs against disposable `scc_test` using the non-owner, non-superuser, `NOBYPASSRLS` runtime role and verifies authenticated scope binding, cross-tenant/project isolation, live permission removal and session revocation. Production still requires the selected identity provider, reviewed migrations, encryption/retention controls and environment-specific security review.
