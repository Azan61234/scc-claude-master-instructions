import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { selectModel } from "../src/model-router.mjs";
import { loadAgentRegistry, discoverAgents } from "../src/registry.mjs";
import { BudgetLedger } from "../src/budget-ledger.mjs";
import { createApprovalRequest, verifyApproval } from "../src/approval.mjs";
import { planTask } from "../src/plan-task.mjs";

const catalog = JSON.parse(fs.readFileSync("../config/model-catalog.example.json", "utf8"));
const registry = loadAgentRegistry();

test("simple tasks use Haiku and deterministic tasks skip model selection", () => {
  assert.equal(selectModel({ task: { complexity: "low" }, catalog }).tier, "haiku");
  assert.equal(selectModel({ task: { executionMode: "deterministic" }, catalog }).tier, "deterministic");
});

test("complex tasks use Opus and failed Opus verification escalates to Fable", () => {
  assert.equal(selectModel({ task: { complexity: "high" }, catalog }).tier, "opus");
  assert.equal(selectModel({ task: { complexity: "high" }, catalog, previousAttempt: { tier: "opus", verifierPassed: false } }).tier, "fable");
});

test("Fable is terminal and does not loop", () => {
  assert.throws(() => selectModel({ task: { complexity: "exceptional" }, catalog, previousAttempt: { tier: "fable" } }), /terminal tier/);
});

test("registry discovery returns active relevant specialists only", () => {
  const matches = discoverAgents({ registry, query: "technical SEO audit", limit: 2 });
  assert.ok(matches.some(item => item.id === "seo.technical.auditor"));
  assert.ok(matches.length <= 2);
});

test("budget ledger blocks calls that exceed limits", () => {
  const ledger = new BudgetLedger({ maxCalls: 1, maxInputTokens: 100, maxOutputTokens: 50, maxTotalTokens: 150 });
  const reservation = ledger.reserve({ estimatedInputTokens: 80, maxOutputTokens: 40 });
  assert.equal(reservation.allowed, true);
  ledger.settle(reservation.reservationId, { inputTokens: 80, outputTokens: 40 });
  assert.deepEqual(ledger.reserve({ estimatedInputTokens: 1, maxOutputTokens: 1 }), { allowed: false, reason: "call_limit" });
});

test("approval is bound to the exact payload and expiry", () => {
  const payload = { target: "staging", version: "1.2.0" };
  const request = createApprovalRequest({ action: "deploy", target: "staging", payload, expiresAt: 5000 });
  const approval = { requestId: request.requestId, approverId: "user-1", approved: true };
  assert.equal(verifyApproval({ request, approval, payload, now: 4000 }).valid, true);
  assert.deepEqual(verifyApproval({ request, approval, payload: { ...payload, version: "1.2.1" }, now: 4000 }), { valid: false, reason: "payload_changed" });
  assert.deepEqual(verifyApproval({ request, approval, payload, now: 6000 }), { valid: false, reason: "approval_expired" });
});

test("task planning never claims to have executed external actions", () => {
  const plan = planTask({ task: { objective: "Deploy release", query: "release readiness", action: "deploy", complexity: "high" }, registry, modelCatalog: catalog });
  assert.equal(plan.requiresApproval, true);
  assert.equal(plan.executionStarted, false);
});
