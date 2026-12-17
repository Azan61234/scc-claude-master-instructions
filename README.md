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

SCC combines Claude-native Skills and specialist instructions with an optional SCC runtime for model routing, agent discovery, memory, execution controls, evaluation and telemetry.

- [Intelligent Agent Orchestration](docs/INTELLIGENT_AGENT_ORCHESTRATION.md)
- [Model Routing Policy](docs/MODEL_ROUTING_POLICY.md)
- [Agent Registry & Taxonomy](docs/AGENT_REGISTRY_AND_TAXONOMY.md)
- [Core Agent Registry](registry/core-agents.json)
- [Agent Definition Schema](schemas/agent-definition.schema.json)
- [Memory & Context Architecture](docs/MEMORY_AND_CONTEXT_ARCHITECTURE.md)
- [Evaluation & Benchmarking](docs/EVALUATION_AND_BENCHMARKING.md)
- [Phase 3 Memory & Evaluation Implementation](docs/PHASE_3_MEMORY_AND_EVALUATION.md)
- [Hybrid Runtime Architecture](docs/HYBRID_RUNTIME_ARCHITECTURE.md)
- [Security Threat Model](docs/SECURITY_THREAT_MODEL.md)
- [Implementation Roadmap](docs/IMPLEMENTATION_ROADMAP.md)
- [Example Model Catalogue](config/model-catalog.example.json) — dated API ID examples; verify before deployment.

The current registry is a starter set of logical specialists, not 1,000 running agents. Expand it only when distinct capabilities, permissions and evaluations justify new entries.

## Optional runtime foundation

The `runtime/` package includes deterministic specialist discovery, model-tier routing, token budgets, payload-bound approvals, an Anthropic Messages API adapter, allowlisted tool contracts, tenant-scoped memory, bounded specialist orchestration, PostgreSQL task state, Redis coordination and a transactional outbox/worker foundation. Model tool calls remain pending until explicitly dispatched through policy checks. Distributed execution is at-least-once and still requires real infrastructure integration tests and production operations controls.

Requirements: Node.js 22+.

```bash
node scripts/validate-agent-registry.mjs
node --test tests/*.test.mjs
cd runtime
npm test
```

GitHub Actions validates the registry and runs the runtime tests on relevant changes.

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

## Claude Skill ZIP

Package `SKILL.md` and the supporting files it references at the ZIP root, preserving required directory paths. Keep client-specific context separate from global standards.

## SCC service scope

Website development (WordPress, Shopify, WooCommerce and custom apps), eCommerce, UI/UX, branding, graphic design, SEO/AEO/GEO, ERP/CRM, AI agents and workflow automation, 3D web experiences, motion design, VFX and animated video.

## Non-negotiable controls

- Never invent research, metrics, sources, capabilities or test results.
- Separate verified facts, assumptions, estimates and recommendations.
- Protect secrets, credentials, personal data and client information.
- Obtain explicit approval before production deployment, publishing, sending campaigns, spending money, modifying production data or taking irreversible actions.
- Prefer secure, maintainable and measurable solutions over unnecessary complexity.
- A Skill provides instructions; it does not itself switch models, spawn background agents or enforce runtime budgets.

See [CHANGELOG.md](CHANGELOG.md) for version history.
