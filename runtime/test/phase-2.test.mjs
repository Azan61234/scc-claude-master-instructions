import test from "node:test";
import assert from "node:assert/strict";
import { createAnthropicProvider } from "../src/anthropic-provider.mjs";
import { createToolRegistry, dispatchToolCall } from "../src/tool-registry.mjs";
import { executeTask } from "../src/execute-task.mjs";
import { BudgetLedger } from "../src/budget-ledger.mjs";
import { createApprovalRequest, payloadHash } from "../src/approval.mjs";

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

test("write tools require approval bound to the exact tool payload", async () => {
  let calls = 0;
  const registry = createToolRegistry([{ name: "update_record", description: "Update record",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    effect: "write", target: "test-system", execute: async () => { calls += 1; return "updated"; } }]);
  const toolCall = { name: "update_record", input: { id: "42" } };
  const pending = await dispatchToolCall({ toolCall, registry, allowedTools: ["update_record"] });
  assert.equal(pending.status, "approval_required");
  const approvalRequest = createApprovalRequest({ action: "tool:update_record", target: "test-system",
    payload: { toolName: "update_record", input: toolCall.input }, expiresAt: 5000 });
  const result = await dispatchToolCall({ toolCall, registry, allowedTools: ["update_record"], approvalRequest,
    approval: { requestId: approvalRequest.requestId, approverId: "human-1", approved: true }, requireDurableApproval: false, now: 4000 });
  assert.equal(result.status, "executed");
  assert.equal(calls, 1);
  const changed = await dispatchToolCall({ toolCall: { ...toolCall, input: { id: "43" } }, registry,
    allowedTools: ["update_record"], approvalRequest,
    approval: { requestId: approvalRequest.requestId, approverId: "human-1", approved: true }, requireDurableApproval: false, now: 4000 });
  assert.equal(changed.status, "approval_required");
  assert.equal(calls, 1);
});

test("durable approval is consumed before a write tool runs and cannot be reused", async () => {
  let calls = 0;
  let consumeCalls = 0;
  const registry = createToolRegistry([{ name: "publish_document", description: "Publish document",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    effect: "write", target: "workspace:docs", execute: async () => { calls += 1; return "published"; } }]);
  const toolCall = { name: "publish_document", input: { id: "doc-7" } };
  const approvalRequest = { requestId: "approval-7", action: "tool:publish_document", target: "workspace:docs" };
  const expectedHash = payloadHash({ toolName: "publish_document", input: toolCall.input });
  const approvalStore = { async consume(input) {
    consumeCalls += 1;
    assert.equal(input.requestId, "approval-7");
    assert.equal(input.action, "tool:publish_document");
    assert.equal(input.target, "workspace:docs");
    assert.equal(input.payloadHash, expectedHash);
    return { status: consumeCalls === 1 ? "consumed" : "already_consumed" };
  } };
  const context = { tenantId: "tenant-1", projectId: "project-1", principalId: "user-1" };
  const result = await dispatchToolCall({ toolCall, registry, allowedTools: ["publish_document"],
    approvalRequest, approvalStore, approvalContext: context, requireDurableApproval: true });
  assert.equal(result.status, "executed");
  const replay = await dispatchToolCall({ toolCall, registry, allowedTools: ["publish_document"],
    approvalRequest, approvalStore, approvalContext: context, requireDurableApproval: true });
  assert.equal(replay.status, "approval_required");
  assert.equal(replay.reason, "durable_approval_already_consumed");
  assert.equal(calls, 1);
  assert.equal(consumeCalls, 2);
});

test("production write dispatch refuses the in-memory approval fallback when durable approval is required", async () => {
  let calls = 0;
  const registry = createToolRegistry([{ name: "delete_record", description: "Delete record",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    effect: "write", target: "database:records", execute: async () => { calls += 1; } }]);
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
