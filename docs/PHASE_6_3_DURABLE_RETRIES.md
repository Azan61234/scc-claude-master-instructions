# Phase 6.3 — Durable retries and dead-letter state

## Design

PostgreSQL is authoritative for task status, attempt count, retry eligibility, and terminal dead-letter state. Redis Streams carries task references only. Delivery remains at-least-once.

- Retryable failures use bounded exponential backoff with configurable base/max delay and injectable jitter.
- The task update and retry outbox insertion occur in one PostgreSQL transaction.
- The relay joins outbox rows to the task ledger and publishes only queued tasks whose `next_attempt_at` is due.
- Permanent failures enter `dead_lettered` immediately. Retryable failures enter that state when the configured task attempt limit is exhausted.
- Retry outbox idempotency keys are derived from the original key and attempt number.
- Worker completion, retry and dead-letter writes require the current worker owner, fencing token, running state and unexpired lease.
- Error persistence is limited to bounded error codes and categories; raw messages, prompts and outputs are excluded.

## Migration

Apply `runtime/migrations/006_durable_retries.sql` after migrations 001–005. The default maximum is five claims per task. The application database role must retain the existing non-owner, non-superuser, non-BYPASSRLS requirements.

## Operational semantics

A retry transaction commits the queued task state and its outbox event together. If Redis publication fails or the relay crashes, the outbox lease expires and the event can be published later. A duplicate message is still harmless only when the consumer claims the task through PostgreSQL and downstream side effects enforce idempotency/fencing.

Dead-letter state is stored in PostgreSQL, not a Redis DLQ. Reprocessing a dead-lettered task requires an explicit trusted operator action and must not be performed by a model-generated request.

## Verification boundary

Unit tests cover failure classification and deterministic backoff. Fake-pool tests do not prove PostgreSQL locking, RLS, transaction atomicity, or concurrent worker correctness. Before production, add PostgreSQL + Redis integration tests for due-time gating, duplicate publication, crash after retry commit, lease expiry, fencing, attempt exhaustion and RLS under a non-owner role.
