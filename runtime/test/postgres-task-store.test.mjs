import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresTaskStore } from "../src/postgres-task-store.mjs";

function fakePool() {
  const calls = [];
  let status = "queued";
  const row = () => ({
    tenant_id: "tenant-a", project_id: "project-a", plan_id: "plan-1",
    task_id: "task-1", specialist_id: "seo", status, attempt: status === "running" ? 1 : 0,
    created_at: new Date(), updated_at: new Date(), started_at: null, finished_at: null, error_code: null
  });
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes("INSERT INTO scc_task_runs")) return { rows: [row()] };
      if (sql.includes("SELECT status FROM scc_task_runs")) return { rows: [{ status }] };
      if (sql.includes("UPDATE scc_task_runs")) { status = values[4]; return { rows: [row()] }; }
      if (sql.includes("SELECT * FROM scc_task_runs")) return { rows: [row()] };
      return { rows: [] };
    },
    release() { calls.push({ sql: "RELEASE", values: [] }); }
  };
  return { pool: { connect: async () => client }, calls };
}

test("task store binds authenticated tenant scope and creates queued records", async () => {
  const { pool, calls } = fakePool();
  const store = createPostgresTaskStore({ pool });
  const task = await store.create({
    tenantId: "tenant-a", projectId: "project-a", planId: "plan-1",
    taskId: "task-1", specialistId: "seo"
  });
  assert.equal(task.status, "queued");
  assert.deepEqual(calls.find(c => c.sql.includes("set_config")).values, ["tenant-a", "project-a"]);
});

test("task store enforces legal state transitions", async () => {
  const { pool } = fakePool();
  const store = createPostgresTaskStore({ pool });
  const running = await store.transition({
    tenantId: "tenant-a", projectId: "project-a", planId: "plan-1", taskId: "task-1", status: "running"
  });
  assert.equal(running.status, "running");
  const requeued = await store.transition({
    tenantId: "tenant-a", projectId: "project-a", planId: "plan-1", taskId: "task-1", status: "queued"
  });
  assert.equal(requeued.status, "queued");

  await store.transition({
    tenantId: "tenant-a", projectId: "project-a", planId: "plan-1", taskId: "task-1", status: "running"
  });
  const succeeded = await store.transition({
    tenantId: "tenant-a", projectId: "project-a", planId: "plan-1", taskId: "task-1", status: "succeeded"
  });
  assert.equal(succeeded.status, "succeeded");

  await assert.rejects(() => store.transition({
    tenantId: "tenant-a", projectId: "project-a", planId: "plan-1", taskId: "task-1", status: "queued"
  }), /Invalid task transition/);
});

test("task store rejects missing scope and unknown statuses", async () => {
  const { pool } = fakePool();
  const store = createPostgresTaskStore({ pool });
  await assert.rejects(() => store.get({ tenantId: "", projectId: "p", planId: "x", taskId: "y" }), /tenantId/);
  await assert.rejects(() => store.transition({
    tenantId: "t", projectId: "p", planId: "x", taskId: "y", status: "invented"
  }), /Unknown task status/);
});
