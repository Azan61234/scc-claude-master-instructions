# Phase 7.10 — SCC Authentication HTTP Adapter

## Implemented

- scc-identity-http-handler.mjs provides a Fetch-compatible Node 22 route adapter for login, MFA challenge completion, logout, password setup/reset, email verification and verification resend.
- All POST routes require an exact allowlisted Origin. Authenticated logout additionally requires a session-bound synchronizer CSRF token.
- GET /auth/csrf requires an authenticated host-only session and issues a token bound to the server-side session identifier.
- The handler parses only JSON, caps request bodies, rejects duplicate session cookies, and returns generic errors.
- Login and MFA completion set only the __Host-scc_session cookie; the raw session credential is not included in response JSON.
- Responses apply no-store, no-referrer, nosniff and same-origin resource policy headers.
- Client IP is supplied through an injected trusted-proxy callback; the auth service applies shared account/IP limits and fails closed when Redis is unavailable.
- Argon2id work is bounded by a configurable concurrency semaphore and bounded queue to avoid unbounded memory pressure.

## Routes

| Method | Route | Protection |
|---|---|---|
| GET | /auth/csrf | Authenticated host-only session |
| POST | /auth/login | Exact Origin, account/IP rate limits |
| POST | /auth/mfa/complete | Exact Origin, MFA rate limits and one-time challenge |
| POST | /auth/logout | Exact Origin, authenticated session and CSRF |
| POST | /auth/password/reset/request | Exact Origin, generic response and rate limits |
| POST | /auth/password/reset/complete | Exact Origin, one-time token and rate limits |
| POST | /auth/password/setup | Exact Origin, one-time setup token and rate limits |
| POST | /auth/email/verify | Exact Origin, one-time token and rate limits |
| POST | /auth/email/verification/resend | Exact Origin, generic response and rate limits |

## Deployment requirements

- Mount the handler on the HTTPS application origin. Configure HSTS, TLS termination, CORS (same-origin only unless explicitly needed), CSP for the frontend, and secure response headers at the hosting edge.
- getClientIp must use a trusted reverse-proxy allowlist. Never trust arbitrary forwarded headers.
- Invitation and MFA enrollment/policy administration are deliberately not exposed as public routes; add them only behind explicit permission checks and recent-password reauthentication.
- SCC email delivery, production secret-manager keys, monitoring, incident response, backup/restore and deployment validation are still external prerequisites.

The route adapter is tested but is not mounted to a live production server in this repository.
