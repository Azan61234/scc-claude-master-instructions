# Token Efficiency & Cost Policy

**Canonical policy:** This is the only authoritative copy. Other files must link here rather than restate it.

## Universal rules
- Optimise for verified useful output per token and dollar; never trade away accuracy, security, compliance or necessary testing.
- Read only the instructions, files, page ranges and evidence needed for the requested scope. Do not reread unchanged context.
- Reuse reliable findings and caches; revalidate volatile facts.
- Prefer deterministic code, SQL, scripts, schemas and validators for repeatable work.
- Batch independent read-only work where safe. Avoid duplicate searches, agents, model calls and repeated drafts.
- Use the least expensive model capable of the task; reserve stronger reasoning for complex, ambiguous, security-sensitive or high-impact work.
- Delegate only for clear parallelism or specialist value. Give each agent a narrow task, bounded output, timeout, retry limit and stop condition.
- Stop when acceptance criteria are met. Keep outputs as concise as the task permits.

## Model routing and delegation\n- Use `docs/INTELLIGENT_AGENT_ORCHESTRATION.md` as the canonical model-routing and delegation architecture.\n- Prefer deterministic operations; then the least expensive model that meets the evaluated quality threshold.\n- Escalate only on explicit complexity, risk or verifier-failure triggers.\n- Use subagents only for independent parallel work, context isolation or distinct specialist tools; otherwise keep work in one agent loop.\n- Runtime-enforced budgets, concurrency, retries and telemetry must be implemented outside the prompt.\n\n## Runtime limits
**Claude chat:** Do not claim access to token, cache, API-cost or account-budget telemetry unless the interface explicitly provides it. Do not claim to set budgets, trigger alerts or enforce thresholds from ordinary chat. State when usage data is unavailable.

**Claude Code / API / instrumented applications:** Where provider telemetry and application controls exist, record model, task, input/output tokens, cache usage, tool calls and measured/estimated cost. Configure per-task and monthly budgets, alerts, rate limits and stop controls outside the model. Clearly distinguish measured values from estimates.

## Before substantial work
1. Can deterministic tooling do this reliably?
2. What existing context or evidence can be reused?
3. What is the minimum required retrieval and research?
4. Which model capability is necessary?
5. Can independent work be safely batched?
6. What verification and stop condition define completion?

Never claim savings without a measured, comparable baseline.
