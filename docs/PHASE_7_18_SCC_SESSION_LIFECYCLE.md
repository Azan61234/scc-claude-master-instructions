# Phase 7.18 — Human Session Idle Expiry

## Implemented

- Added `idleTimeoutMs` to the SCC identity runtime and composition root.
- Default idle timeout is 30 minutes, capped by the configured absolute `sessionTtlMs`.
- The idle timeout must be at least one minute and cannot exceed the absolute session TTL or 24 hours.
- Authentication now checks the absolute expiry, revocation state, active principal and idle window while refreshing `last_seen_at` in one PostgreSQL `UPDATE ... FROM ... RETURNING` statement.
- PostgreSQL's `NOW()` is used for both the activity timestamp and idle-window comparison. The application-provided clock remains authoritative for the existing absolute-expiry check.
- No raw session credential is persisted or returned by the store.
- No migration is required: `scc_auth_sessions.last_seen_at` already exists and is indexed with principal/expiry metadata.

## Security and concurrency properties

- Idle-expired sessions fail closed even if their absolute expiry is still in the future.
- Revoked sessions and inactive principals cannot be refreshed.
- The single-statement check-and-touch removes the read-then-touch race in which a session could be revoked or expire between a lookup and a separate activity update.
- Concurrent requests serialize through PostgreSQL row updates; successful activity refreshes use database time.
- Absolute expiry remains independent and is not extended by activity. This is a fixed maximum lifetime, not an unbounded sliding session.

## Configuration

```js
createSccIdentitySubsystem({
  // Existing required infrastructure and identity configuration...
  sessionTtlMs: 8 * 60 * 60 * 1000,
  idleTimeoutMs: 30 * 60 * 1000
});
```

For a one-hour absolute lifetime, the idle timeout must be between one minute and one hour. If omitted, it defaults to the smaller of 30 minutes and the absolute lifetime.

## Required verification

- Unit tests cover active session refresh, idle expiry, absolute expiry, revocation, key rotation and invalid timeout configuration.
- Repository tests assert that idle validation and `last_seen_at` refresh occur atomically in the same SQL statement and use PostgreSQL time.
- The full PostgreSQL/Redis CI integration suite remains the required merge gate.

## Still outside this phase

This phase does not implement periodic session-token rotation, breached-password screening, production secret-manager integration, real HTTPS/worker mounting, SMTP configuration, monitoring/SLOs, backup/restore drills or disaster recovery. Those require separate implementation and/or SCC-hosted infrastructure access. No production environment is changed by this phase.
