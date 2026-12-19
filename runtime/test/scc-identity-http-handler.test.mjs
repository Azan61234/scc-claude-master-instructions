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
    async inviteUser(input) { calls.push(["invite", input]); return { principalId: "invited-1", email: input.email, tenantId: input.tenantId, projectId: input.projectId, roleId: input.roleId, status: "invited" }; },
    async reauthenticate(input) { calls.push(["reauthenticate", input]); return { principalId: input.principalId, email: "user@example.test" }; },
    async setMfaRequired(input) { calls.push(["mfaPolicy", input]); return true; },
    ...overrides.humanAuthService
  };
  const identityRuntime = {
    async authenticate({ credential }) {
      calls.push(["authenticate", credential]);
      return credential === "scc1.session-v1.secret"
        ? { subject: "human-1", sessionId: "session-id-123", expiresAt: new Date(1_700_000_000_000) }
        : null;
    },
    async authorize(input) { calls.push(["authorize", input]); return true; },
    clearSessionCookie() { return clearCookie; }
  };
  const mfaService = {
    async beginTotpEnrollment(input) { calls.push(["beginMfa", input]); return { factorId: "factor-1", uri: "otpauth://totp/SCC:test" }; },
    async confirmTotpEnrollment(input) { calls.push(["confirmMfa", input]); return true; },
    async generateRecoveryCodes(input) { calls.push(["recoveryCodes", input]); return ["one-time-code"]; },
    async disableTotpFactor(input) { calls.push(["disableMfa", input]); return true; }
  };
  const csrfGuard = {
    isAllowedOrigin(origin) { return origin === "https://sapphire-cc.com"; },
    async issueCsrfToken(input) { calls.push(["issueCsrf", input]); return "csrf-token"; },
    async verifyRequest(input) { calls.push(["verifyCsrf", input]); return input.csrfToken === "valid-csrf"; }
  };
  const handler = createSccIdentityHttpHandler({
    humanAuthService, identityRuntime, csrfGuard, mfaService,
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

test("project invitation requires an authenticated CSRF-protected identity:invite decision", async () => {
  const f = fixture();
  const response = await f.handler(post("/auth/invitations", {
    email: "new@example.test", tenantId: "tenant-a",
    projectId: "project-a", roleId: "member", password: "current password"
  }, {
    cookie: "__Host-scc_session=scc1.session-v1.secret",
    "x-scc-csrf": "valid-csrf"
  }));
  assert.equal(response.status, 201);
  assert.equal((await response.json()).principalId, "invited-1");
  const call = f.calls.find(x => x[0] === "invite")[1];
  assert.equal(call.createdBy, "human-1");
  assert.equal(call.projectId, "project-a");
  assert.equal(f.calls.filter(x => x[0] === "reauthenticate").length, 1);
});

test("MFA enrollment requires password reauthentication and clears session after activation", async () => {
  const f = fixture();
  const begin = await f.handler(post("/auth/mfa/enroll/begin", { password: "current password" }, {
    cookie: "__Host-scc_session=scc1.session-v1.secret", "x-scc-csrf": "valid-csrf"
  }));
  assert.equal(begin.status, 200);
  assert.equal((await begin.json()).factorId, "factor-1");
  const confirm = await f.handler(post("/auth/mfa/enroll/confirm", {
    factorId: "factor-1", token: "123456", password: "current password"
  }, {
    cookie: "__Host-scc_session=scc1.session-v1.secret", "x-scc-csrf": "valid-csrf"
  }));
  assert.equal(confirm.status, 200);
  assert.equal(confirm.headers.get("set-cookie"), f.clearCookie);
  assert.equal((await confirm.json()).reauthenticationRequired, true);
  const beginCall = f.calls.find(x => x[0] === "beginMfa")[1];
  const confirmCall = f.calls.find(x => x[0] === "confirmMfa")[1];
  assert.equal(beginCall.authContext.subject, "human-1");
  assert.equal(beginCall.authContext.sessionCredential, "scc1.session-v1.secret");
  assert.equal(beginCall.authContext.recentPasswordAuthentication, true);
  assert.equal(confirmCall.authContext.sessionId, "session-id-123");
  assert.equal(f.calls.filter(x => x[0] === "reauthenticate").length, 2);
});

test("recovery-code rotation and MFA disable require password reauthentication", async () => {
  const f = fixture();
  const recovery = await f.handler(post("/auth/mfa/recovery-codes", {
    password: "current password", factorId: "factor-1"
  }, {
    cookie: "__Host-scc_session=scc1.session-v1.secret", "x-scc-csrf": "valid-csrf"
  }));
  assert.equal(recovery.status, 200);
  assert.deepEqual((await recovery.json()).codes, ["one-time-code"]);
  assert.equal(f.calls.find(x => x[0] === "recoveryCodes")[1].authContext.recentPasswordAuthentication, true);
  const disabled = await f.handler(post("/auth/mfa/disable", {
    password: "current password", factorId: "factor-1"
  }, {
    cookie: "__Host-scc_session=scc1.session-v1.secret", "x-scc-csrf": "valid-csrf"
  }));
  assert.equal(disabled.status, 200);
  assert.equal(disabled.headers.get("set-cookie"), f.clearCookie);
  assert.equal(f.calls.find(x => x[0] === "disableMfa")[1].authContext.subject, "human-1");
});

test("MFA policy changes require identity:manage and revoke the target session", async () => {
  const f = fixture();
  const response = await f.handler(post("/auth/mfa/policy", {
    principalId: "human-2", required: true, tenantId: "tenant-a", projectId: "project-a", password: "current password"
  }, {
    cookie: "__Host-scc_session=scc1.session-v1.secret", "x-scc-csrf": "valid-csrf"
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).updated, true);
  const authorization = f.calls.find(x => x[0] === "authorize")[1];
  assert.equal(authorization.permission, "identity:manage");
  assert.equal(f.calls.some(x => x[0] === "reauthenticate"), true);
});


test("project invitation and MFA policy routes fail closed when password reauthentication fails", async () => {
  const f = fixture({
    humanAuthService: { async reauthenticate() { return null; } }
  });
  const headers = {
    cookie: "__Host-scc_session=scc1.session-v1.secret",
    "x-scc-csrf": "valid-csrf"
  };
  const invite = await f.handler(post("/auth/invitations", {
    email: "new@example.test", tenantId: "tenant-a",
    projectId: "project-a", roleId: "member", password: "wrong password"
  }, headers));
  assert.equal(invite.status, 401);
  assert.equal(f.calls.some(x => x[0] === "invite"), false);
  const policy = await f.handler(post("/auth/mfa/policy", {
    principalId: "human-2", required: true, tenantId: "tenant-a",
    projectId: "project-a", password: "wrong password"
  }, headers));
  assert.equal(policy.status, 401);
  assert.equal(f.calls.some(x => x[0] === "mfaPolicy"), false);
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
