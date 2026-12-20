# Phase 7.9 — SCC Service Identities

## Implemented

- Service identities are distinct service principals, each bound to one exact tenant and project.
- Creation requires an active human administrator with identity:manage in that exact project.
- Service credential issuance rechecks the creator's live project permissions; requested scopes must be a subset of those permissions.
- identity:manage and admin:* scopes are prohibited for machine credentials.
- Credentials are opaque 256-bit tokens. PostgreSQL stores keyed HMAC verifiers, never the raw credential.
- Credentials have a maximum 90-day lifetime, key-version metadata, last-used timestamps, expiry and revocation state.
- Rotation creates the replacement and revokes the prior credential in one PostgreSQL transaction.
- Authentication resolves the service principal, exact tenant/project binding and granted scopes. Authorization requires both an exact project match and the requested scope.
- Credential revocation and identity disable require an authorized human administrator and append security audit events.
- Disabling an identity revokes all of its credentials and disables its service principal.
- No global shared worker credential or third-party identity provider is required.

## Remaining before production

1. Wire Authorization: Bearer credential handling into the actual SCC HTTP/worker transport.
2. Deliver credentials only through a one-time secure handoff; never place them in task payloads, prompts, logs or source control.
3. Add automated expiry/rotation reminders, stale credential cleanup and alerting for unusual last-use patterns.
4. Add end-to-end worker authentication, revocation propagation and incident-response tests.
5. Complete HTTP/API policy integration, secret-manager deployment, monitoring and threat-model review.

This phase provides the scoped service identity and credential repository/service foundation. It is not a public production IAM deployment.
