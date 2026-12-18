# Phase 6.1 — Worker Process Supervision

## Delivered

- Bounded worker-loop concurrency with configurable limits.
- Pending-message recovery is attempted before fresh queue reads.
- Adapter-neutral poll/recovery contracts; Redis response parsing stays in the adapter.
- Handler failures are reported without terminating the entire worker loop.
- Abort-driven graceful shutdown stops new claims and waits for in-flight handlers to settle.
- Contract tests cover concurrency, recovery ordering, handler failure isolation and shutdown draining.

## Integration contract

Provide `poll({ signal })` and optional `recoverPending({ signal })` functions that return normalized arrays of message envelopes. Provide `handle(message, { signal })` that delegates to the Phase 6 task worker. The supervisor does not acknowledge messages itself; the task worker remains responsible for persisting terminal state before acknowledgement.

## Operational boundaries

- This is a process-loop primitive, not a daemon, service manager or deployment.
- The injected poll function must honor AbortSignal and use bounded blocking reads.
- In-flight handlers must honor AbortSignal or have their own hard execution deadlines; graceful shutdown waits for them.
- The task worker now renews its PostgreSQL lease automatically at a bounded interval while execution is active. A failed/expired renewal aborts the task signal and prevents stale completion or queue acknowledgement.
- Retry/backoff, dead-letter routing, real Redis/PostgreSQL integration tests and process restart policy remain outstanding.
- No live infrastructure or production credentials were used.
