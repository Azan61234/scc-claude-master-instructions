import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createSccNodeHttpAdapter, getSccTrustedClientIp } from "../src/scc-node-http-adapter.mjs";

async function withServer(adapter, run) {
  const server = createServer(adapter);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    return await run("http://127.0.0.1:" + address.port);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test("Node adapter bridges JSON requests and streams Fetch responses", async () => {
  let captured;
  const adapter = createSccNodeHttpAdapter({
    publicOrigin: "http://127.0.0.1",
    getClientIp: incoming => incoming.socket.remoteAddress,
    fetchHandler: async request => {
      captured = request;
      return new Response(JSON.stringify({
        method: request.method,
        path: new URL(request.url).pathname,
        ip: getSccTrustedClientIp(request),
        body: await request.json()
      }), {
        status: 201,
        headers: { "content-type": "application/json", "cache-control": "no-store" }
      });
    }
  });
  await withServer(adapter, async base => {
    const response = await fetch(base + "/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user@example.test" })
    });
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), {
      method: "POST", path: "/auth/login", ip: "127.0.0.1",
      body: { email: "user@example.test" }
    });
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(captured.headers.get("x-scc-trusted-client-ip"), "127.0.0.1");
    assert.equal(captured.headers.has("host"), false);
    assert.equal(captured.headers.has("connection"), false);
    assert.equal(captured.headers.has("transfer-encoding"), false);
  });
});

test("Node adapter strips spoofed trusted-IP headers before injecting proxy-derived address", async () => {
  let captured;
  const adapter = createSccNodeHttpAdapter({
    publicOrigin: "http://127.0.0.1",
    getClientIp: () => "203.0.113.7",
    fetchHandler: async request => {
      captured = request;
      return new Response("ok");
    }
  });
  await withServer(adapter, async base => {
    const response = await fetch(base + "/auth/csrf", {
      headers: { "x-scc-trusted-client-ip": "198.51.100.99" }
    });
    assert.equal(await response.text(), "ok");
    assert.equal(captured.headers.get("x-scc-trusted-client-ip"), "203.0.113.7");
  });
});

test("Node adapter fails closed when trusted IP derivation is invalid", async () => {
  let captured;
  const adapter = createSccNodeHttpAdapter({
    publicOrigin: "http://127.0.0.1",
    getClientIp: () => "not-an-ip",
    fetchHandler: async request => {
      captured = request;
      return new Response(JSON.stringify({ ip: getSccTrustedClientIp(request) }));
    }
  });
  await withServer(adapter, async base => {
    const response = await fetch(base + "/auth/login");
    assert.deepEqual(await response.json(), { ip: null });
    assert.equal(captured.headers.has("x-scc-trusted-client-ip"), false);
  });
});

test("Node adapter returns generic errors and reports no request secrets", async () => {
  const errors = [];
  const adapter = createSccNodeHttpAdapter({
    publicOrigin: "http://127.0.0.1",
    getClientIp: () => "127.0.0.1",
    fetchHandler: async () => { throw new Error("sensitive backend detail"); },
    onError: event => errors.push(event)
  });
  await withServer(adapter, async base => {
    const response = await fetch(base + "/auth/login");
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "internal_error" });
    assert.deepEqual(errors, [{ name: "Error" }]);
    assert.equal(JSON.stringify(errors).includes("sensitive"), false);
  });
});

test("Node adapter validates the configured public origin", () => {
  assert.throws(() => createSccNodeHttpAdapter({
    fetchHandler: async () => new Response("ok"),
    getClientIp: () => "127.0.0.1",
    publicOrigin: "http://example.com"
  }), /exact HTTPS origin/);
  assert.throws(() => createSccNodeHttpAdapter({
    fetchHandler: async () => new Response("ok"),
    getClientIp: () => "127.0.0.1",
    publicOrigin: "https://sapphire-cc.com/path"
  }), /exact HTTPS origin/);
});

test("trusted client IP reader rejects malformed or absent internal metadata", () => {
  assert.equal(getSccTrustedClientIp(new Request("https://sapphire-cc.com")), null);
  assert.equal(getSccTrustedClientIp(new Request("https://sapphire-cc.com", {
    headers: { "x-scc-trusted-client-ip": "203.0.113.7" }
  })), "203.0.113.7");
  assert.equal(getSccTrustedClientIp(new Request("https://sapphire-cc.com", {
    headers: { "x-scc-trusted-client-ip": "not-an-ip" }
  })), null);
});
