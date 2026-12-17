# SCC Agent Registry & Specialist Taxonomy

**Status:** Registry design and authoring standard.  
**Owner:** Sapphire Consulting Corporation (SCC)

## Design goal

Support 1,000+ discoverable logical specialist capabilities under one governance layer without creating 1,000 always-on model sessions or 1,000 duplicated prompt files.

A **logical agent** is a versioned capability definition: a narrow role, task contract, tool profile, permission boundary, model preference and verifier. A logical agent becomes an executing session only when a configured runtime invokes it.

## Registry-first architecture

The registry is the source of truth for specialist discovery. Each entry must have:
- stable ID and display name;
- domain and concise purpose;
- accepted task types and exclusions;
- required input fields and output contract;
- allowed tools and data scope;
- model tier preference and escalation rule;
- risk class and approval requirements;
- verifier/evaluation reference;
- owner, version and lifecycle status.

Schema: `schemas/agent-definition.schema.json`.  
Starter registry: `registry/core-agents.json`.

## Agent creation rule

Create a new logical agent only when at least one is true:
- it owns a distinct outcome or specialist method;
- it requires a different tool or data permission boundary;
- it needs a materially different evaluation method;
- it is independently reusable across multiple workflows.

Do not create separate agents for superficial title variations, minor prompt differences or each individual tool. Prefer capability composition and reusable templates.

## Taxonomy

The registry can grow across these domains:

1. Executive strategy and business operations.
2. Product management, discovery and requirements.
3. Research, evidence and market intelligence.
4. Software architecture and engineering.
5. Frontend, backend, mobile and platform engineering.
6. Data engineering, databases, analytics and reporting.
7. QA, testing, reliability and performance.
8. Security, privacy, governance and compliance.
9. Technical SEO, content SEO, local SEO, AEO and GEO.
10. Content strategy, copywriting and communications.
11. UI/UX, accessibility and conversion design.
12. Branding, graphic design and creative direction.
13. 3D, motion, animation, video and VFX.
14. CRM, ERP, sales operations and customer support.
15. AI agents, orchestration, automation and integration engineering.
16. Finance operations, procurement and project controls.
17. Documentation, enablement and knowledge management.
18. Industry-specific capabilities added only when validated by demand.

Each domain can contain subdomains, capabilities and workflow variants. The taxonomy is not a mandate to instantiate every possible role.

## Discovery and activation

1. Classify the requested outcome and required capabilities.
2. Search registry metadata, not every agent prompt.
3. Select the smallest sufficient set of agents.
4. Load only selected definitions and their referenced specialist modules.
5. Validate tool permissions and input contracts before invocation.
6. Execute sequentially by default; parallelize independent tasks only.
7. Verify outputs and consolidate duplicates.
8. Record usage and registry feedback.

## Naming and lifecycle

Use stable IDs such as `seo.technical.audit` or `engineering.api.integration`. IDs must be lowercase, dot-separated and never reused for a different capability.

Statuses:
- `draft`: proposed, not approved for runtime use;
- `active`: reviewed and available;
- `deprecated`: replaced; retain for migration;
- `disabled`: unavailable due to risk, failure or policy.

Every registry change requires schema validation, duplicate-ID checks and an owner/reviewer. Version agent definitions independently from the overall repository.

## Quality bar

An agent is not production-ready until it has:
- a clear task boundary and exclusions;
- a least-privilege tool profile;
- a typed input/output contract;
- a measurable evaluation case;
- a stop condition and failure behavior;
- an identified owner and version.

Agent count is not a success metric. Coverage, reuse, task success, cost, latency and safety are.
