import test from "node:test";
import assert from "node:assert/strict";
import { createSccIdentityHttpHandler } from "../src/scc-identity-http-handler.mjs";

function fixture(overrides = {}) {
  const calls = [];
  const cookie = "__Host-scc_session=scc1.session-v1.secret; Path=/; Max-Age=28800; HttpOnly; Secure; SameSite=Lax";
  const clearCookie = "__Host-scc_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax";
  const humanAuthService = {
    async login(input) { calls.push(["login", input]); return { status: "authenticated", cookie, expiresAt: new Date(1_700_000_000_000) }; },
    async logout(input) { calls.push(["logout", input]); return { revoked: true, cookie: clearCookie }; },
    async requestPasswordReset(input) { calls.push(["resetRequest", input]); return { status: "accepted" }; },
    async completePasswordReset(input) { calls.push(["resetComplete", input]); return true; },
    async completePasswordSetup(input) { calls.push(["setup", input]); return true; },
    async resendEmailVerification(input) { calls.push(["resend", input]); return { status: "accepted" }; },
    async verifyEmail(input) { calls.push(["verifyEmail", input]); return true; },
    async completeMfaLogin(input) { calls.push(["mfa", input]); return { status: "authenticated", cookie, expiresAt: new Date(1_700_000_000_000) }; },
    ...overrides.humanAuthService
  };
  const identityRuntime = {
    async authenticate({ credential }) {
      calls.push(["authenticate", credential]);
      return credential === "scc1.session-v1.secret"
        ? { subject: "human-1", sessionId: "session-id-123", expiresAt: new Date(1_700_000_000_000) }
        : null;
    }
  };
  const csrfGuard = {
    isAllowedOrigin(origin) { return origin === "https://sapphire-cc.com"; },
    async issueCsrfToken(input) { calls.push(["issueCsrf", input]); return "csrf-token"; },
    async verifyRequest(input) { calls.push(["verifyCsrf", input]); return input.csrfToken === "valid-csrf"; }
  };
  const handler = createSccIdentityHttpHandler({
    humanAuthService, identityRuntime, csrfGuard,
    getClientIp: async () => "203.0.113.10",
    ...overrides.handler
  });
  return { handler, calls, cookie, clearCookie };
}

function post(path, body = {}, extra = {}) {
  return new Request("https://sapphire-cc.com" + path, {
    method: "POST",
    headers: {
      origin: "https://sapphire-cc.com",
      "content-type": "application/json",
      ...extra
    },
    body: JSON.stringify(body)
  });
}

test("login route enforces origin, returns host-only cookie and never returns raw credential", async () => {
  const f = fixture();
  const response = await f.handler(post("/auth/login", {
    email: "user@example.test", password: "correct horse battery staple"
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("set-cookie"), f.cookie);
  assert.equal(response.headers.get("cache-control"), "no-store, max-age=0");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  const body = await response.json();
  assert.equal(body.status, "authenticated");
  assert.equal(JSON.stringify(body).includes("scc1.session-v1.secret"), false);
  assert.equal(f.calls.find(x => x[0] === "login")[1].clientIp, "203.0.113.10");
});

test("login route returns MFA challenge and rate-limit status without setting a cookie", async () => {
  const pending = fixture({
    humanAuthService: {
      async login() { return { status: "mfa_required", challenge: "scc1.challenge.token", expiresAt: new Date() }; }
    }
  });
  const response = await pending.handler(post("/auth/login", { email: "mfa@example.test", password: "password" }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal((await response.json()).status, "mfa_required");

  const limited = fixture({
    humanAuthService: { async login() { return { status: "rate_limited" }; } }
  });
  assert.equal((await limited.handler(post("/auth/login", {}))).status, 429);
});

test("all POST auth routes require an exact allowed Origin", async () => {
  const f = fixture();
  const response = await f.handler(new Request("https://sapphire-cc.com/auth/login", {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "application/json" },
    body: JSON.stringify({})
  }));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "origin_denied");
  assert.equal(f.calls.length, 0);
});

test("CSRF token endpoint requires an authenticated host-only session", async () => {
  const f = fixture();
  const response = await f.handler(new Request("https://sapphire-cc.com/auth/csrf", {
    headers: { cookie: "__Host-scc_session=scc1.session-v1.secret" }
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).csrfToken, "csrf-token");
  const call = f.calls.find(x => x[0] === "issueCsrf")[1];
  assert.match(call.sessionDigest, /^[a-f0-9]{64}$/);

  const unauthenticated = await f.handler(new Request("https://sapphire-cc.com/auth/csrf"));
  assert.equal(unauthenticated.status, 401);
});

test("logout requires authenticated session and valid session-bound CSRF token", async () => {
  const f = fixture();
  const denied = await f.handler(post("/auth/logout", {}, {
    cookie: "__Host-scc_session=scc1.session-v1.secret",
    "x-scc-csrf": "bad"
  }));
  assert.equal(denied.status, 403);

  const response = await f.handler(post("/auth/logout", {}, {
    cookie: "__Host-scc_session=scc1.session-v1.secret",
    "x-scc-csrf": "valid-csrf"
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("set-cookie"), f.clearCookie);
  assert.equal((await response.json()).revoked, true);
});

test("password reset, setup, verification and MFA routes delegate validated inputs", async () => {
  const f = fixture();
  assert.equal((await f.handler(post("/auth/password/reset/request", { email: "user@example.test" }))).status, 202);
  assert.equal((await f.handler(post("/auth/password/reset/complete", {
    token: "reset-token", newPassword: "a secure long password"
  }))).status, 200);
  assert.equal((await f.handler(post("/auth/password/setup", {
    token: "setup-token", newPassword: "a secure long password"
  }))).status, 200);
  assert.equal((await f.handler(post("/auth/email/verify", { token: "verify-token" }))).status, 200);
  assert.equal((await f.handler(post("/auth/email/verification/resend", { email: "user@example.test" }))).status, 202);
  assert.equal((await f.handler(post("/auth/mfa/complete", {
    challenge: "challenge", factorId: "factor-1", token: "123456"
  }))).status, 200);
  assert.equal(f.calls.find(x => x[0] === "resetComplete")[1].clientIp, "203.0.113.10");
});

test("request parser rejects invalid content types, malformed JSON and oversized bodies", async () => {
  const f = fixture();
  const wrongType = await f.handler(new Request("https://sapphire-cc.com/auth/login", {
    method: "POST", headers: { origin: "https://sapphire-cc.com", "content-type": "text/plain" }, body: "{}"
  }));
  assert.equal(wrongType.status, 415);
  const invalidJson = await f.handler(new Request("https://sapphire-cc.com/auth/login", {
    method: "POST", headers: { origin: "https://sapphire-cc.com", "content-type": "application/json" }, body: "{"
  }));
  assert.equal(invalidJson.status, 400);
  const small = fixture({ handler: { maxBodyBytes: 1024 } });
  const oversized = await small.handler(post("/auth/login", { password: "x".repeat(2000) }));
  assert.equal(oversized.status, 413);
});

test("unsupported routes and malformed session cookies fail closed", async () => {
  const f = fixture();
  assert.equal((await f.handler(post("/auth/unknown", {}))).status, 404);
  const duplicate = await f.handler(post("/auth/logout", {}, {
    cookie: "__Host-scc_session=scc1.session-v1.secret; __Host-scc_session=scc1.session-v1.secret",
    "x-scc-csrf": "valid-csrf"
  }));
  assert.equal(duplicate.status, 401);
});
