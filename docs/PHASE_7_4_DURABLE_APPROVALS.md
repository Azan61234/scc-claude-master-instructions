# Phase 7.4 — Durable approval authority

## Purpose

Move write authorization from a caller-supplied in-memory approval object to a tenant-scoped, durable approval lifecycle. This phase does not add a UI, identity provider, or production deployment. The host application must supply authenticated identity and authorization.

## Lifecycle

1. **Request** — persist an immutable action, fixed target, SHA-256 payload fingerprint, requester identity and bounded expiry. Raw payloads, prompts and secrets are not stored.
2. **Decide** — an independently authorized approver approves or denies with a reason. Self-approval is always rejected. Expired requests cannot be approved.
3. **Consume** — immediately before write-tool execution, atomically consume the approved request for the exact action, target and payload fingerprint. Consumption is one-time; replays are denied.
4. **Inbox and audit** — expose a bounded pending-request inbox to separately authorized approvers, then append requested/approved/denied/expired/consumed events with actor identity and database timestamps. Audit rows cannot be updated or deleted by database triggers.

The database uses PostgreSQL row-level security with transaction-local tenant/project scope. The runtime database role must be a non-owner, non-superuser, NOBYPASSRLS role. Grant SELECT/INSERT/UPDATE on scc_approval_requests and SELECT/INSERT on scc_approval_events; do not grant DELETE.

## Authorization contract

createPostgresApprovalStore requires an injected authorize callback. The callback must validate the principal against authenticated server-side identity and enforce permission plus tenant/project membership for each operation:

- approvals:request
- approvals:decide
- approvals:consume
- approvals:inbox:read
- approvals:audit:read

The principal ID, tenant ID and project ID must originate from trusted application authentication/session context. Never accept them from model output, queue payloads or untrusted browser fields. The callback is a required integration boundary, not an identity provider; this repository does not implement login, session validation, RBAC administration or identity federation.

The default maximum approval lifetime is 24 hours and cannot be configured above seven days. Self-approval is prohibited. Approval request binding fields are immutable, state transitions are constrained by a database trigger, and audit events are append-only.

## Write-tool integration

dispatchToolCall can consume a durable approval immediately before a write tool executes. Production composition roots must set requireDurableApproval: true and provide the approval store plus authenticated tenant/project/principal context. The legacy in-memory approval path remains only for compatibility and local/test use; it is rejected when durable approval is required.

Consumption occurs before tool execution. If the tool fails after consumption, the approval is not reusable. A new attempt requires a new approval unless a separate idempotent execution/recovery workflow safely resumes the original operation. This intentionally fails closed.

## Verification

- Unit tests validate constructor requirements, bounded TTL, input validation, authorization denial and explicit permission/scope forwarding.
- PostgreSQL integration tests apply migrations 003–009 to disposable scc_test, use a dedicated non-owner/non-superuser/NOBYPASSRLS role, and exercise request idempotency/conflicts, separation of duties, payload binding, one-time consumption, expiry, tenant isolation and append-only audit triggers.
- Integration configuration fails closed in CI if services are missing or unsafe.

## Remaining production gates

- Connect the callback to the chosen SCC authentication and authorization service; test real role revocation and tenant membership.
- Add operator-facing approval UX, notifications and an escalation/expiry workflow.
- Define emergency/break-glass policy with separate controls and audit; no bypass is implemented here.
- Review approval retention, legal/audit retention and deletion requirements with SCC's deployment policy.
- Run threat modelling and security review against the deployed identity/session architecture.

No production database migration, identity provider, credential, external write or deployment is performed by this phase.
