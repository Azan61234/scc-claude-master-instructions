# Phase 7.16 — SCC identity migration runner

## Objective

Provide an explicit, serialized and auditable way to apply SCC-owned identity schema migrations before the application starts. The application runtime does not automatically execute DDL.

## Implementation

- `loadSccIdentityMigrations()` loads only versioned `NNN_scc_*.sql` files from `runtime/migrations`, sorts them by version and computes SHA-256 checksums.
- `applySccIdentityMigrations({ pool, migrations })` takes a dedicated PostgreSQL migration-role pool, obtains a PostgreSQL advisory lock, creates `scc_schema_migrations` and applies unapplied migrations in order.
- The runner strips only each migration's outer `BEGIN`/`COMMIT` wrapper and executes the body inside its own transaction, so the ledger insert commits atomically with each migration.
- Existing migration versions must match the stored name and checksum. Unknown versions, duplicate versions and checksum drift fail closed.
- Failed migrations roll back and are not recorded. The advisory lock is released and the client is returned or discarded safely.
- Startup preflight separately checks that every required identity table exists before authentication traffic is served.

## Operational boundary

Run migrations as a deployment step using a dedicated database role with DDL privileges. The normal SCC application role should not have schema-alteration privileges. Do not automatically run migrations on every web-worker startup, and do not point the migration runner at production until the migration plan, backups and rollback procedure are approved.

## Validation

Unit tests cover ordered loading, checksums, lock/unlock, idempotent re-runs, checksum drift, unknown versions and rollback after a failed migration. PostgreSQL/Redis integration tests continue to validate the actual schema and identity flows.
