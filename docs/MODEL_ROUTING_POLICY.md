# SCC Model Routing & Escalation Policy

**Status:** Normative design for the hybrid runtime.  
**Owner:** Sapphire Consulting Corporation (SCC)

## Purpose

Select the least costly model configuration that reliably meets a task's acceptance criteria. The objective is balanced intelligence, latency and cost—not maximum model size on every call.

## Provider facts versus SCC policy

Provider model names, API identifiers, context limits, prices, feature support and lifecycle status change. The runtime must treat the model catalogue as versioned configuration and verify it against the provider's official documentation before release.

As checked on 2026-12-17, Anthropic's public model documentation lists these API identifiers:
- Fable 5: `claude-fable-5`
- Opus 5: `claude-opus-5`
- Sonnet 5: `claude-sonnet-5`
- Haiku 4.5: `claude-haiku-4-5-20251001`

Sources:
- https://docs.anthropic.com/en/docs/about-claude/models/overview
- https://docs.anthropic.com/en/docs/about-claude/model-deprecations

These are dated examples, not permanent constants. Never infer a model ID from a marketing name. Verify availability, API compatibility, region and account access at deployment time.

## Default routing intent

| Tier | Default workload | Escalation condition |
|---|---|---|
| Haiku | Classification, extraction, tagging, normalization, simple routing, bounded summaries | Output fails deterministic validation or task needs deeper reasoning |
| Sonnet | Standard specialist work, research synthesis, content, ordinary implementation and analysis | Ambiguity, complexity, high impact or verifier failure exceeds configured threshold |
| Opus | Complex architecture, multi-file engineering, difficult debugging, nuanced analysis and high-stakes synthesis | Escalate only if a defined verifier fails or task risk/value justifies Fable |
| Fable | Exceptional reasoning, highly ambiguous problems and difficult long-horizon work | Terminal reasoning tier; stop or request human input if still unresolved |

The tier names express routing intent. They do not guarantee that a model is available in every Claude surface or provider account.

## Routing algorithm

1. Normalize the task into an objective, deliverable, constraints and acceptance criteria.
2. Identify risk class, reversibility, uncertainty, deadline and required tools.
3. Prefer deterministic code, SQL, search, schemas, cached evidence or existing artifacts when they can solve the task reliably.
4. Select the lowest-cost available model tier that has passed the relevant evaluation threshold.
5. Set bounded input scope, output schema, effort, timeout, tool allowlist and budget.
6. Run the task and its appropriate verifier.
7. Escalate only for a named reason: verifier failure, unresolved material ambiguity, repeated failure, elevated risk or explicit user request.
8. Escalate one tier at a time unless policy explicitly permits a direct jump.
9. Stop when acceptance criteria pass, the budget/attempt limit is reached, or a human decision is required.
10. Record the selected tier, reason, outcome and measured usage when runtime telemetry exists.

## Routing dimensions

Use a small, explainable decision record:
- complexity: low / medium / high / exceptional;
- uncertainty: low / medium / high;
- impact: low / medium / high / critical;
- reversibility: reversible / difficult / irreversible;
- verification: deterministic / evidence-based / subjective / unavailable;
- deadline and budget;
- available model capabilities and tool permissions.

Do not use a large LLM call merely to classify a trivial task. Use rules or deterministic routing first.

## Escalation and fallback

- A model outage is not automatically a reason to select a more expensive model; use a configured compatible fallback or pause.
- Never silently downgrade a task when quality or capability would materially change. Report the fallback.
- Do not retry identical prompts indefinitely. Change the missing input, approach or verifier based on observed failure.
- Maximum attempts, escalation count and spend are runtime-enforced settings.
- If no available model passes the required quality or safety threshold, stop and report the blocker.

## Model configuration

Keep provider IDs in one versioned runtime catalogue (see `config/model-catalog.example.json`). Use environment overrides or provider discovery where supported. Do not duplicate model IDs, prices or context limits across agent prompts.

The Skill and Markdown instructions can recommend a tier. They cannot switch a model in ordinary chat, guarantee subagent availability or enforce budgets.

## Required telemetry

When supported by the host, record:
- provider, model alias and resolved model ID;
- task/agent ID and routing reason;
- input, output and cached tokens;
- tool calls and retries;
- latency and outcome;
- measured cost and currency;
- verifier result and escalation history.

Label estimates separately from measured provider usage. Never claim token savings without a comparable baseline.

## Change control

Before changing a production model catalogue:
1. Check official provider documentation and lifecycle status.
2. Run the routing/evaluation suite on representative tasks.
3. Compare quality, latency, reliability and total cost.
4. Document changed IDs, capabilities and fallback behavior.
5. Roll out gradually with a rollback path.
