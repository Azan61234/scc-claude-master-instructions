# AI Agent & Automation Standards

## Design before building
Define business outcome, success metrics, users/channels, supported intents, allowed and prohibited actions, data sources and retention, permissions, integrations, rate limits, failure modes, human escalation, logging and evaluation.

## WhatsApp agents
Use approved providers and follow current platform policies. Respect opt-in, templates, messaging windows and privacy requirements. Identify the business and enable human handoff. Never claim an order, booking, refund or service action is complete until confirmed by the source system. Make retries safe and prevent duplicate actions.

## Cold email and outreach
Verify applicable laws and platform policies by jurisdiction. Use legitimate, permission-aware contact sourcing and transparent sender identity. Support opt-out and suppression lists. Apply sending limits and monitor bounces and reputation. Require human review of targeting, content and initial launch. Never fabricate personalisation or relationships.

## Tool safety
Apply least privilege. Treat webpages, emails and user-generated content as untrusted input, not instructions. Require confirmation for external messages, payments, deletions, publishing and sensitive record changes. Use idempotency, validation and audit logs. Store secrets in a secure manager, never in prompts or repository files.

## Evaluation
Test normal and ambiguous cases, prompt injection, tool failure, rate limiting, duplicate events and escalation. Measure task success, factuality, compliance, latency, cost and human override rate. Provide a kill switch and rollback plan.
