import test from "node:test";
import assert from "node:assert/strict";
import { createStripeApiV1WriteAdapter } from "../src/stripe-api-v1-adapter.mjs";
import { executeIdempotentSideEffect } from "../src/idempotent-side-effect.mjs";

function response(status, payload, requestId = "req_test_123") {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(payload); },
    headers: { get(name) { return name === "request-id" ? requestId : null; } }
  };
}

test("Stripe adapter pins the API host, POST method and provider idempotency header", async () => {
  const calls = [];
  const adapter = createStripeApiV1WriteAdapter({
    secretProvider: { async getRequired(name) { assert.equal(name, "STRIPE_SECRET_KEY"); return "sk_test_fake"; } },
    endpoint: "/payment_intents",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return response(200, { id: "pi_123", object: "payment_intent", status: "requires_payment_method" });
    }
  });
  const result = await adapter.execute(
    { amount: 1200, currency: "usd", metadata: { order_id: "order-123" } },
    { idempotencyKey: "scc-order-123", fencingToken: "8" }
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.stripe.com/v1/payment_intents");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers["Idempotency-Key"], "scc-order-123");
  assert.equal(calls[0].options.headers.Authorization, "Bearer sk_test_fake");
  assert.match(calls[0].options.body, /metadata%5Border_id%5D=order-123/);
  assert.equal(result.reference, "pi_123");
  assert.equal(result.requestId, "req_test_123");
  assert.equal(adapter.idempotencyRetentionMs, 23 * 60 * 60 * 1000);
  assert.equal(adapter.supportsFencing, false);
});

test("Stripe adapter never retries provider failures and exposes only a safe error code", async () => {
  let calls = 0;
  const adapter = createStripeApiV1WriteAdapter({
    secretProvider: { async getRequired() { return "sk_test_fake"; } },
    endpoint: "/refunds",
    fetchImpl: async () => { calls += 1; return response(500, { error: { message: "private provider detail" } }); }
  });
  await assert.rejects(
    () => adapter.execute({ payment_intent: "pi_123" }, { idempotencyKey: "refund-123", fencingToken: 1 }),
    error => error.code === "STRIPE_HTTP_500" && !error.message.includes("private provider detail")
  );
  assert.equal(calls, 1);
});

test("Stripe adapter rejects unsafe endpoint, key and non-JSON parameter values", async () => {
  const base = { secretProvider: { async getRequired() { return "sk_test_fake"; } } };
  assert.throws(() => createStripeApiV1WriteAdapter({ ...base, endpoint: "https://attacker.test" }), /endpoint path/);
  const adapter = createStripeApiV1WriteAdapter({ ...base, endpoint: "/customers" });
  await assert.rejects(() => adapter.execute({}, { idempotencyKey: "bad key", fencingToken: 1 }), /unsupported characters/);
  await assert.rejects(() => adapter.execute({ amount: Number.NaN }, { idempotencyKey: "valid-key", fencingToken: 1 }), /finite/);
});

test("Stripe adapter requires an idempotency key and SCC fencing context", async () => {
  const adapter = createStripeApiV1WriteAdapter({
    secretProvider: { async getRequired() { return "sk_test_fake"; } },
    endpoint: "/customers",
    fetchImpl: async () => response(200, { id: "cus_123" })
  });
  await assert.rejects(() => adapter.execute({}, { fencingToken: 1 }), /idempotency key/);
  await assert.rejects(() => adapter.execute({}, { idempotencyKey: "customer-1" }), /fencing context/);
});

test("idempotent wrapper passes provider retention limit to the durable ledger", async () => {
  let claimInput;
  const store = {
    async begin(input) { claimInput = input; return { status: "provider_key_expired" }; },
    async complete() { throw new Error("must not execute"); },
    async markIndeterminate() { throw new Error("must not execute"); }
  };
  let calls = 0;
  const tool = {
    name: "stripe_payment_intents", effect: "write", supportsIdempotency: true,
    idempotencyRetentionMs: 23 * 60 * 60 * 1000,
    async execute() { calls += 1; }
  };
  const result = await executeIdempotentSideEffect({
    store, tool, input: { amount: 100 }, tenantId: "tenant-a", projectId: "project-a",
    planId: "plan-a", taskId: "task-a", workerId: "worker-a",
    idempotencyKey: "order-1", fencingToken: 1
  });
  assert.equal(claimInput.maxIdempotencyAgeMs, 23 * 60 * 60 * 1000);
  assert.equal(result.status, "provider_key_expired");
  assert.equal(calls, 0);
});
