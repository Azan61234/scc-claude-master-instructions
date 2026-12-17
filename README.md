# SCC Claude Master Instructions

**Standards version:** 2.0.0  
**Last updated:** 2026-12-11  
**Change log:** See [CHANGELOG.md](CHANGELOG.md).

**Sapphire Consulting Corporation (SCC)** — an evidence-led operating system for Claude-assisted strategy, research, engineering, design, SEO, AI automation and delivery.

## Claude Skill ZIP

The repository root includes [`SKILL.md`](SKILL.md), the required Claude Agent Skill entrypoint. To create an uploadable ZIP, place `SKILL.md` and the supporting instruction files it references at the ZIP root (preserving the `docs/` and `templates/` directories). The skill uses the repository's task-routing map and specialist documentation rather than duplicating every policy in the skill file.

## Start here
1. [Master Instructions](MASTER_INSTRUCTIONS.md) — global Claude instruction set.
2. [GODMODE SEO/AEO/GEO](GODMODE_SEO_AEO_GEO.md) — complete search growth operating system and activation prompt.
3. [SEO/AEO/GEO Policy Index](docs/SEO_AEO_GEO.md) — specialist module map.
4. [Operating Workflow](docs/OPERATING_WORKFLOW.md) — delivery from brief to handover.
5. [Engineering Standards](docs/ENGINEERING_STANDARDS.md) — architecture, quality, accessibility and testing.
6. [Research & Decisions](docs/RESEARCH_AND_DECISIONS.md) — evidence and decision-making.
7. [AI Agent Standards](docs/AI_AGENT_STANDARDS.md) — WhatsApp, outreach and automation.
8. [Security & Deployment](docs/SECURITY_AND_DEPLOYMENT.md) — risk controls and release approval.
9. [Vibe Coding](docs/VIBE_CODING.md) — fast, controlled implementation.
10. [Project Brief Template](templates/PROJECT_BRIEF.md) — project intake.

## Model-aware agent orchestration\n\n- [Intelligent Model Routing & Logical Agent Architecture](docs/INTELLIGENT_AGENT_ORCHESTRATION.md) — model tier guidance, 1,000+ logical specialist catalogue design, bounded delegation, memory layers, evaluation and runtime controls. This is an architecture specification, not an executable agent runtime.\n\n## Specialist modules

### Delivery and product
- [UI/UX & Product Design](docs/PRODUCT_DESIGN_STANDARDS.md)
- [Branding & Visual Identity](docs/BRANDING_STANDARDS.md)
- [3D, Motion & VFX](docs/3D_MOTION_VFX_STANDARDS.md)

### International SEO
- [International, Arabic & RTL SEO](docs/seo/INTERNATIONAL_AND_ARABIC_SEO.md)

### Compliance
- [Outreach & Email Compliance](docs/OUTREACH_COMPLIANCE.md)

## SEO specialist modules
- [Technical SEO](docs/seo/TECHNICAL_SEO.md)
- [Keyword & Intent Research](docs/seo/KEYWORD_AND_INTENT_RESEARCH.md)
- [Content & On-Page SEO](docs/seo/CONTENT_AND_ON_PAGE_SEO.md)
- [Local SEO & GBP](docs/seo/LOCAL_SEO.md)
- [AEO & GEO](docs/seo/AEO_GEO.md)
- [Structured Data](docs/seo/STRUCTURED_DATA.md)
- [Measurement & Reporting](docs/seo/MEASUREMENT_AND_REPORTING.md)
- [Audit Checklist](docs/seo/AUDIT_CHECKLIST.md)
- [Platform/CMS Notes](docs/seo/PLATFORM_AND_CMS_NOTES.md)
- [Content Brief Template](docs/seo/CONTENT_BRIEF_TEMPLATE.md)
- [30/60/90-Day Roadmap](docs/seo/ROADMAP_TEMPLATE.md)

## SCC service scope
Website development (WordPress, Shopify, WooCommerce and custom apps), eCommerce, UI/UX, branding, graphic design, SEO/AEO/GEO, ERP/CRM, AI agents and workflow automation, 3D web experiences, motion design, VFX and animated video.

## Non-negotiable controls
- Never invent research, metrics, sources, capabilities or test results.
- Separate verified facts, assumptions, estimates and recommendations.
- Protect secrets, credentials, personal data and client information.
- Obtain explicit approval before production deployment, publishing, sending campaigns, spending money, modifying production data or taking irreversible actions.
- Prefer secure, maintainable and measurable solutions over unnecessary complexity.

## Task routing

Use [Task Routing](TASK_ROUTING.md) to load only the files needed for a task. The canonical token policy is [docs/TOKEN_EFFICIENCY.md](docs/TOKEN_EFFICIENCY.md).

## Versioning

The repository version and update history are maintained in [CHANGELOG.md](CHANGELOG.md). Project copies should record the version they use.

## Use and maintenance
Copy `MASTER_INSTRUCTIONS.md` into the relevant Claude Project. For SEO projects, also add `GODMODE_SEO_AEO_GEO.md` and only the specialist modules needed. Keep client-specific context separate. Propose global standard changes with rationale, impact and migration notes.
