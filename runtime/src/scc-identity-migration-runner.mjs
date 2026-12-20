import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATION_FILE = /^(\d{3})_(scc_[a-z0-9_-]+)\.sql$/;
const LOCK_SQL = "SELECT pg_advisory_lock(hashtextextended('scc-identity-migrations', 0))";
const UNLOCK_SQL = "SELECT pg_advisory_unlock(hashtextextended('scc-identity-migrations', 0))";
const CREATE_LEDGER_SQL = [
  "CREATE TABLE IF NOT EXISTS scc_schema_migrations (",
  "  migration_version text PRIMARY KEY CHECK (migration_version ~ '^[0-9]{3}$'),",
  "  migration_name text NOT NULL,",
  "  checksum text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),",
  "  applied_at timestamptz NOT NULL DEFAULT now()",
  ")"
].join("\n");

function normalizeMigrations(input) {
  if (!Array.isArray(input) || input.length === 0) {
    throw new TypeError("migrations must be a non-empty array");
  }
  const migrations = input.map(migration => {
    if (!migration || typeof migration !== "object" || Array.isArray(migration)) {
      throw new TypeError("migration must be an object");
    }
    const version = String(migration.version ?? "");
    const name = String(migration.name ?? "");
    const sql = migration.sql;
    if (!/^\d{3}$/.test(version)) throw new TypeError("migration version must be three digits");
    if (!/^scc_[a-z0-9_-]{1,80}$/.test(name)) throw new TypeError("migration name is invalid");
    if (typeof sql !== "string" || !sql.trim()) throw new TypeError("migration SQL is required");
    const checksum = createHash("sha256").update(sql, "utf8").digest("hex");
    if (migration.checksum !== undefined && migration.checksum !== checksum) {
      throw new Error("provided migration checksum does not match SQL content: " + version);
    }
    return Object.freeze({ version, name, sql, checksum });
  }).sort((left, right) => left.version.localeCompare(right.version));
  const versions = new Set();
  for (const migration of migrations) {
    if (versions.has(migration.version)) throw new Error("duplicate SCC identity migration version: " + migration.version);
    versions.add(migration.version);
  }
  return migrations;
}

export function stripSccIdentityMigrationTransaction(sql) {
  if (typeof sql !== "string") throw new TypeError("migration SQL must be a string");
  const match = /^\s*BEGIN\s*;\s*([\s\S]*?)\s*COMMIT\s*;\s*$/i.exec(sql);
  if (!match || !match[1].trim()) {
    throw new Error("SCC identity migration must have one outer BEGIN/COMMIT wrapper");
  }
  return match[1].trim();
}

export async function loadSccIdentityMigrations({
  directory = fileURLToPath(new URL("../migrations/", import.meta.url))
} = {}) {
  if (typeof directory !== "string" || !directory.trim()) {
    throw new TypeError("migration directory is required");
  }
  const entries = await readdir(directory, { withFileTypes: true });
  const files = entries
    .filter(entry => entry.isFile() && MIGRATION_FILE.test(entry.name))
    .map(entry => entry.name)
    .sort();
  if (files.length === 0) throw new Error("no SCC identity migration files were found");
  const migrations = [];
  for (const filename of files) {
    const match = MIGRATION_FILE.exec(filename);
    const sql = await readFile(join(directory, filename), "utf8");
    migrations.push({
      version: match[1],
      name: match[2],
      sql
    });
  }
  return Object.freeze(normalizeMigrations(migrations));
}

export async function applySccIdentityMigrations({ pool, migrations } = {}) {
  if (!pool || typeof pool.connect !== "function") {
    throw new TypeError("a PostgreSQL pool with connect() is required");
  }
  const normalized = normalizeMigrations(migrations);
  const client = await pool.connect();
  if (!client || typeof client.query !== "function" || typeof client.release !== "function") {
    throw new TypeError("pool.connect() must return a PostgreSQL client with query() and release()");
  }

  let lockAcquired = false;
  let primaryError;
  try {
    await client.query(LOCK_SQL);
    lockAcquired = true;
    await client.query(CREATE_LEDGER_SQL);
    const ledger = await client.query(
      "SELECT migration_version, migration_name, checksum FROM scc_schema_migrations ORDER BY migration_version"
    );
    if (!Array.isArray(ledger?.rows)) throw new Error("SCC migration ledger returned an invalid response");

    const known = new Map(normalized.map(migration => [migration.version, migration]));
    const appliedByVersion = new Map();
    for (const row of ledger.rows) {
      const version = String(row.migration_version ?? "");
      const migration = known.get(version);
      if (!migration) throw new Error("database contains an unknown SCC identity migration version: " + version);
      if (row.migration_name !== migration.name || String(row.checksum ?? "").trim() !== migration.checksum) {
        throw new Error("applied SCC identity migration checksum/name drift detected: " + version);
      }
      if (appliedByVersion.has(version)) throw new Error("duplicate migration ledger row: " + version);
      appliedByVersion.set(version, true);
    }

    let foundUnappliedMigration = false;
    for (const migration of normalized) {
      if (appliedByVersion.has(migration.version)) {
        if (foundUnappliedMigration) {
          throw new Error("SCC identity migration ledger is not a contiguous prefix; refusing out-of-order recovery");
        }
      } else {
        foundUnappliedMigration = true;
      }
    }

    const appliedVersions = [];
    const skippedVersions = [];
    for (const migration of normalized) {
      if (appliedByVersion.has(migration.version)) {
        skippedVersions.push(migration.version);
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(stripSccIdentityMigrationTransaction(migration.sql));
        await client.query(
          "INSERT INTO scc_schema_migrations (migration_version, migration_name, checksum) VALUES ($1, $2, $3)",
          [migration.version, migration.name, migration.checksum]
        );
        await client.query("COMMIT");
        appliedVersions.push(migration.version);
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
      }
    }
    return Object.freeze({
      appliedVersions: Object.freeze(appliedVersions),
      skippedVersions: Object.freeze(skippedVersions)
    });
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    let unlockError;
    if (lockAcquired) {
      try { await client.query(UNLOCK_SQL); }
      catch (error) { unlockError = error; }
    }
    try { client.release(primaryError ?? unlockError); } catch {}
    if (!primaryError && unlockError) throw unlockError;
  }
}
