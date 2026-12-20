# Phase 7.15 — SCC Identity End-to-End Verification

## Verified in CI

A single end-to-end integration test now composes the real SCC identity subsystem, mounts its Node HTTP adapter on a local Node server, and exercises browser auth requests over HTTP against disposable PostgreSQL and Redis services with the pinned Argon2id and otplib Node crypto implementations.

The test covers:

1. Startup preflight for PostgreSQL, Redis, distinct key versions, Argon2id, TOTP AES-GCM and the injected mail transport.
2. Project-scoped invitation with role-permission subset enforcement.
3. One-time password setup and email verification using generated invitation emails.
4. Password login and opaque host-only session cookie issuance.
5. Session-bound CSRF token issuance and validation.
6. Password reauthentication, TOTP enrollment and activation.
7. Mandatory-MFA session revocation, recovery-code generation and MFA challenge completion.
8. Authenticated logout and session revocation.
9. Password-reset email, one-time password replacement, old-password rejection and MFA-required login state.
10. Project-scoped service identity creation, one-time credential issuance, exact scope/project authorization, atomic rotation and identity disable.

CI result: 243 tests passed, 0 failed, 0 skipped. The end-to-end scenario uses disposable PostgreSQL/Redis, real Argon2id and otplib Node crypto, a fake secret provider and a fake mail transport. It does not send real email or deploy infrastructure.

## Remaining production gates

- Connect the approved SCC secret manager, SMTP/mail gateway, trusted proxy configuration, live database/Redis and TLS.
- Mount the composed Node handler and service bearer guard in the real SCC application and worker transports.
- Complete threat modelling, independent security review, session lifecycle hardening, monitoring, incident response and backup/restore validation.
- Run deployment-specific smoke tests and verify mail-domain SPF/DKIM/DMARC, bounces and delivery monitoring.
