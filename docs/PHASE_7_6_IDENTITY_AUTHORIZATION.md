# Phase 7.6 — Authenticated identity and live tenant authorization

## Delivered foundation

This phase adds a reusable identity boundary for the existing durable approval authorization callback:

- A host-supplied credential verifier authenticates the session and returns a stable subject, session ID and expiry.
- The service issues an opaque in-process identity object. A caller-created object with copied fields is not trusted.
- Credentials remain private in a WeakMap and are never returned in identity objects or telemetry.
- Every authorization decision revalidates the session and queries current tenant/project membership. There is no permission cache, so session revocation, membership removal and permission changes take effect on the next check.
- Authorization requires an active membership for the exact tenant and project plus the exact requested permission.
- Verification failures, membership lookup errors, missing scopes and mismatched identities fail closed.
- An approval-store adapter binds its principal ID to the current trusted server-side identity context.

## Integration contracts

`createIdentityAuthorizationService` requires:

1. `verifyCredential({ credential })`: validate signature, issuer, audience, expiry and current session/revocation state against SCC's selected identity provider. Return `{ subject, sessionId, expiresAt, revoked? }`; never return secrets or raw claims beyond the minimum identity fields.
2. `resolveMembership({ subject, tenantId, projectId })`: query the authoritative membership/authorization store on every check. Return `{ tenantId, projectId, active: true, permissions: string[] }` only for a current membership and its effective permissions.

`createApprovalAuthorizationAdapter` requires `getAuthenticatedIdentity({ principalId })` to read the current trusted server-side request/task context (for example, an AsyncLocalStorage context). It must never look up an arbitrary principal supplied by a browser, model, queue message or other untrusted input. Compose this adapter as the `authorize` callback for `createPostgresApprovalStore`.

The identity service is process-local and intentionally does not implement login, token issuance, SSO, password handling, membership administration or a database schema. Those remain the responsibility of SCC's chosen identity provider and tenant-membership service. The host must preserve the opaque identity object across the approval operation and must not serialize/reconstruct it.

## Security properties and limits

- The service revalidates the session and membership for each approval permission check; no stale role cache is used.
- The approval store remains responsible for durable request lifecycle, exact payload binding, separation of duties, one-time consumption and PostgreSQL RLS.
- This adapter does not replace database RLS or task/worker fencing.
- A trusted composition root must supply verified credential and membership resolvers. Passing a permissive or caller-controlled resolver defeats the boundary.
- No identity provider, production database, secret, credential, external write or deployment is configured by this repository change.
- Production use still requires provider-specific integration tests, role-revocation tests against the real membership store, security review and deployment-specific threat modelling.

## Verification

Unit tests cover opaque identity issuance, invalid/expired/revoked sessions, forged identity rejection, session revalidation, immediate permission and membership changes, cross-tenant/project denial, resolver failures and approval-store adapter binding. Existing approval and PostgreSQL/Redis integration tests remain mandatory in CI.
