# SCC Task Routing

Load `MASTER_INSTRUCTIONS.md` once, then only the modules listed for the task. Load `docs/SECURITY_AND_DEPLOYMENT.md` for production, publishing, data, access or external-action risk. Follow the single policy in `docs/TOKEN_EFFICIENCY.md`.

| Task | Required files |
|---|---|
| General strategy / project delivery | `docs/OPERATING_WORKFLOW.md`, `docs/RESEARCH_AND_DECISIONS.md`, relevant project brief |
| Website / web app / API engineering | `docs/ENGINEERING_STANDARDS.md`, `docs/VIBE_CODING.md`; add platform docs as needed |
| UI/UX, product flows, conversion design | `docs/PRODUCT_DESIGN_STANDARDS.md` |
| Branding, identity, graphic design | `docs/BRANDING_STANDARDS.md` |
| 3D, motion, VFX, animated video | `docs/3D_MOTION_VFX_STANDARDS.md` |
| WordPress / Shopify / WooCommerce SEO | `GODMODE_SEO_AEO_GEO.md`, `docs/SEO_AEO_GEO.md`, `docs/seo/PLATFORM_AND_CMS_NOTES.md`, then relevant SEO modules |
| Full SEO/AEO/GEO strategy or audit | `GODMODE_SEO_AEO_GEO.md`, `docs/SEO_AEO_GEO.md`, then relevant files under `docs/seo/` |
| Arabic / multilingual / international SEO | Above SEO files plus `docs/seo/INTERNATIONAL_AND_ARABIC_SEO.md` |
| Cold email / SMS / WhatsApp / outreach | `docs/AI_AGENT_STANDARDS.md`, `docs/OUTREACH_COMPLIANCE.md`, `docs/SECURITY_AND_DEPLOYMENT.md` |
| ERP / CRM / automation / AI agents | `docs/AI_AGENT_STANDARDS.md`, `docs/ENGINEERING_STANDARDS.md`, `docs/SECURITY_AND_DEPLOYMENT.md` |
| Research / market sizing / pricing | `docs/RESEARCH_AND_DECISIONS.md`; use current primary evidence |
| Model routing / model selection | `docs/MODEL_ROUTING_POLICY.md`, `config/model-catalog.example.json` (verify current provider docs) |
| Multi-agent design / specialist discovery | `docs/INTELLIGENT_AGENT_ORCHESTRATION.md`, `docs/AGENT_REGISTRY_AND_TAXONOMY.md` |
| Project memory / knowledge retrieval | `docs/MEMORY_AND_CONTEXT_ARCHITECTURE.md` |
| Agent evaluation / benchmarking | `docs/EVALUATION_AND_BENCHMARKING.md` |
| Hybrid runtime / orchestration implementation | `docs/HYBRID_RUNTIME_ARCHITECTURE.md`, `docs/IMPLEMENTATION_ROADMAP.md` |
| Security / threat model / release review | `docs/SECURITY_THREAT_MODEL.md`, `docs/SECURITY_AND_DEPLOYMENT.md` |
| Registry/schema changes | `schemas/agent-definition.schema.json`, `registry/core-agents.json`; run validator and tests |
| Audit / quality review | Relevant specialist module plus `docs/OPERATING_WORKFLOW.md` |

## Retrieval fallback

If GitHub or repository access is unavailable, do not pretend to have read a linked file. Ask for the specific file or access. Proceed only with clearly labelled assumptions and instructions actually available.

## Command routing

- `/godmode seo` is the canonical SEO activation command.
- Aliases: `/godmode-seo`, `/god mode seo`, `/seo godmode`.
- `/god mode` activates the cross-functional workflow in `MASTER_INSTRUCTIONS.md`.
- `/seo` activates a focused task using only relevant SEO modules.
- `/research`, `/architect`, `/audit` and `/vibecoder` are defined in the master instructions.

## Agent invocation boundary

The registry describes logical capabilities. It does not prove that an agent session was started. Use a runtime only when available; otherwise perform the work directly and report the limitation. Never claim model switching, background execution, budget enforcement or telemetry without host support.
