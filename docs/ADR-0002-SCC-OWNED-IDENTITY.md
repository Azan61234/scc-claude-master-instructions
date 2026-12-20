# ADR-0002 — SCC-owned identity and access management

- **Status:** Accepted for architecture and implementation.
- **Decision date:** 2026-12-19
- **Supersedes:** ADR-0001 (ZITADEL Cloud selection).

## Decision

SCC will own and operate its identity and access-management system as part of the SCC Master Operating System. No external identity provider is required for core human login, machine identity, tenant membership or authorization.

Implement a dedicated, modular identity service in the existing Node.js runtime ecosystem, backed by SCC PostgreSQL. Redis may be used for short-lived coordination and rate limiting, but PostgreSQL remains the durable source of truth. Keep identity-provider adapters behind interfaces so optional external SSO can be added later without making it a dependency.

## Architecture

### Human authentication

- Use server-side opaque sessions with cryptographically random identifiers; store only a keyed hash of the session secret in PostgreSQL.
- Deliver sessions only in `HttpOnly`, `Secure`, `SameSite` cookies with strict origin/CSRF protections for state-changing browser requests.
- Store passwords using Argon2id with parameters selected against the deployment hardware and current OWASP guidance; never store or log plaintext passwords.
- Enforce email verification, password reset with single-use expiring tokens, login throttling, credential-stuffing protections and generic authentication errors.
- Add TOTP MFA and recovery codes as the first MFA implementation; store recovery codes hashed and single-use. Add WebAuthn/passkeys as a subsequent milestone using a maintained, audited library.
- Require MFA for SCC owners, administrators and privileged operators.
- Rotate session identifiers after authentication and privilege changes; support per-session and global revocation.

### Machine identities and agents

- Give each worker, integration and trust boundary a distinct SCC service identity. Do not share a global agent key.
- Issue high-entropy, scoped credentials once; persist only keyed hashes, metadata, expiry, last-use and revocation state.
- Support credential rotation, immediate revocation, environment separation and least-privilege scopes.
- Bind every task to an authenticated service identity, tenant/project, explicit capability set, lease/fencing token and approval requirements.
- Never allow an agent to mint identities, grant itself permissions or expand its tenant/project scope.

### Authorization and tenancy

- SCC PostgreSQL is authoritative for users, service identities, tenants, projects, memberships, roles, permissions, sessions, credentials and audit events.
- Use stable internal principal IDs. Email is an attribute, never the identity key.
- Resolve effective permissions from PostgreSQL for every sensitive action; only add caching after a revocation-aware design is tested.
- Keep tenant/project identifiers from trusted server-side context, not browser-supplied claims. Validate scope at each service boundary.
- Enforce PostgreSQL Row-Level Security as defence in depth, with transaction-local tenant context set only by trusted server code.
- Preserve existing approval separation-of-duties, exact payload binding, one-time consumption, worker fencing and idempotent side-effect controls.

## Security requirements

- Use maintained Node.js cryptographic and authentication libraries; do not implement cryptographic primitives, password hashing, TOTP or WebAuthn algorithms from scratch.
- Use TLS everywhere and encrypt backups and sensitive secrets at rest.
- Put application secrets and encryption keys in a dedicated secret manager before production; never commit credentials or store raw signing keys in application tables.
- Apply secure password policy and breached-password checks where practical; do not rely on arbitrary complexity rules alone.
- Rate-limit login, password reset, MFA verification, credential issuance and recovery endpoints.
- Use constant-time comparison for secret verifiers and avoid account enumeration.
- Keep immutable, append-only security audit events for login, logout, failed login, MFA changes, recovery, session revocation, credential creation/rotation/revocation, membership changes and privileged actions. Do not log secrets or raw tokens.
- Define account recovery, owner break-glass, backup restoration and key-rotation procedures and test them.
- Threat-model CSRF, XSS, session fixation, credential stuffing, phishing, insider abuse, confused deputy, tenant escape, privilege escalation, replay and compromised worker credentials.

## Initial implementation stack

| Concern | SCC choice |
|---|---|
| Runtime | Existing Node.js ESM runtime |
| Durable store | SCC PostgreSQL |
| Ephemeral coordination | Existing Redis, where appropriate |
| Password hashing | Argon2id via maintained library |
| Browser sessions | Opaque random session tokens, hashed at rest |
| MFA | TOTP + hashed single-use recovery codes; WebAuthn next |
| Machine credentials | Scoped high-entropy service credentials with hashed-at-rest verification and rotation |
| Authorization | Existing identity-authorization boundary + PostgreSQL membership resolver |
| Audit | Append-only PostgreSQL security audit events |

## Delivery sequence

1. Inventory current runtime, schema, auth-related dependencies and deployment boundaries before modifying code.
2. Define migrations and data model for principals, users, tenants, projects, memberships, roles, permissions, sessions, service credentials and audit events.
3. Implement password hashing, registration/invitation, login, email verification and password reset with rate limits and abuse controls.
4. Implement opaque sessions, cookie/CSRF protections, expiry, rotation and revocation.
5. Implement tenant/project membership resolver and connect it to the existing authorization boundary.
6. Implement scoped service identities, credential issuance, hashing, rotation and revocation for agents/workers.
7. Add TOTP MFA, recovery codes and mandatory privileged-user MFA.
8. Add WebAuthn/passkeys using a maintained library.
9. Add RLS, security-event audit coverage, secret-manager integration and operational alerts.
10. Perform threat modelling, dependency/security scans, end-to-end tests, backup/restore and incident-response drills before production rollout.

## Explicit non-goals

- No ZITADEL, Auth0, Clerk, Keycloak or other external IdP dependency for core SCC authentication.
- No custom cryptographic primitives or home-grown password hashing.
- No production readiness claim until deployment, email delivery, secrets management, MFA, monitoring, recovery and security testing are complete.
- Optional future SSO federation does not change SCC's ownership of tenant membership and authorization.

## References

- https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
- https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html
- https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
- https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html
- https://www.rfc-editor.org/rfc/rfc6238
- https://www.w3.org/TR/webauthn-3/
