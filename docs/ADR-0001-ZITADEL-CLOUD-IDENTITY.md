# ADR-0001 — ZITADEL Cloud for SCC identity

- **Status:** Accepted for implementation planning; live integration pending SCC-owned instance setup.
- **Decision date:** 2026-12-19

## Decision

Use **ZITADEL Cloud** as SCC's primary identity provider. Do not self-host identity on SCC's current shared hosting.

ZITADEL authenticates human users and issues/verifies identity tokens. SCC PostgreSQL remains authoritative for tenant membership, project membership, application permissions, approval authority, worker/task scope and business authorization. Provider organization roles and token claims are never sufficient authorization for SCC data or write operations.

## Rationale

1. **Multi-tenancy:** Organizations and Projects are first-class concepts, with delegated administration and external organization grants.
2. **Human and machine identities:** ZITADEL supports interactive users and dedicated service accounts for backend workloads and agents.
3. **Standards:** OIDC/OAuth2 and SAML federation preserve portability and enable future enterprise SSO.
4. **Security:** MFA and passkeys are supported; ZITADEL recommends private-key JWT for service-account authentication.
5. **Operational fit:** Managed Cloud avoids running a critical identity database/service on SCC shared hosting. SCC retains its own PostgreSQL/Redis application runtime.

## Alternatives considered

| Option | Strength | Why not selected now |
|---|---|---|
| Keycloak self-hosted | Mature, flexible federation | SCC would own upgrades, HA, database, backups, monitoring and IAM incident response. Reconsider when dedicated infrastructure and an IAM operator exist. |
| Clerk | Excellent developer experience and B2B organization UI | More opinionated application-layer model and usage/add-on pricing; less aligned with a provider-neutral runtime and independent SCC authorization store. |
| Auth0 | Mature enterprise CIAM, Organizations, MFA and agent identity | Strong alternative, but likely more commercial complexity/cost at SCC's current stage; reassess if enterprise CIAM requirements dominate. |
| Custom authentication | Maximum control | Rejected. SCC should not build password, session, MFA, recovery or token infrastructure itself. |

## Cloud and data-region decision

- Start with a **ZITADEL Cloud Free evaluation instance**, not production.
- Select the **EU region** for the initial evaluation because SCC's stated market priorities include the UK and France. This is an operational default, not a legal-compliance conclusion.
- Before onboarding customers with contractual or residency requirements, assess applicable law, customer contracts, ZITADEL's DPA, subprocessors, support-access terms and regional suitability.
- Keep customer business records, lead lists, project memory, prompts, tool payloads and approval records in SCC systems. ZITADEL stores identity/profile data and only the minimum organization/federation configuration needed for authentication.
- Confirm current region migration options before provisioning a production instance.

## Identity and authorization boundaries

### Human users

- Use OIDC Authorization Code flow with PKCE.
- Validate issuer, audience, signature, allowed algorithm, expiry, not-before, nonce and state using discovery metadata and JWKS.
- Never accept ID tokens as API access tokens.
- Use short-lived access tokens and server-side session records. Session revocation and account disablement must fail closed.
- Require MFA for SCC administrators and privileged/write operators; prefer passkeys where supported.
- Never treat tenant, project, permission, role or approval claims from browser input or tokens as authoritative.

### Machine identities and agents

- Create distinct service accounts per production workload or trust boundary; never share one global agent credential.
- Prefer asymmetric private-key JWT client authentication over long-lived PATs. Store private keys only in the approved secret manager and rotate them.
- Grant only the scopes needed by each workload. Avoid ZITADEL administrative roles unless a narrowly scoped identity-management workflow requires them.
- Keep task permissions, tool allowlists, tenant/project scope, fencing and approval requirements in SCC runtime/PostgreSQL.

### SCC membership and permission resolution

- Maintain a normalized SCC identity mapping keyed by issuer and subject; never use email as the durable principal key.
- Resolve tenant/project membership and effective permissions from PostgreSQL on every sensitive authorization decision.
- Continue enforcing PostgreSQL RLS, approval separation-of-duties, worker fencing and side-effect idempotency independently of ZITADEL.
- Provider outages, introspection failures, unknown signing keys, malformed claims, stale membership or missing configuration must fail closed.

## Integration sequence

1. SCC owner creates the ZITADEL Cloud evaluation instance in the EU region and controls owner/recovery accounts.
2. Configure a dedicated OIDC application, exact redirect/logout URLs, allowed origins and audience. No wildcard production redirects.
3. Configure a separate confidential backend/API resource and narrowly scoped machine identities; do not reuse browser client secrets.
4. Implement OIDC discovery/JWKS verification and a reviewed revocation strategy behind the existing verifyCredential contract.
5. Implement resolveMembership against SCC PostgreSQL; do not derive effective permissions from ZITADEL organization roles.
6. Add end-to-end tests for login, issuer/audience confusion, key rotation, expiry, session revocation, disabled accounts, membership removal, cross-tenant/project denial and provider outage.
7. Review security, configure production email/custom domain, document recovery/rotation, then run a limited pilot.
8. Upgrade only when production custom-domain, SLA, support or usage requirements justify it.

## Explicit non-goals

- This ADR does not create a ZITADEL account/tenant or claim live provider integration.
- No provider credentials, secrets, issuer URL, client ID or redirect URL are committed.
- No production login, live token verification, customer onboarding or deployment is claimed complete.
- ZITADEL Organizations are not the source of truth for SCC business authorization.
- No merge or deployment is implied.

## References

- https://zitadel.com/docs/guides/manage/console/organizations-overview
- https://zitadel.com/docs/guides/integrate/service-accounts/authenticate-service-accounts
- https://zitadel.com/docs/guides/integrate/service-accounts/private-key-jwt
- https://zitadel.com/docs/guides/integrate/token-introspection
- https://zitadel.com/docs/guides/integrate/login/oidc/webkeys
- https://zitadel.com/pricing
- https://help.zitadel.com/where-is-zitadel-cloud-data-stored
