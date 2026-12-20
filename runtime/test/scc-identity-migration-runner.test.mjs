import assert from "node:assert/strict";
import test from "node:test";
import {
  applySccIdentityMigrations,
  loadSccIdentityMigrations,
  stripSccIdentityMigrationTransaction
} from "../src/scc-identity-migration-runner.mjs";

function fakePool({ applied = [], failOnSql } = {}) {
  const queries = [];
  const ledger = [...applied];
  let released = false;
  let releaseError;
  const client = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.startsWith("SELECT migration_version, migration_name, checksum")) {
        return { rows: [...ledger], rowCount: ledger.length };
      }
      if (sql.startsWith("INSERT INTO scc_schema_migrations")) {
        ledger.push({
          migration_version: params[0],
          migration_name: params[1],
          checksum: params[2]
        });
        return { rows: [], rowCount: 1 };
      }
      if (failOnSql && sql.includes(failOnSql)) throw new Error("simulated migration failure");
      return { rows: [], rowCount: 0 };
    },
    release(error) {
      released = true;
      releaseError = error;
    }
  };
  return {
    pool: { async connect() { return client; } },
    queries, ledger,
    get released() { return released; },
    get releaseError() { return releaseError; }
  };
}

test("loads SCC identity migrations in version order with stable SHA-256 checksums", async () => {
  const migrations = await loadSccIdentityMigrations();
  assert.deepEqual(migrations.map(item => item.version), ["010", "011"]);
  assert.equal(migrations[0].name, "scc_identity_core");
  assert.equal(migrations[1].name, "scc_auth_challenges");
  for (const migration of migrations) {
    assert.match(migration.checksum, /^[a-f0-9]{64}$/);
    assert.match(migration.sql, /^BEGIN;/);
    assert.match(migration.sql.trimEnd(), /COMMIT;$/);
  }
});

test("strips only the outer migration transaction wrapper", () => {
  const sql = "BEGIN;\nCREATE FUNCTION example() RETURNS void AS $$ BEGIN RETURN; END; $$ LANGUAGE plpgsql;\nCOMMIT;";
  const body = stripSccIdentityMigrationTransaction(sql);
  assert.match(body, /CREATE FUNCTION/);
  assert.match(body, /BEGIN RETURN; END;/);
  assert.doesNotMatch(body, /^BEGIN;/);
  assert.throws(() => stripSccIdentityMigrationTransaction("SELECT 1;"), /outer BEGIN\/COMMIT wrapper/);
});

test("applies migrations once in order and records immutable checksums", async () => {
  const migrations = await loadSccIdentityMigrations();
  const fake = fakePool();
  const result = await applySccIdentityMigrations({ pool: fake.pool, migrations });
  assert.deepEqual(result.appliedVersions, ["010", "011"]);
  assert.deepEqual(result.skippedVersions, []);
  assert.deepEqual(fake.ledger.map(row => row.migration_version), ["010", "011"]);
  assert.ok(fake.queries.some(item => item.sql === "SELECT pg_advisory_lock(hashtextextended('scc-identity-migrations', 0))"));
  assert.ok(fake.queries.some(item => item.sql === "SELECT pg_advisory_unlock(hashtextextended('scc-identity-migrations', 0))"));
  assert.ok(fake.queries.some(item => item.sql.startsWith("CREATE TABLE IF NOT EXISTS scc_schema_migrations (")));
  assert.equal(fake.queries.filter(item => item.sql === "BEGIN").length, 2);
  assert.equal(fake.queries.filter(item => item.sql === "COMMIT").length, 2);
  assert.equal(fake.released, true);
  assert.equal(fake.releaseError, undefined);
});

test("skips migrations already applied with matching checksums", async () => {
  const migrations = await loadSccIdentityMigrations();
  const fake = fakePool({
    applied: migrations.map(({ version, name, checksum }) => ({
      migration_version: version, migration_name: name, checksum
    }))
  });
  const result = await applySccIdentityMigrations({ pool: fake.pool, migrations });
  assert.deepEqual(result.appliedVersions, []);
  assert.deepEqual(result.skippedVersions, ["010", "011"]);
  assert.equal(fake.queries.filter(item => item.sql.startsWith("CREATE TABLE IF NOT EXISTS scc_principals")).length, 0);
  assert.equal(fake.released, true);
});

test("fails closed on migration checksum drift or unknown database versions", async () => {
  const migrations = await loadSccIdentityMigrations();
  const drift = fakePool({
    applied: [{ migration_version: "010", migration_name: "scc_identity_core", checksum: "0".repeat(64) }]
  });
  await assert.rejects(
    applySccIdentityMigrations({ pool: drift.pool, migrations }),
    /checksum\/name drift/
  );
  assert.equal(drift.released, true);
  const unknown = fakePool({
    applied: [{ migration_version: "009", migration_name: "scc_legacy", checksum: "0".repeat(64) }]
  });
  await assert.rejects(
    applySccIdentityMigrations({ pool: unknown.pool, migrations }),
    /unknown SCC identity migration version/
  );
  assert.equal(unknown.released, true);
});

test("fails closed when the migration ledger contains a later version but omits an earlier one", async () => {
  const migrations = await loadSccIdentityMigrations();
  const fake = fakePool({
    applied: [{
      migration_version: migrations[1].version,
      migration_name: migrations[1].name,
      checksum: migrations[1].checksum
    }]
  });
  await assert.rejects(
    applySccIdentityMigrations({ pool: fake.pool, migrations }),
    /not a contiguous prefix/
  );
  assert.equal(fake.queries.filter(item => item.sql === "BEGIN").length, 0);
  assert.equal(fake.released, true);
});

test("rolls back a failed migration and never records its version", async () => {
  const fake = fakePool({ failOnSql: "SELECT FAIL" });
  await assert.rejects(
    applySccIdentityMigrations({
      pool: fake.pool,
      migrations: [{ version: "010", name: "scc_test", sql: "BEGIN; SELECT FAIL; COMMIT;" }]
    }),
    /simulated migration failure/
  );
  assert.ok(fake.queries.some(item => item.sql === "ROLLBACK"));
  assert.equal(fake.ledger.length, 0);
  assert.equal(fake.released, true);
  assert.match(fake.releaseError.message, /simulated migration failure/);
});
