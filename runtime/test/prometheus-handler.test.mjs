import test from "node:test";
import assert from "node:assert/strict";
import { createRuntimeMetrics } from "../src/runtime-metrics.mjs";
import { createPrometheusMetricsHandler } from "../src/prometheus-handler.mjs";

function responseRecorder() {
  return {
    status: null, headers: null, body: null,
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.body = body; }
  };
}

test("metrics handler requires an injected authorization boundary", () => {
  assert.throws(() => createPrometheusMetricsHandler(), /getSnapshot/);
  assert.throws(() => createPrometheusMetricsHandler({ getSnapshot() {} }), /authorizeScrape/);
});

test("metrics handler denies unauthenticated and failed authorization checks", async () => {
  let snapshotCalls = 0;
  const handler = createPrometheusMetricsHandler({
    getSnapshot: () => { snapshotCalls += 1; return {}; },
    authorizeScrape: async () => { throw new Error("auth backend unavailable"); }
  });
  const response = responseRecorder();
  await handler({ method: "GET", url: "/metrics" }, response);
  assert.equal(response.status, 403);
  assert.equal(response.body, "Forbidden\n");
  assert.equal(snapshotCalls, 0);
});

test("metrics handler serves authenticated GET /metrics without cache", async () => {
  const metrics = createRuntimeMetrics();
  metrics.increment("tasks_claimed", 2);
  const handler = createPrometheusMetricsHandler({
    getSnapshot: () => metrics.snapshot(),
    authorizeScrape: async request => request.headers?.authorization === "Bearer monitoring-token"
  });
  const response = responseRecorder();
  await handler({
    method: "GET", url: "/metrics?format=prometheus",
    headers: { authorization: "Bearer monitoring-token" }
  }, response);
  assert.equal(response.status, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.match(response.headers["content-type"], /text\/plain/);
  assert.match(response.body, /scc_runtime_tasks_claimed_total 2/);
  assert.equal(response.body.includes("monitoring-token"), false);
});

test("metrics handler rejects wrong paths and methods", async () => {
  let authCalls = 0;
  const handler = createPrometheusMetricsHandler({
    getSnapshot: () => ({}),
    authorizeScrape: async () => { authCalls += 1; return true; }
  });
  const missing = responseRecorder();
  await handler({ method: "GET", url: "/debug" }, missing);
  assert.equal(missing.status, 404);
  const method = responseRecorder();
  await handler({ method: "POST", url: "/metrics" }, method);
  assert.equal(method.status, 405);
  assert.equal(method.headers.allow, "GET");
  assert.equal(authCalls, 0);
});

test("metrics handler returns a payload-free service error", async () => {
  const handler = createPrometheusMetricsHandler({
    getSnapshot: async () => { throw new Error("sensitive database URL"); },
    authorizeScrape: async () => true
  });
  const response = responseRecorder();
  await handler({ method: "GET", url: "/metrics" }, response);
  assert.equal(response.status, 503);
  assert.equal(response.body, "Metrics unavailable\n");
  assert.equal(response.body.includes("sensitive"), false);
});
