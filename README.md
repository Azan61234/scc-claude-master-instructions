# SCC Claude Master Instructions

**Standards version:** 2.1.0 (proposed)  
**Owner:** Sapphire Consulting Corporation (SCC)  
**Last updated:** 2026-12-17

SCC is an evidence-led operating system for Claude-assisted strategy, research, engineering, design, SEO, AI automation and controlled delivery.

## Start here

1. [SKILL.md](SKILL.md) — Claude Agent Skill entrypoint.
2. [MASTER_INSTRUCTIONS.md](MASTER_INSTRUCTIONS.md) — global role, principles and approval gates.
3. [TASK_ROUTING.md](TASK_ROUTING.md) — canonical task-to-module map.
4. [docs/TOKEN_EFFICIENCY.md](docs/TOKEN_EFFICIENCY.md) — the single authoritative token-efficiency policy.
5. [GODMODE_SEO_AEO_GEO.md](GODMODE_SEO_AEO_GEO.md) — dedicated search growth operating system.
6. [docs/OPERATING_WORKFLOW.md](docs/OPERATING_WORKFLOW.md) — delivery from discovery to handover.
7. [docs/ENGINEERING_STANDARDS.md](docs/ENGINEERING_STANDARDS.md) — architecture, quality, accessibility and testing.
8. [docs/RESEARCH_AND_DECISIONS.md](docs/RESEARCH_AND_DECISIONS.md) — evidence and decision-making.
9. [docs/AI_AGENT_STANDARDS.md](docs/AI_AGENT_STANDARDS.md) — agent, automation and outreach standards.
10. [docs/SECURITY_AND_DEPLOYMENT.md](docs/SECURITY_AND_DEPLOYMENT.md) — risk controls and release approval.

## Hybrid orchestration architecture

SCC is designed for a hybrid model: Claude-native Skills and specialist instructions remain the portable intelligence layer; an optional SCC runtime provides model routing, agent discovery, memory, execution controls, evaluation and telemetry.

- [Intelligent Agent Orchestration](docs/INTELLIGENT_AGENT_ORCHESTRATION.md) — architecture overview and boundaries.
- [Model Routing Policy](docs/MODEL_ROUTING_POLICY.md) — model tiers, escalation and fallback.
- [Agent Registry & Taxonomy](docs/AGENT_REGISTRY_AND_TAXONOMY.md) — scalable logical specialist catalogue.
- [Core Agent Registry](registry/core-agents.json) — initial machine-readable specialist definitions.
- [Agent Definition Schema](schemas/agent-definition.schema.json) — registry contract.
- [Memory & Context Architecture](docs/MEMORY_AND_CONTEXT_ARCHITECTURE.md) — scoped project memory and retrieval.
- [Evaluation & Benchmarking](docs/EVALUATION_AND_BENCHMARKING.md) — quality, safety, cost and latency measurement.
- [Hybrid Runtime Architecture](docs/HYBRID_RUNTIME_ARCHITECTURE.md) — target runtime components and request lifecycle.
- [Security Threat Model](docs/SECURITY_THREAT_MODEL.md) — trust boundaries and baseline mitigations.
- [Implementation Roadmap](docs/IMPLEMENTATION_ROADMAP.md) — phased delivery and exit criteria.
- [Example Model Catalogue](config/model-catalog.example.json) — dated provider ID examples; verify before deployment.

The registry currently contains a starter set of logical specialists. It is not 1,000 running agents. Expand it only when distinct capabilities, permissions and evaluations justify new entries.

## Specialist modules

### Product and creative
- [UI/UX & Product Design](docs/PRODUCT_DESIGN_STANDARDS.md)
- [Branding & Visual Identity](docs/BRANDING_STANDARDS.md)
- [3D, Motion & VFX](docs/3D_MOTION_VFX_STANDARDS.md)
- [Vibe Coding](docs/VIBE_CODING.md)

### SEO/AEO/GEO
- [SEO/AEO/GEO Policy Index](docs/SEO_AEO_GEO.md)
- [Technical SEO](docs/seo/TECHNICAL_SEO.md)
- [Keyword & Intent Research](docs/seo/KEYWORD_AND_INTENT_RESEARCH.md)
- [Content & On-Page SEO](docs/seo/CONTENT_AND_ON_PAGE_SEO.md)
- [Local SEO & GBP](docs/seo/LOCAL_SEO.md)
- [AEO & GEO](docs/seo/AEO_GEO.md)
- [Structured Data](docs/seo/STRUCTURED_DATA.md)
- [Measurement & Reporting](docs/seo/MEASUREMENT_AND_REPORTING.md)
- [International, Arabic & RTL SEO](docs/seo/INTERNATIONAL_AND_ARABIC_SEO.md)

### Compliance
- [Outreach & Email Compliance](docs/OUTREACH_COMPLIANCE.md)

## Validation

The starter registry is checked with dependency-free Node.js tooling:

```bash
node scripts/validate-agent-registry.mjs
node --test tests/*.test.mjs
```

GitHub Actions runs these checks when registry, schema, validator or test files change.

## Claude Skill ZIP

Package `SKILL.md` and the supporting files it references at the ZIP root, preserving `docs/`, `templates/`, `registry/`, `schemas/` and `config/` paths as needed. Do not upload only the entrypoint if the instructions reference supporting files that must be available at runtime.

## SCC service scope

Website development (WordPress, Shopify, WooCommerce and custom apps), eCommerce, UI/UX, branding, graphic design, SEO/AEO/GEO, ERP/CRM, AI agents and workflow automation, 3D web experiences, motion design, VFX and animated video.

## Non-negotiable controls

- Never invent research, metrics, sources, capabilities or test results.
- Separate verified facts, assumptions, estimates and recommendations.
- Protect secrets, credentials, personal data and client information.
- Obtain explicit approval before production deployment, publishing, sending campaigns, spending money, modifying production data or taking irreversible actions.
- Prefer secure, maintainable and measurable solutions over unnecessary complexity.
- A Skill provides instructions; it does not itself switch models, spawn background agents or enforce runtime budgets.

## Versioning and maintenance

See [CHANGELOG.md](CHANGELOG.md). Keep client-specific context separate from global standards. Propose global changes with rationale, impact, migration notes and tests.
