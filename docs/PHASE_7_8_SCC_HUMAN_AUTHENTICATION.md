# Phase 7.8 — SCC Human Authentication

## Implemented service layer

- human-auth-service.mjs implements invitation-only account creation, password setup, email verification, password reset, password login, MFA login challenge completion and logout.
- Passwords are hashed and verified through the Argon2id adapter. The service performs a dummy Argon2id verification for unknown, inactive, unverified or unconfigured accounts to reduce account-enumeration timing differences.
- Login requires an active principal, verified email and a valid password. MFA-required users receive a short-lived opaque challenge rather than a session.
- MFA challenge completion requires a TOTP step or a single-use recovery code. The challenge itself is atomically consumed before a session is issued. The verified challenge digest and key version are passed as a trusted internal authorization context to the MFA service; the authorizer rechecks the live PostgreSQL challenge before second-factor verification.
- Email verification, password setup/reset and MFA login challenges use opaque 256-bit tokens; PostgreSQL stores keyed HMAC verifiers, not raw tokens.
- Password setup/reset tokens are one-time and expiry-checked. Password changes revoke all existing sessions in the same transaction.
- Password reset and email-verification responses are generic to reduce account enumeration.
- Account and trusted-client-IP limits are enforced through the shared Redis rate limiter. Token completion is throttled and checks token validity before performing an expensive Argon2 hash.
- browser-request-guard.mjs provides exact-origin validation and a session-bound synchronizer token for unsafe browser requests.

## Required integration contracts

- Invitation, resend, reset and MFA policy operations must be authorized by the calling HTTP/API layer. The service does not infer administrator privileges.
- clientIp must come from a trusted reverse-proxy configuration. Never accept arbitrary X-Forwarded-For values from clients.
- A production mailer must implement the injected invitation, email-verification and password-reset delivery methods. No SMTP credentials or mail provider are configured in this repository.
- The HTTP adapter must set the returned __Host-scc_session cookie, expose the CSRF token only to same-origin application code, require the CSRF header on unsafe requests, and set no-store/referrer protections on token pages.
- CORS policy, strict Origin handling, HTTPS termination, trusted proxy configuration and secure response headers must be configured at the actual HTTP edge.

## Remaining before production

1. Implement and test the actual HTTP routes and middleware adapter.
2. Configure and verify SCC-managed email delivery, templates, bounce/abuse handling and resend workflows.
3. Enforce privileged-user MFA policy, administrative MFA recovery and recent-password reauthentication for sensitive changes.
4. Add breached-password screening, suspicious-login detection, lockout/alerting and operational tuning for rate limits.
5. Complete session rotation, idle/absolute timeout policy and account recovery end-to-end tests.
6. Perform threat modelling, security review, secret-manager integration, backup/restore and deployment validation.

This is a tested service foundation, not a production-ready public login deployment.
