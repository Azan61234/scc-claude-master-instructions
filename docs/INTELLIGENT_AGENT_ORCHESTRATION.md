# SCC Intelligent Agent Orchestration

**Status:** Hybrid target architecture; runtime implementation is phased.  
**Owner:** Sapphire Consulting Corporation (SCC)

## 1. Vision

Provide 1,000+ discoverable logical specialist capabilities under one intelligent governance layer, while activating only the smallest set required for each task.

The objective is balanced intelligence, speed and cost. Agent count, number of parallel sessions and model prestige are not success metrics. Verified task outcomes per token and dollar are.

## 2. Two-layer operating model

**Claude-native layer**
- Skill entrypoint and master instructions.
- Specialist playbooks and task routing.
- User-directed workflows and approval guidance.
- Portable use in supported Claude surfaces.

**SCC runtime layer**
- Actual model routing and provider adapters.
- Agent registry discovery and session orchestration.
- Runtime-enforced budgets, concurrency, retries and cancellation.
- Scoped project memory and evidence retrieval.
- Tool permissions, approval service and audit trail.
- Evaluation, telemetry and operational monitoring.

The repository's Skill remains useful without the runtime. Never claim runtime-only features are active in plain Claude chat.

## 3. Canonical architecture modules

| Concern | Canonical document or artifact |
|---|---|
| Model tiers and escalation | [Model Routing Policy](MODEL_ROUTING_POLICY.md) |
| Logical specialists and taxonomy | [Agent Registry](AGENT_REGISTRY_AND_TAXONOMY.md) |
| Machine-readable starter definitions | [Core Registry](../registry/core-agents.json) |
| Registry contract | [JSON Schema](../schemas/agent-definition.schema.json) |
| Memory and context | [Memory Architecture](MEMORY_AND_CONTEXT_ARCHITECTURE.md) |
| Evaluation and benchmarking | [Evaluation Framework](EVALUATION_AND_BENCHMARKING.md) |
| Runtime components | [Hybrid Runtime](HYBRID_RUNTIME_ARCHITECTURE.md) |
| Security and trust boundaries | [Threat Model](SECURITY_THREAT_MODEL.md) |
| Delivery phases | [Implementation Roadmap](IMPLEMENTATION_ROADMAP.md) |
| Token and cost policy | [Canonical Token Policy](TOKEN_EFFICIENCY.md) |

## 4. Orchestration pattern

Use a bounded supervisor pattern:

1. Intake classifies the requested outcome, constraints and risk.
2. Planner defines dependencies, acceptance criteria and stop conditions.
3. Registry discovery selects the smallest sufficient specialist set.
4. Model router selects the least costly tier that meets the quality threshold.
5. Specialists execute narrow contracts with explicit tool scopes.
6. Verifiers check evidence, schemas, tests and safety requirements.
7. Synthesiser combines verified results and removes duplication.
8. Human approval authorises consequential external actions.
9. Runtime records outcome, evidence, telemetry and durable decisions.

Run sequentially by default. Parallelise only independent tasks or work that benefits from isolated context or distinct tools. Avoid agent-to-agent conversations and duplicate independent solving unless the expected verification value justifies the cost.

## 5. Delegation contract

Every specialist invocation must define:
- one objective and bounded scope;
- exact input references rather than copied conversation history;
- required output schema and maximum length;
- permitted tools and data scope;
- preferred model tier and escalation conditions;
- time, token/cost and retry budgets;
- acceptance criteria, verifier and stop condition.

Return concise findings, evidence references, decisions, changed files, tests, risks and unresolved questions. Do not request or expose hidden chain-of-thought; use concise rationale and verifiable evidence.

## 6. Scale policy

Start with the validated starter registry and expand only when a new role has a distinct outcome, permission boundary, tool need or evaluation method. Merge overlapping roles. Version and review every definition. The 1,000+ target is a catalogue coverage goal, not a concurrency target.

## 7. Release rule

No capability is production-ready solely because its prompt exists. Require a defined contract, least-privilege permissions, evaluation cases, acceptable quality/safety results, budget controls, failure handling and an accountable owner.

For implementation order and exit criteria, follow [Implementation Roadmap](IMPLEMENTATION_ROADMAP.md).
