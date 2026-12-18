import test from "node:test";
import assert from "node:assert/strict";
import { createAnthropicProvider } from "../src/anthropic-provider.mjs";
import { createToolRegistry, dispatchToolCall } from "../src/tool-registry.mjs";
import { executeTask } from "../src/execute-task.mjs";
import { BudgetLedger } from "../src/budget-ledger.mjs";
import { createApprovalRequest, payloadHash } from "../src/approval.mjs";

function fakeSideEffectStore() {
  const rows = new Map();
  const keyOf = input => input.toolName + ":" + input.idempotencyKey;
  return {
    rows,
    async begin(input) {
      const key = keyOf(input);
      const row = rows.get(key);
      if (!row) {
        rows.set(key, { status: "started", requestHash: input.requestHash });
        return { status: "acquired" };
      }
      if (row.requestHash !== input.requestHash) return { status: "key_conflict" };
      if (row.status === "succeeded") return { status: "replayed", resultReference: row.resultReference };
      if (row.status === "retryable") {
        row.status = "started";
        return { status: "acquired" };
      }
      return { status: row.status === "indeterminate" ? "indeterminate" : "in_progress_or_unknown" };
    },
    async complete(input) {
      const row = rows.get(keyOf(input));
      if (!row || row.status !== "started") return false;
      row.status = "succeeded";
      row.resultReference = input.resultReference;
      return true;
    },
    async markIndeterminate(input) {
      const row = rows.get(keyOf(input));
      if (!row || row.status !== "started") return false;
      row.status = "indeterminate";
      return true;
    },
    async abortBeforeExecution(input) {
      const row = rows.get(keyOf(input));
      if (!row || row.status !== "started") return false;
      row.status = "retryable";
      return true;
    }
  };
}

const executionContext = (idempotencyKey = "effect-1") => ({
  tenantId: "tenant-1", projectId: "project-1", planId: "plan-1",
  taskId: "task-1", workerId: "worker-123456789012",
  idempotencyKey, fencingToken: "1"
});

test("Anthropic adapter normalizes Messages API responses and disables hidden SDK retries", async () => {
  let optionsSeen;
  const provider = createAnthropicProvider({
    client: { messages: { create: async (_request, options) => {
      optionsSeen = options;
      return { id: "msg_1", _request_id: "req_1", model: "claude-test", role: "assistant",
        content: [{ type: "text", text: "Ready" }], stop_reason: "end_turn",
        usage: { input_tokens: 12, output_tokens: 7 } };
    } } }
  });
  const result = await provider.createMessage({ model: "claude-test", max_tokens: 50, messages: [{ role: "user", content: "Hi" }] });
  assert.equal(result.requestId, "req_1");
  assert.deepEqual(result.usage, { inputTokens: 12, outputTokens: 7 });
  assert.equal(optionsSeen.maxRetries, 0);
  assert.equal(optionsSeen.timeout, 60_000);
});

test("tool registry exposes only allowlisted definitions and denies unlisted execution", async () => {
  let calls = 0;
  const registry = createToolRegistry([{ name: "read_status", description: "Read status",
    inputSchema: { type: "object", properties: { project: { type: "string" } }, required: ["project"], additionalProperties: false },
    effect: "read", execute: async () => { calls += 1; return "ok"; } }]);
  assert.equal(registry.definitions({ allowedTools: [] }).length, 0);
  const denied = await dispatchToolCall({ toolCall: { name: "read_status", input: { project: "x" } }, registry });
  assert.equal(denied.status, "denied");
  assert.equal(calls, 0);
});

test("write tools require approval bound to the exact payload and durable side-effect execution", async () => {
  let calls = 0;
  const registry = createToolRegistry([{ name: "update_record", description: "Update record",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    effect: "write", target: "test-system", supportsIdempotency: true,
    execute: async () => { calls += 1; return "updated"; } }]);
  assert.equal(registry.get("update_record").execute, undefined,
    "public registry lookup must not expose a raw write adapter");
  const toolCall = { name: "update_record", input: { id: "42" } };
  const pending = await dispatchToolCall({ toolCall, registry, allowedTools: ["update_record"] });
  assert.equal(pending.status, "approval_required");
  const approvalRequest = createApprovalRequest({ action: "tool:update_record", target: "test-system",
    payload: { toolName: "update_record", input: toolCall.input }, expiresAt: 5000 });
  const store = fakeSideEffectStore();
  const result = await dispatchToolCall({ toolCall, registry, allowedTools: ["update_record"], approvalRequest,
    approval: { requestId: approvalRequest.requestId, approverId: "human-1", approved: true },
    requireDurableApproval: false, sideEffectStore: store, executionContext: executionContext(), now: 4000 });
  assert.equal(result.status, "executed");
  assert.equal(calls, 1);

  const changed = await dispatchToolCall({ toolCall: { ...toolCall, input: { id: "43" } }, registry,
    allowedTools: ["update_record"], approvalRequest,
    approval: { requestId: approvalRequest.requestId, approverId: "human-1", approved: true },
    requireDurableApproval: false, sideEffectStore: fakeSideEffectStore(),
    executionContext: executionContext("effect-2"), now: 4000 });
  assert.equal(changed.status, "approval_required");
  assert.equal(calls, 1);
});

