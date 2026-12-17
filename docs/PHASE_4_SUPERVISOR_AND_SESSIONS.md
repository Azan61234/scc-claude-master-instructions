# Phase 4 — Supervisor & Specialist Sessions

## Delivered in this branch

- A bounded specialist session manager with unique active session IDs, capacity limits, caller cancellation, timeouts and guaranteed slot cleanup.
- A deterministic DAG supervisor with dependency validation, cycle detection, bounded plan size and bounded concurrency.
- Dependency outputs are passed only to explicitly dependent tasks.
- Failed dependencies block downstream tasks; fail-fast behavior is configurable.
- Unit tests cover capacity, cancellation, duplicate IDs, dependency order, cycles and failure propagation.

## Deliberate boundaries

- The supervisor does not choose model tiers, invent specialists, or call Anthropic directly.
- A trusted resolver/composition root must map specialist IDs to approved execution functions.
- Tool calls remain subject to the existing allowlist and payload-bound approval layer.
- No arbitrary model-generated plan should be executed without deterministic validation and policy checks.
- Session state is in-memory and ephemeral. Durable task/session persistence, distributed locks, queueing, cross-process concurrency and crash recovery are not included.
- This is bounded orchestration, not 1,000 concurrent agents.

## Integration sequence

1. Resolve the requested specialist against the validated registry.
2. Apply model routing and task budget policy.
3. Build a bounded plan with explicit dependencies.
4. Execute through the session manager and supervisor.
5. Route any proposed tool calls through the existing tool registry and approval gate.
6. Persist approved task/memory state through the trusted application layer.
7. Record evaluation and cost telemetry.

## Verification boundary

Tests are deterministic and local. No live provider calls, database connections, production tools, queues or deployment operations occur.
