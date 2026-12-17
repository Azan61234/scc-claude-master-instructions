import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresMemoryStore } from "../src/postgres-memory-store.mjs";

function fakePool({ failOnInsert = false } = {}) {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (failOnInsert && sql.includes("INSERT INTO")) throw new Error("insert failed");
      if (sql.includes("SELECT id, tenant_id")) {
        return { rows: [{
          id: "memory-1", tenant_id: "tenant-a", project_id: "project-a",
          memory_key: "brand.voice", value_text: "concise", classification: "project",
          source_type: "decision", source_ref: "decision:1",
          source_observed_at: new Date("2026-01-01T00:00:00Z"), confidence: "0.9",
          status: "active", supersedes: null,
          created_at: new Date("2026-01-02T00:00:00Z"),
          expires_at: new Date("2026-04-02T00:00:00Z")
        }] };
      }
      return { rows: [] };
    },
    release() { calls.push({ sql: "RELEASE", values: [] }); }
  };
  return { pool: { async connect() { return client; } }, calls };
}

test("PostgreSQL list binds tenant/project scope and parameterizes key and limit", async () => {
  const { pool, calls } = fakePool();
  const store = createPostgresMemoryStore({ pool });
  const rows = await store.list({ tenantId: "tenant-a", projectId: "project-a", key: "brand.voice", limit: 10 });
  assert.equal(rows[0].tenantId, "tenant-a");
  assert.equal(rows[0].source.ref, "decision:1");
  const scope = calls.find(call => call.sql.includes("set_config"));
  assert.deepEqual(scope.values, ["tenant-a", "project-a"]);
  const select = calls.find(call => call.sql.includes("SELECT id, tenant_id"));
  assert.deepEqual(select.values, ["tenant-a", "project-a", "brand.voice", 10]);
  assert.ok(calls.some(call => call.sql === "COMMIT"));
  assert.ok(calls.some(call => call.sql === "RELEASE"));
});

test("PostgreSQL append supersedes the prior active revision transactionally", async () => {
  const { pool, calls } = fakePool();
  const store = createPostgresMemoryStore({ pool });
  await store.append({
    id: "memory-2", tenantId: "tenant-a", projectId: "project-a",
    key: "brand.voice", value: "direct", classification: "project",
    source: { type: "decision", ref: "decision:2", observedAt: 1767225600000 },
    confidence: 1, supersedes: "memory-1", createdAt: 1767312000000, expiresAt: 1775001600000
  });
  const update = calls.find(call => call.sql.includes("UPDATE scc_project_memory"));
  assert.deepEqual(update.values, ["tenant-a", "project-a", "brand.voice"]);
  assert.ok(calls.some(call => call.sql.includes("INSERT INTO scc_project_memory")));
  assert.ok(calls.some(call => call.sql === "COMMIT"));
});

test("PostgreSQL append rolls back and releases the connection on failure", async () => {
  const { pool, calls } = fakePool({ failOnInsert: true });
  const store = createPostgresMemoryStore({ pool });
  await assert.rejects(() => store.append({
    id: "memory-2", tenantId: "tenant-a", projectId: "project-a",
    key: "k", value: "v", classification: "project",
    source: { type: "decision", ref: "decision:2", observedAt: 1767225600000 },
    confidence: 1, supersedes: null, createdAt: 1767312000000, expiresAt: 1775001600000
  }), /insert failed/);
  assert.ok(calls.some(call => call.sql === "ROLLBACK"));
  assert.ok(calls.some(call => call.sql === "RELEASE"));
});

test("PostgreSQL store rejects missing scope and unsafe limits", async () => {
  const { pool } = fakePool();
  const store = createPostgresMemoryStore({ pool });
  await assert.rejects(() => store.list({ tenantId: "", projectId: "p", limit: 1 }), /tenantId/);
  await assert.rejects(() => store.list({ tenantId: "t", projectId: "p", limit: 101 }), /limit/);
});
