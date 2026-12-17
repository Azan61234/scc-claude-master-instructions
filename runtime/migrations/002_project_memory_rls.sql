-- Apply after 001_project_memory.sql using the deployment migration process.
-- The application role must not be a superuser and must not have BYPASSRLS.
ALTER TABLE scc_project_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE scc_project_memory FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS scc_project_memory_scope_policy ON scc_project_memory;
CREATE POLICY scc_project_memory_scope_policy
  ON scc_project_memory
  USING (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  )
  WITH CHECK (
    tenant_id = current_setting('scc.tenant_id', true)
    AND project_id = current_setting('scc.project_id', true)
  );

-- Operational requirements:
-- 1. Use a dedicated application DB role with only required table privileges.
-- 2. The role must not own this table, be superuser, or have BYPASSRLS.
-- 3. Set scope only through the adapter's transaction-local set_config calls.
-- 4. Never expose arbitrary SQL or database credentials to model-generated tools.
-- 5. Verify isolation using two real tenants in an isolated PostgreSQL integration test.
