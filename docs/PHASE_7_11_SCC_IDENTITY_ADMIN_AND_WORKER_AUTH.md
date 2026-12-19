# Phase 7.11 — SCC Identity Administration and Worker Authentication

## Implemented

- Project invitations require an authenticated session, CSRF, recent password reauthentication and identity:invite; they create a human principal, unverified account and project membership in one PostgreSQL transaction.
- Invitation requires identity:invite in the exact project. The assigned role's permissions must be a subset of the inviter's live project permissions.
- Invitation emails contain separate one-time password-setup and email-verification links.
- Sensitive account actions support password reauthentication with account/IP throttling.
- MFA enrollment, confirmation, recovery-code rotation and factor disable routes require an authenticated session and CSRF protection; each sensitive action requires current-password reauthentication and passes a server-derived session context to the guarded MFA service.
- MFA login verification uses a separate short-lived password-verified challenge context; the MFA authorization callback must revalidate the challenge against PostgreSQL before allowing TOTP or recovery-code verification.
- Activating TOTP enables mandatory MFA and revokes all existing sessions so the next login must complete the MFA challenge.
- MFA policy changes require recent password reauthentication and identity:manage in the target project, are rechecked in PostgreSQL, revoke the target sessions and create audit events.
- A user cannot disable a factor while MFA is mandatory. An authorized project administrator must first change the policy.
- Worker/service HTTP authentication uses a strict Authorization: Bearer scc1... guard and checks the credential's exact tenant, project and required scope before returning a trusted service identity.

## Security boundaries

- The HTTP adapter checks identity:invite or identity:manage through live membership authorization; PostgreSQL repeats the permission check inside the invitation/MFA policy transaction.
- No browser-supplied principal ID is trusted for self-service actions; authenticated subject comes from the opaque session.
- Service bearer credentials are accepted only in the Authorization header, never query strings or request bodies.
- The server must pass tenant/project values from trusted task routing to the service bearer guard. Model-generated or untrusted body fields are not an authorization context.

## Remaining before production

1. Mount the HTTP adapter and service bearer guard into the actual SCC application and worker transports.
2. Configure SCC email delivery and secure one-time credential handoff.
3. Add admin UI/workflows for invitations, role assignment, MFA policy and recovery.
4. Add automated credential rotation, expiry alerts, suspicious-login monitoring and incident response.
5. Finish session rotation/idle timeout, secret-manager deployment, threat modelling, backup/restore and production deployment validation.

Pending invitations are retryable after delivery failures: the store reuses an existing passwordless principal only when the requested project membership is active and the role matches, rotates setup/verification tokens, skips verification for an already-verified address, and records an invitation-resend audit event.
