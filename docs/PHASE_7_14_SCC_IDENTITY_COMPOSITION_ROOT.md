# Phase 7.14 — SCC Identity Composition Root and Startup Preflight

## Implemented

- scc-identity-subsystem.mjs composes the PostgreSQL store, Redis rate limiter, Argon2id hasher, TOTP provider/cipher, SCC secret keyring, human-auth service, MFA service, service-identity service, browser CSRF guard, service bearer guard, Fetch auth handler and Node HTTP adapter.
- Infrastructure is injected: PostgreSQL pool, Redis client, allowlisted secret provider, Argon2 module, otplib/Node crypto plugin, SMTP transport and trusted client-IP resolver.
- Every cryptographic purpose has a distinct key ID and allowlisted secret name. Startup preflight loads all configured key versions and rejects duplicate key material across purposes/versions.
- The configured public origin must appear in the exact browser Origin allowlist.
- preflight verifies PostgreSQL, Redis, secret material, Argon2id hashing/policy, TOTP AES-256-GCM encrypt/decrypt and (when supported) mail transport verification.
- MFA authorization revalidates the live opaque session credential through the identity runtime or checks the active PostgreSQL password-verified login challenge; enrollment, recovery-code issuance and factor disable also require the handler-derived recent-password context. Raw session verifiers remain server-side and are never returned to the browser.
- The factory returns Fetch and Node handlers plus service objects. It does not read .env files, create cloud resources, bind a port, start a listener or invent credentials.

## Startup use

1. Construct the allowlisted secret provider using the deployment's approved secret manager.
2. Supply distinct random 32-byte key versions and map each key ID to its allowlisted secret name.
3. Inject live PostgreSQL, Redis, Argon2id, otplib, SMTP/mail gateway and trusted proxy dependencies.
4. Construct the subsystem and await preflight before mounting nodeHandler on the existing SCC HTTPS server.
5. Mount serviceBearerGuard in the worker transport using tenant/project values from trusted task routing.

## Still external

- No production database, Redis endpoint, secret manager, SMTP sender/credentials, TLS certificate, trusted proxy CIDR list or live server is configured by this repository.
- CI uses test doubles and disposable PostgreSQL/Redis containers. It does not deploy or send email.
- Production readiness still requires real infrastructure integration, security review, monitoring, backup/restore, incident response and end-to-end operational validation.
