# Phase 6 — Distributed Worker Execution

## Delivered in this implementation slice

- PostgreSQL transactional outbox adapter with tenant/project scoping, idempotency keys, row-level locking and owner-checked publication marking.
- Redis Streams queue adapter with consumer groups, bounded reads, acknowledgements and pending-message recovery via XAUTOCLAIM.
- Outbox relay that publishes task references and tolerates duplicate publication.
- PostgreSQL worker claims with expiring leases and monotonically increasing fencing tokens.
- Worker coordinator that persists terminal state before acknowledging a queue message.
- Tests for queue contracts, relay failure handling, duplicate delivery, lease loss and worker acknowledgement order.

## Delivery semantics

This is **at-least-once delivery**, not exactly-once execution. A relay can publish successfully and crash before marking the outbox row published; a duplicate message is therefore expected. The worker must claim the task in PostgreSQL, and terminal duplicates are acknowledged without re-execution. A worker whose lease expires cannot commit completion with a stale fencing token.

## Trust and data boundaries

- Queue messages contain only tenant/project/plan/task references and an idempotency key; no prompts, credentials or model output.
- Authenticated tenant/project identity must be supplied by the trusted application layer.
- executeTask is injected by the trusted composition root and must load task input from an authorized store.
- Fencing protects task-state completion; downstream side effects must also accept idempotency keys or fencing tokens.
- Redis is transport, not the source of truth. PostgreSQL owns task state and claims.

## Operational requirements not included

- No live Redis or PostgreSQL server was provisioned or contacted.
- No production credentials or migrations were used.
- A production relay scheduler, worker process supervisor, heartbeat renewal loop, graceful shutdown, retry/backoff policy and dead-letter workflow remain to be integrated.
- The selected Redis client version must be integration-tested for its exact Streams response shape and command signatures.
- Real PostgreSQL tests must verify RLS and concurrent claims with the intended non-owner application role.
- Secrets, task input and output storage, encryption, retention, backups, monitoring and deployment remain separate controls.

## Acceptance

Run npm test in runtime. Before production, add isolated Redis/PostgreSQL integration tests, concurrent duplicate-delivery tests, crash-injection tests at each outbox boundary, and downstream idempotency tests.
