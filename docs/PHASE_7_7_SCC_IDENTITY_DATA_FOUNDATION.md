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

## SCC runtime foundation added

- `postgres-identity-store.mjs` implements the PostgreSQL repository contract for human principals, session lifecycle, live role-permission membership resolution and bounded audit-event writes.
- `opaque-token.mjs` issues versioned 256-bit opaque credentials, stores keyed HMAC-SHA-256 verifiers only, supports key-version lookup, constant-time digest comparison and host-only secure session-cookie construction.
- `scc-identity-runtime.mjs` composes token verification, PostgreSQL session lookup/revocation and the existing live authorization boundary. Previous key versions remain valid during rotation.
- `argon2-password-hasher.mjs` wraps the maintained `argon2` Node package, fixes the variant to Argon2id, validates PHC output and exposes rehash checks. CI installs `argon2@0.45.3` and runs a real native hash/verify integration test. The configured baseline is 64 MiB memory, 3 iterations and 4 lanes; benchmark and rate-limit concurrency on the target host before production.
- `scc-secret-keyring.mjs` adapts the existing allowlisted secret-provider boundary into a versioned keyring. It requires canonical base64url 32-64 byte keys, caches them in process and has no environment-variable fallback.
- `totp-secret-cipher.mjs` encrypts TOTP seeds with AES-256-GCM, binding ciphertext to principal and factor IDs as authenticated data. Key IDs preserve decryption across key rotation; plaintext seeds are never stored.
- `totp-provider.mjs` wraps pinned `otplib@13.6.0` with the Node crypto plugin and fixes interoperable SHA-1/6-digit/30-second settings. It uses the library's time-step replay guard.
- `mfa-service.mjs` implements TOTP enrollment confirmation, second-factor verification, one-time recovery-code issuance/consumption and factor disable. It requires a distributed rate-limiter interface and fails closed when the limiter is unavailable. Disabling a factor atomically revokes all sessions and remaining recovery codes.
- `redis-rate-limiter.mjs` implements an atomic Redis fixed-window counter using Lua, hashes caller-supplied identifiers before storing keys and propagates Redis failures rather than falling back to local counters.
- Unit and disposable-PostgreSQL integration tests cover repository transactions, session revocation, tenant/project RLS, inactive tenant/project denial, permission resolution, audit immutability, cookie attributes, key rotation, native Argon2id, real otplib TOTP, replay rejection, recovery-code single use and Redis rate-limit enforcement.

## Not yet implemented

This is a session/authorization foundation, not a complete login system. Still required:

1. Registration/invitation, email verification, password-reset delivery, login throttling, breached-password checks and deployment-specific Argon2 benchmarking/concurrency controls.
2. Framework-specific secure cookie integration, strict Origin/CSRF middleware, session rotation, idle/absolute expiry policy and safe logout handling.
3. Mandatory privileged-user MFA policy, concrete HTTP/session-bound authorization and recent-password reauthentication callbacks for MFA security changes, distributed rate limiting for password/MFA/recovery attempts and route-level security integration.
4. Service-credential issuance, scoped authentication, rotation and revocation.
5. Trusted secret-manager/keyring implementation, database role provisioning and least-privilege grants for each runtime operation.
6. End-to-end security tests, mail delivery, monitoring, recovery, backup/restore, threat modelling and deployment hardening.

Do not grant the runtime role broad access to global identity tables by default. Provision least-privilege grants per repository operation. Do not treat schema presence or passing CI integration tests as production readiness.