test("durable approval is consumed after a fenced claim and before the provider executes", async () => {
  const events = [];
  const registry = createToolRegistry([{ name: "publish_document", description: "Publish document",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    effect: "write", target: "workspace:docs", supportsIdempotency: true,
    execute: async () => { events.push("provider"); return { reference: "published:doc-7" }; } }]);
  const toolCall = { name: "publish_document", input: { id: "doc-7" } };
  const approvalRequest = { requestId: "approval-7", action: "tool:publish_document", target: "workspace:docs" };
  const expectedHash = payloadHash({ toolName: "publish_document", input: toolCall.input });
  const approvalStore = { async consume(input) {
    events.push("approval");
    assert.equal(input.requestId, "approval-7");
    assert.equal(input.action, "tool:publish_document");
    assert.equal(input.target, "workspace:docs");
    assert.equal(input.payloadHash, expectedHash);
    return { status: "consumed" };
  } };
  const context = { tenantId: "tenant-1", projectId: "project-1", principalId: "user-1" };
  const store = fakeSideEffectStore();
  const begin = store.begin.bind(store);
  store.begin = async input => {
    events.push("claim");
    return begin(input);
  };
  const result = await dispatchToolCall({ toolCall, registry, allowedTools: ["publish_document"],
    approvalRequest, approvalStore, approvalContext: context, requireDurableApproval: true,
    sideEffectStore: store, executionContext: executionContext("publish-7") });
  assert.equal(result.status, "executed");
  assert.deepEqual(events, ["claim", "approval", "provider"]);
});

test("completed idempotent writes replay without repeating the provider call or consuming a second approval", async () => {
  let calls = 0;
  let consumeCalls = 0;
  const registry = createToolRegistry([{ name: "publish_document", description: "Publish document",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    effect: "write", target: "workspace:docs", supportsIdempotency: true,
    execute: async () => { calls += 1; return { reference: "published:doc-7" }; } }]);
  const toolCall = { name: "publish_document", input: { id: "doc-7" } };
  const approvalRequest = { requestId: "approval-7", action: "tool:publish_document", target: "workspace:docs" };
  const approvalStore = { async consume() { consumeCalls += 1; return { status: "consumed" }; } };
  const context = { tenantId: "tenant-1", projectId: "project-1", principalId: "user-1" };
  const store = fakeSideEffectStore();
  const args = { toolCall, registry, allowedTools: ["publish_document"], approvalRequest,
    approvalStore, approvalContext: context, requireDurableApproval: true,
    sideEffectStore: store, executionContext: executionContext("publish-replay") };
  assert.equal((await dispatchToolCall(args)).status, "executed");
  assert.equal((await dispatchToolCall(args)).status, "replayed");
  assert.equal(calls, 1);
  assert.equal(consumeCalls, 1);
});

test("approval denial releases the unexecuted ledger claim and never calls the provider", async () => {
  let calls = 0;
  const registry = createToolRegistry([{ name: "delete_record", description: "Delete record",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    effect: "write", target: "database:records", supportsIdempotency: true,
    execute: async () => { calls += 1; } }]);
  const store = fakeSideEffectStore();
  const result = await dispatchToolCall({
    toolCall: { name: "delete_record", input: { id: "r-1" } }, registry,
    allowedTools: ["delete_record"],
    approvalRequest: { requestId: "approval-denied", action: "tool:delete_record", target: "database:records" },
    approvalStore: { async consume() { return { status: "denied" }; } },
    approvalContext: { tenantId: "tenant-1", projectId: "project-1", principalId: "user-1" },
    sideEffectStore: store, executionContext: executionContext("delete-1")
  });
  assert.equal(result.status, "approval_required");
  assert.equal(calls, 0);
  assert.equal(store.rows.get("delete_record:delete-1").status, "retryable");
});

