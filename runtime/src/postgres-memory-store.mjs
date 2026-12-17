const INSERT_SQL = `
  INSERT INTO scc_project_memory (
    id, tenant_id, project_id, memory_key, value_text, classification,
    source_type, source_ref, source_observed_at, confidence, status,
    supersedes, created_at, expires_at
  ) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
    to_timestamp($13 / 1000.0), to_timestamp($14 / 1000.0)
  )
`;

function toEpoch(value) {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

function mapRow(row) {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    key: row.memory_key,
    value: row.value_text,
    classification: row.classification,
    source: {
      type: row.source_type,
      ref: row.source_ref,
      observedAt: toEpoch(row.source_observed_at)
    },
    confidence: Number(row.confidence),
    status: row.status,
    supersedes: row.supersedes,
    createdAt: toEpoch(row.created_at),
    expiresAt: toEpoch(row.expires_at)
  };
}

async function withScope(pool, scope, operation) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("pool.connect is required");
  const tenantId = typeof scope?.tenantId === "string" ? scope.tenantId.trim() : "";
  const projectId = typeof scope?.projectId === "string" ? scope.projectId.trim() : "";
  if (!tenantId || !projectId) throw new TypeError("tenantId and projectId are required");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT set_config('scc.tenant_id', $1, true), set_config('scc.project_id', $2, true)",
      [tenantId, projectId]
    );
    const result = await operation(client, { tenantId, projectId });
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * PostgreSQL implementation of the memory-service storage contract.
 * Requires a pg-compatible pool and a non-owner, non-superuser application role.
 * Tenant/project scope is bound in a transaction and independently enforced by RLS.
 */
export function createPostgresMemoryStore({ pool } = {}) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A pg-compatible pool is required");

  return Object.freeze({
    async append(record) {
      return withScope(pool, record, async (client, scope) => {
        await client.query(
          `UPDATE scc_project_memory
             SET status = 'superseded'
           WHERE tenant_id = $1 AND project_id = $2
             AND memory_key = $3 AND status = 'active'`,
          [scope.tenantId, scope.projectId, record.key]
        );
        await client.query(INSERT_SQL, [
          record.id, scope.tenantId, scope.projectId, record.key, record.value,
          record.classification, record.source.type, record.source.ref,
          new Date(record.source.observedAt), record.confidence, "active",
          record.supersedes, record.createdAt, record.expiresAt
        ]);
      });
    },

    async list({ tenantId, projectId, key, limit }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new TypeError("limit must be an integer between 1 and 100");
      }
      return withScope(pool, { tenantId, projectId }, async (client, scope) => {
        const values = [scope.tenantId, scope.projectId];
        let keyClause = "";
        if (key !== undefined) {
          values.push(key);
          keyClause = ` AND memory_key = $${values.length}`;
        }
        values.push(limit);
        const result = await client.query(
          `SELECT id, tenant_id, project_id, memory_key, value_text, classification,
                  source_type, source_ref, source_observed_at, confidence, status,
                  supersedes, created_at, expires_at
             FROM scc_project_memory
            WHERE tenant_id = $1 AND project_id = $2${keyClause}
            ORDER BY created_at DESC
            LIMIT $${values.length}`,
          values
        );
        return result.rows.map(mapRow);
      });
    }
  });
}
