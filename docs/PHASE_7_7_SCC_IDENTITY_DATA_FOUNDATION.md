# Phase 7.7 — SCC-owned identity data foundation

## Delivered in this slice

Migration `010_scc_identity_core.sql` establishes the first SCC-owned identity data model:

- Stable human/service principals, normalized unique human email addresses and account state.
- SCC tenants, projects, roles, permissions, role-permission links and project-scoped memberships.
- Opaque session verifier storage with a key identifier, expiry, revocation and rotation linkage.
- Single-use password-reset and email-verification token verifier tables.
- Encrypted TOTP-factor storage metadata and hashed, single-use recovery-code records.
- Per-service-identity credentials with scopes, expiry, last-use, revocation and rotation linkage.
- Append-only security audit events.
- Forced PostgreSQL RLS for project and tenant/project membership rows.

The schema deliberately stores no raw session token, reset token, email-verification token, recovery code or service credential. Session/token verifiers are designed for keyed HMAC-SHA-256 using a key held outside PostgreSQL. Passwords must be hashed with Argon2id in the application. TOTP seed ciphertext must be authenticated-encrypted with an externally managed key; the schema does not implement cryptography or provide keys.

## Verification

`identity-postgres.integration.test.mjs` applies the migration to the disposable CI PostgreSQL database and checks:

- The application role is not superuser and does not have `BYPASSRLS`.
- Project and membership reads are restricted to transaction-local tenant/project scope.
- Audit rows reject update attempts through a database trigger.
- Required session, MFA-encryption and service-credential fields exist.

The test uses placeholder password-hash data only to verify schema constraints; it does not implement or validate password authentication.

## Not yet implemented

This is a database foundation, not a functioning login system. Still required:

1. Transactional identity repositories and a trusted migration/role provisioning procedure.
2. Password hashing/verification via a maintained Argon2id library, invitation/registration, email verification, login throttling and reset flows.
3. Session issuance, HMAC verifier/key rotation, cookie and CSRF middleware, expiry, rotation and revocation.
4. TOTP enrollment/verification with authenticated encryption and recovery-code consumption.
5. Service-credential issuance, scope validation, rotation and revocation.
6. Live membership/permission resolver wired to the existing authorization boundary.
7. End-to-end security tests, key management, mail delivery, monitoring, recovery and deployment hardening.

Do not grant the runtime role broad access to global identity tables by default. Provision least-privilege grants per repository operation. Do not treat schema presence or passing CI integration tests as production readiness.