test("write tools cannot bypass the durable side-effect ledger", async () => {
  let calls = 0;
  let consumes = 0;
  const registry = createToolRegistry([{ name: "delete_record", description: "Delete record",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    effect: "write", target: "database:records", supportsIdempotency: true,
    execute: async () => { calls += 1; } }]);
  const result = await dispatchToolCall({
    toolCall: { name: "delete_record", input: { id: "r-1" } }, registry,
    allowedTools: ["delete_record"],
    approvalRequest: { requestId: "approval-1", action: "tool:delete_record", target: "database:records" },
    approvalStore: { async consume() { consumes += 1; return { status: "consumed" }; } },
    approvalContext: { tenantId: "tenant-1", projectId: "project-1", principalId: "user-1" }
  });
  assert.equal(result.status, "write_pipeline_required");
  assert.equal(consumes, 0);
  assert.equal(calls, 0);
});

test("production write dispatch refuses the in-memory approval fallback when durable approval is required", async () => {
  let calls = 0;
  const registry = createToolRegistry([{ name: "delete_record", description: "Delete record",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    effect: "write", target: "database:records", supportsIdempotency: true, execute: async () => { calls += 1; } }]);
  const toolCall = { name: "delete_record", input: { id: "r-1" } };
  const approvalRequest = createApprovalRequest({ action: "tool:delete_record", target: "database:records",
    payload: { toolName: "delete_record", input: toolCall.input }, expiresAt: 5000 });
  const result = await dispatchToolCall({ toolCall, registry, allowedTools: ["delete_record"],
    approvalRequest, approval: { requestId: approvalRequest.requestId, approverId: "human-1", approved: true },
    now: 4000 });
  assert.equal(result.status, "approval_required");
  assert.equal(result.reason, "durable_approval_store_required");
  assert.equal(calls, 0);
});

test("execution coordinator enforces budgets, returns tool calls pending, and records usage", async () => {
  const ledger = new BudgetLedger({ maxCalls: 1, maxInputTokens: 100, maxOutputTokens: 50, maxTotalTokens: 150 });
  const events = [];
  const result = await executeTask({ taskId: "task-1", provider: { createMessage: async () => ({
    requestId: "req-2", content: [{ type: "tool_use", id: "tool-1", name: "read_status", input: {} }],
    usage: { inputTokens: 20, outputTokens: 5 }, stopReason: "tool_use"
  }) }, budgetLedger: ledger, request: { model: "claude-test", messages: [], max_tokens: 40 },
  estimatedInputTokens: 30, telemetry: event => events.push(event) });
  assert.equal(result.status, "tool_calls_pending");
  assert.equal(result.toolCalls[0].name, "read_status");
  assert.equal(result.usage.totalTokens, 25);
  assert.ok(events.some(event => event.type === "task.completed"));
});

test("execution coordinator retries a transient provider failure only within configured bound", async () => {
  let calls = 0;
  const ledger = new BudgetLedger({ maxCalls: 2, maxInputTokens: 100, maxOutputTokens: 50, maxTotalTokens: 150 });
  const result = await executeTask({ provider: { createMessage: async () => {
    calls += 1;
    if (calls === 1) { const error = new Error("busy"); error.status = 503; throw error; }
    return { content: [{ type: "text", text: "done" }], usage: { inputTokens: 5, outputTokens: 3 } };
  } }, budgetLedger: ledger, request: { model: "claude-test", messages: [], max_tokens: 20 },
  estimatedInputTokens: 10, retryBaseDelayMs: 0, maxRetries: 1 });
  assert.equal(result.status, "succeeded");
  assert.equal(result.attempts, 2);
  assert.equal(calls, 2);
});

test("execution coordinator distinguishes its timeout from caller cancellation", async () => {
  const ledger = new BudgetLedger({ maxCalls: 1, maxInputTokens: 100, maxOutputTokens: 50, maxTotalTokens: 150 });
  const result = await executeTask({ provider: { createMessage: async (_request, { signal }) => new Promise((_, reject) => {
    const keepEventLoopAlive = setTimeout(() => reject(new Error("timeout signal was not raised")), 100);
    const onAbort = () => { clearTimeout(keepEventLoopAlive); reject(signal.reason); };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }) }, budgetLedger: ledger, request: { model: "claude-test", messages: [], max_tokens: 20 },
  estimatedInputTokens: 10, timeoutMs: 5, maxRetries: 0 });
  assert.equal(result.status, "timed_out");
});
