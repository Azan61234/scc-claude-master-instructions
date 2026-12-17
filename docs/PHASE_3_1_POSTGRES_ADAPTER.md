# Phase 3.1 — PostgreSQL Memory Adapter

## Delivered in this branch

- A pg-compatible pool adapter implementing the Phase 3 memory store contract.
- Parameterized queries for all values; no dynamic SQL values are interpolated.
- Transaction-local tenant/project context using PostgreSQL set_config.
- Transactional revision supersession and append.
- A row-level security migration that scopes reads and writes to the transaction context.
- Unit tests with a fake pg-compatible client for query binding, transaction commit/rollback and connection release.

## Runtime integration

Create a pg Pool in the trusted application composition root, then pass it to createPostgresMemoryStore({ pool }) and inject the resulting store into createMemoryService({ store }). Do not construct the pool or expose credentials inside an agent tool.

## Mandatory deployment controls

- Apply migrations 001 and 002 through a reviewed deployment migration process.
- Use a dedicated application role that is not a superuser, table owner, or BYPASSRLS role.
- Grant only the required SELECT, INSERT and UPDATE privileges.
- Keep tenantId and projectId sourced from authenticated application context. Never accept them from model output or an untrusted tool payload.
- Store database credentials in the deployment secret manager.
- Add real PostgreSQL integration tests proving cross-tenant and cross-project isolation before enabling production writes.
- Define backup/restore, encryption, retention and deletion procedures before production use.

## Verification boundary

The included tests use a fake database client. They verify adapter query construction and transaction handling, but do not prove PostgreSQL RLS behavior. No database has been provisioned, no migration has been applied, and no production credentials or data have been accessed.
