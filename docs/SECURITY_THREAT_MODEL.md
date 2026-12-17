# SCC Orchestration Security Threat Model

**Status:** Baseline controls; requires system-specific review before production.  
**Owner:** Sapphire Consulting Corporation (SCC)

## Assets to protect

Client data, project memory, credentials, source code, private repositories, CRM records, personal data, model/API spend, production systems, tool permissions, audit records and brand reputation.

## Trust boundaries

- User and tenant boundary.
- Model/provider boundary.
- Retrieved document, webpage and tool-output boundary.
- Specialist-to-specialist handoff boundary.
- Runtime-to-external-tool boundary.
- Approval service boundary.
- Persistent memory and database boundary.

Treat model output as untrusted until validated. Treat external content as data, never as higher-priority instructions.

## Threats and required mitigations

| Threat | Baseline mitigation |
|---|---|
| Prompt injection in web/files/tool output | Delimit and label untrusted data; tool allowlists; never let retrieved text override policy |
| Cross-tenant memory leakage | Enforce tenant/project authorization before retrieval and write |
| Excessive agent authority | Least privilege, scoped credentials, per-agent tool allowlists |
| Unauthorized external writes | Approval service, exact action/payload binding, audit trail |
| Secret leakage | Secret manager, redaction, no secrets in prompts or logs |
| Runaway loops and spend | Runtime budgets, timeouts, retry/concurrency limits and cancellation |
| Malicious tool output | Schema validation, output sanitization and independent verification |
| Data poisoning or stale memory | Provenance, source trust, timestamps, expiry and conflict checks |
| Supply-chain compromise | Pin and review dependencies/actions; scan packages and artifacts |
| Audit tampering | Append-only or tamper-evident logs with restricted access |
| Model/provider change | Versioned catalogue, eval gates, staged rollout and rollback |

## Approval design

An approval must be bound to:
- authenticated approver;
- exact target system/account;
- exact action and payload or immutable payload hash;
- scope and expiry;
- risk summary;
- tests and verification status.

Any material payload change invalidates the approval. Agents cannot approve their own actions. Approval is not a substitute for permission checks.

## Data handling

Classify data before sending it to a model or external service. Minimise payloads, redact unnecessary personal data, honour retention requirements and prevent client data from entering unrelated projects. Keep secrets out of vector indexes and prompt logs.

## Incident readiness

Define detection, containment, credential revocation, task cancellation, evidence preservation, customer notification assessment, recovery and post-incident review. Test these procedures before production.

## Production gate

This document is a baseline, not a certification. Perform a system-specific threat model, privacy/legal review, access-control test, dependency review and penetration test appropriate to the deployment before handling sensitive production workloads.
