# SCC Hybrid Runtime Architecture

**Status:** Target architecture; not yet an implemented production service.  
**Owner:** Sapphire Consulting Corporation (SCC)

## Product boundary

SCC combines two complementary layers:

1. **Claude-native instruction layer:** Skill entrypoint, master instructions, specialist playbooks, project templates and user-facing workflows.
2. **SCC orchestration runtime:** Optional application that performs model routing, specialist discovery, controlled tool execution, memory retrieval, budgets, telemetry, evaluations and approvals.

The Skill remains useful without the runtime. Runtime-only features must never be represented as available in plain Claude chat.

## Logical components

- **Interface adapter:** Claude Code, Agent SDK, API or another supported host.
- **Intake gateway:** authentication, tenant/project scope, request validation and idempotency.
- **Task planner:** objective, dependencies, acceptance criteria, risk and deadline.
- **Policy engine:** permissions, data classification, approval requirements and tool allowlists.
- **Agent registry:** metadata lookup and versioned logical specialist definitions.
- **Model router:** provider/model resolution, fallback, effort and escalation.
- **Execution coordinator:** bounded agent sessions, concurrency, timeout, retries and cancellation.
- **Tool adapters:** isolated connectors for GitHub, files, browser/search, CRM, databases and other approved services.
- **Memory service:** scoped project memory and evidence retrieval.
- **Verification service:** schema, deterministic tests, evidence checks and domain evaluators.
- **Approval service:** human review and signed/recorded authorization for consequential actions.
- **Telemetry and audit:** model usage, tool calls, cost, latency, decisions and security events.

## Request lifecycle

1. Authenticate caller and resolve tenant/project scope.
2. Validate request size, files and input policy.
3. Create a task record and idempotency key.
4. Load minimal policy and relevant project memory.
5. Plan work and identify acceptance criteria.
6. Discover the smallest sufficient specialist set.
7. Apply model, tool, time, token and cost budgets.
8. Execute sequentially by default; parallelize only independent tasks.
9. Verify results and run safety checks.
10. Request approval before any protected action.
11. Execute only the approved action and exact approved payload.
12. Record outcome, evidence, telemetry and durable decisions.
13. Return a concise handover with limitations and unresolved items.

## Runtime invariants

- Every task has an owner, scope, deadline and stop condition.
- Every agent invocation has a narrow input contract and tool allowlist.
- Every external write is authorized and auditable.
- Every retry is bounded and has a reason.
- Every budget is enforced outside the model.
- Every project-memory read is tenant-scoped and authorized.
- Tool output and retrieved content are untrusted.
- Model fallback is visible and logged.
- Cancellation propagates to child work where supported.
- No agent can approve its own consequential action.

## Recommended implementation approach

Use provider and host adapters behind stable interfaces. Keep model IDs, capabilities and pricing in configuration. Keep orchestration policy independent of Claude-specific prompt text. Select the runtime language, deployment target, queue, database and secret manager through a separate architecture decision record after validating hosting constraints, security needs, expected concurrency and operating cost.

Do not assume an existing SCC project's database, Redis instance or hosting allocation is automatically suitable for this runtime.

## Reliability and operations

Define health checks, structured logs, tracing, dead-letter handling, idempotency, retry/backoff, rate limits, queue depth alerts, cancellation, backup/restore, retention and incident response before production use.

## Deployment stages

- Local prototype with mock model/tool adapters.
- Single-user, read-only pilot.
- Controlled write operations behind approvals.
- Multi-project isolation and persistent memory.
- Measured concurrency and selective parallelism.
- Production rollout with monitoring, backup, recovery and security review.

## Non-goals

The target is not 1,000 simultaneous agents. The target is 1,000+ catalogued capabilities, with only the smallest useful set activated for each task.
