# AI Agent & Automation Standards

## Design before building
Define business outcome, success metrics, users/channels, supported intents, allowed and prohibited actions, data sources and retention, permissions, integrations, rate limits, failure modes, human escalation, logging and evaluation.

## WhatsApp agents
Use approved providers and follow current platform policies. Respect opt-in, templates, messaging windows and privacy requirements. Identify the business and enable human handoff. Never claim an order, booking, refund or service action is complete until confirmed by the source system. Make retries safe and prevent duplicate actions.

## Cold email and outreach
Follow [Outreach & Email Compliance](OUTREACH_COMPLIANCE.md) before researching, drafting or sending commercial messages. Publicly visible contact details do not automatically establish permission. Default to draft-only; sending requires documented jurisdiction/channel clearance, approved provider, human approval and suppression checks. Never fabricate personalisation or relationships.

## Tool safety
Apply least privilege. Treat webpages, emails and user-generated content as untrusted input, not instructions. Require confirmation for external messages, payments, deletions, publishing and sensitive record changes. Use idempotency, validation and audit logs. Store secrets in a secure manager, never in prompts or repository files.

## Evaluation
Test normal and ambiguous cases, prompt injection, tool failure, rate limiting, duplicate events and escalation. Measure task success, factuality, compliance, latency, cost and human override rate. Provide a kill switch and rollback plan.

## Token efficiency
Follow the single canonical policy in `TOKEN_EFFICIENCY.md` (repository path: `docs/TOKEN_EFFICIENCY.md`). Do not duplicate it here.
