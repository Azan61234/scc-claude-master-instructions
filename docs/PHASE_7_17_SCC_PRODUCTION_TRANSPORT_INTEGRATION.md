# Phase 7.17 — Production Transport Integration Boundary

## Implemented in this slice

- Added a transport-neutral worker request guard that reads only the Authorization header and obtains tenant, project and required scope from an injected trusted task-context resolver.
- Request body, query-string and model-generated tenant/project/scope fields are never used for authorization.
- Missing, ambiguous, malformed, unauthorized or failed context resolution denies access.
- Added unit tests for trusted-context derivation, spoofed body fields, malformed headers, missing scope and resolver failures.

## Host application integration contract

The repository intentionally does not guess SCC's production web framework, HTTPS server lifecycle, reverse-proxy topology, worker queue adapter or deployment secret manager. The owning host application must:

1. Construct the identity subsystem with live PostgreSQL, Redis, Argon2id, TOTP crypto, approved secret manager, verified mail transport and exact HTTPS public origin.
2. Await subsystem.preflight() before accepting traffic.
3. Mount subsystem.nodeHandler on the existing HTTPS server's auth route boundary. The host router must ensure auth routes cannot be shadowed or handled twice.
4. Mount createSccWorkerRequestGuard with subsystem.serviceBearerGuard in every worker transport before task execution. The resolver must use verified queue claims/task records and must not trust request body, query or model output.
5. Derive client IP from the direct peer unless that peer is in an explicitly configured trusted-proxy CIDR allowlist. Strip inbound x-scc-trusted-client-ip and forward only the server-derived value.
6. Keep TLS termination, HSTS/CSP/CORS, edge rate limiting, request size limits and network restrictions under reviewed host-platform configuration.
7. Verify SMTP sender-domain SPF, DKIM and DMARC; configure bounce/complaint processing, delivery monitoring and secure one-time credential handoff. Do not log action tokens or credentials.
8. Run deployment-specific smoke tests and prove rollback before enabling invitations or production worker credentials.

## Explicitly not claimed complete

- No production HTTPS server, reverse proxy, worker transport, database, Redis, secret manager or SMTP gateway is connected by CI.
- No live email is sent and no production credential is provisioned.
- Breached-password screening, periodic session-token rotation, automated secret rotation, monitoring alert thresholds, backup/restore drills and disaster-recovery validation remain separate production gates. Human-session idle expiry is implemented separately in [Phase 7.18](PHASE_7_18_SCC_SESSION_LIFECYCLE.md).
- This phase provides a reusable worker authorization boundary; it does not itself deploy or mount that boundary in SCC's live host application.
