import test from "node:test";
import assert from "node:assert/strict";
import { createInMemoryMemoryStore, createMemoryService } from "../src/memory-service.mjs";
import { runEvaluationSuite } from "../src/evaluation.mjs";

function memoryFixture() {
  let now = 1_800_000_000_000;
  const store = createInMemoryMemoryStore();
  return { store, memory: createMemoryService({ store, clock: () => now, maxAgeMs: 10_000 }),
    advance: ms => { now += ms; } };
}

test("memory records require provenance and are isolated by tenant and project", async () => {
  const { memory } = memoryFixture();
  const record = await memory.remember({ tenantId: "tenant-a", projectId: "project-a", key: "brand.voice",
    value: "Concise and professional", source: { type: "user_decision", ref: "conversation:42" } });
  assert.equal(record.conflict, false);
  assert.equal((await memory.retrieve({ tenantId: "tenant-a", projectId: "project-a" })).length, 1);
  assert.equal((await memory.retrieve({ tenantId: "tenant-b", projectId: "project-a" })).length, 0);
  assert.equal((await memory.retrieve({ tenantId: "tenant-a", projectId: "project-b" })).length, 0);
});

test("memory appends revisions and explicitly flags conflicting values", async () => {
  const { memory } = memoryFixture();
  const first = { tenantId: "t", projectId: "p", key: "tone", value: "formal",
    source: { type: "approved_brief", ref: "brief:v1" } };
  await memory.remember(first);
  const second = await memory.remember({ ...first, value: "conversational",
    source: { type: "approved_brief", ref: "brief:v2" } });
  assert.equal(second.conflict, true);
  assert.ok(second.supersedes);
  const current = await memory.retrieve({ tenantId: "t", projectId: "p", key: "tone" });
  assert.equal(current.length, 1);
  assert.equal(current[0].value, "conversational");
});

test("memory expires records and rejects restricted classifications", async () => {
  const { memory, advance } = memoryFixture();
  await assert.rejects(() => memory.remember({ tenantId: "t", projectId: "p", key: "secret",
    value: "do not store", classification: "restricted", source: { type: "note", ref: "n1" } }), /classification/);
  await memory.remember({ tenantId: "t", projectId: "p", key: "temporary", value: "short-lived",
    source: { type: "note", ref: "n2" } });
  advance(10_001);
  assert.equal((await memory.retrieve({ tenantId: "t", projectId: "p" })).length, 0);
});

test("memory retrieval enforces configured result bounds", async () => {
  const { memory } = memoryFixture();
  await assert.rejects(() => memory.retrieve({ tenantId: "t", projectId: "p", limit: 101 }), /limit/);
});

test("evaluation suite reports deterministic assertion outcomes", async () => {
  const report = await runEvaluationSuite({ suite: { id: "smoke", version: "1", cases: [
    { id: "ok", input: { prompt: "hello" }, assertions: [
      { type: "status_equals", value: "succeeded" },
      { type: "text_includes", value: "hello" }
    ] },
    { id: "bad", input: {}, assertions: [{ type: "field_equals", path: "status", value: "succeeded" }] }
  ] }, executeCase: async input => ({ status: "succeeded", text: input.prompt ?? "other" }) });
  assert.equal(report.total, 2);
  assert.equal(report.passed, 1);
  assert.equal(report.failed, 1);
  assert.equal(report.passRate, 0.5);
});

test("evaluation rejects duplicate case IDs and bounds suite size", async () => {
  const duplicate = { id: "dup", input: {}, assertions: [{ type: "status_equals", value: "ok" }] };
  await assert.rejects(() => runEvaluationSuite({ suite: { id: "x", cases: [duplicate, duplicate] },
    executeCase: async () => ({ status: "ok" }) }), /Duplicate/);
  await assert.rejects(() => runEvaluationSuite({ suite: { id: "x", cases: [duplicate, duplicate] },
    executeCase: async () => ({ status: "ok" }), maxCases: 1 }), /maxCases/);
});

test("evaluation captures execution errors instead of aborting the suite", async () => {
  const report = await runEvaluationSuite({ suite: { id: "errors", cases: [
    { id: "throws", input: {}, assertions: [{ type: "status_equals", value: "ok" }] },
    { id: "works", input: {}, assertions: [{ type: "status_equals", value: "ok" }] }
  ] }, executeCase: async (_input, meta) => {
    if (meta.caseId === "throws") throw new Error("synthetic failure");
    return { status: "ok" };
  } });
  assert.equal(report.results[0].status, "error");
  assert.equal(report.results[1].status, "passed");
});
