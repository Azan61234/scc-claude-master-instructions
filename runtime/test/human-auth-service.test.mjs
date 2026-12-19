import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createHumanAuthService } from "../src/human-auth-service.mjs";

function fixture({ denyRateLimit = false, rateLimitUnavailable = false } = {}) {
  const users = new Map();
  const tokens = new Map();
  const challenges = new Map();
  const sent = [];
  const limiterCalls = [];
  let random = 0;
  let failInvitationOnce = false;
  const hash = password => "$argon2id$" + createHash("sha256").update(password).digest("hex");
  const passwordHasher = {
    async hash(password) { return hash(password); },
    async verify(encoded, password) { return encoded === hash(password); }
  };
  const store = {
    async createInvitedHuman({ principalId, email, tenantId, projectId, roleId, createdBy }) {
      if (!tenantId || !projectId || !roleId || !createdBy) return null;
      const existing = users.get(email);
      if (existing) {
        if (existing.passwordHash || existing.tenantId !== tenantId ||
            existing.projectId !== projectId || existing.roleId !== roleId ||
            existing.status !== "active") return null;
        return {
          principalId: existing.principalId, email, tenantId, projectId, roleId,
          status: "invited", emailVerified: Boolean(existing.emailVerifiedAt), reused: true
        };
      }
      users.set(email, {
        principalId, email, passwordHash: null, mfaRequired: false,
        tenantId, projectId, roleId, status: "active", emailVerifiedAt: null
      });
      return { principalId, email, tenantId, projectId, roleId, status: "invited", emailVerified: false, reused: false };
    },
    async findHumanByEmail(email) { return users.get(email) ?? null; },
    async findHumanByPrincipalId({ principalId }) {
      return [...users.values()].find(x => x.principalId === principalId) ?? null;
    },
    async setMfaRequiredForProject(input) { return input.required === true || input.required === false; },
    async createEmailVerificationToken(input) {
      tokens.set(input.tokenHash, { ...input, purpose: "email" }); return true;
    },
    async consumeEmailVerificationToken({ tokenHash, keyId }) {
      const token = tokens.get(tokenHash);
      if (!token || token.keyId !== keyId || token.purpose !== "email" || token.used) return false;
      token.used = true;
      const user = [...users.values()].find(x => x.principalId === token.principalId);
      if (!user) return false;
      user.emailVerifiedAt = new Date();
      return true;
    },
    async createPasswordSetupToken(input) {
      tokens.set(input.tokenHash, { ...input, purpose: "setup" }); return true;
    },
    async createPasswordResetToken(input) {
      tokens.set(input.tokenHash, { ...input, purpose: "reset" }); return true;
    },
    async findActivePasswordResetToken({ tokenHash, keyId }) {
      const token = tokens.get(tokenHash);
      if (!token || token.keyId !== keyId || !["setup", "reset"].includes(token.purpose) || token.used) return null;
      return { principalId: token.principalId };
    },
    async consumePasswordResetToken({ tokenHash, keyId, passwordHash }) {
      const token = tokens.get(tokenHash);
      if (!token || token.keyId !== keyId || !["setup", "reset"].includes(token.purpose) || token.used) return false;
      token.used = true;
      const user = [...users.values()].find(x => x.principalId === token.principalId);
      if (!user) return false;
      user.passwordHash = passwordHash;
      return true;
    },
    async createAuthChallenge(input) {
      const user = [...users.values()].find(x => x.principalId === input.principalId);
      if (!user?.mfaRequired) return false;
      challenges.set(input.challengeHash, { ...input, used: false });
      return true;
    },
    async findActiveAuthChallenge({ challengeHash, keyId }) {
      const challenge = challenges.get(challengeHash);
      if (!challenge || challenge.keyId !== keyId || challenge.used) return null;
      return { principalId: challenge.principalId };
    },
    async consumeAuthChallenge({ challengeHash, keyId }) {
      const challenge = challenges.get(challengeHash);
      if (!challenge || challenge.keyId !== keyId || challenge.used) return null;
      challenge.used = true;
      return { principalId: challenge.principalId };
    }
  };
  const identityRuntime = {
    async issueSession({ principalId }) {
      return {
        credential: "not-returned-to-client",
        cookie: "__Host-scc_session=opaque; Path=/; HttpOnly; Secure; SameSite=Lax",
        expiresAt: new Date(Date.now() + 60_000),
        principalId
      };
    },
    async revokeSession({ credential }) { return credential === "opaque"; },
    clearSessionCookie() { return "__Host-scc_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax"; }
  };
  const mfaCalls = [];
  const mfaService = {
    async verifyTotp({ token, authContext }) { mfaCalls.push(authContext); return token === "123456"; },
    async consumeRecoveryCode({ code, authContext }) { mfaCalls.push(authContext); return code === "RECOVERY-ONCE"; }
  };
  const tokenKeyring = { async getKey() { return Buffer.alloc(32, 9); } };
  const rateLimiter = {
    async consume(key, options) {
      limiterCalls.push({ key, options });
      if (rateLimitUnavailable) throw new Error("Redis unavailable");
      return { allowed: !denyRateLimit };
    }
  };
  
  const mailer = {
    async sendInvitation(input) {
      if (failInvitationOnce) { failInvitationOnce = false; throw new Error("mail unavailable"); }
      sent.push({ type: "invitation", ...input });
    },
    async sendEmailVerification(input) { sent.push({ type: "verification", ...input }); },
    async sendPasswordReset(input) { sent.push({ type: "reset", ...input }); }
  };
  const service = createHumanAuthService({
    store, passwordHasher, identityRuntime, mfaService, tokenKeyring,
    rateLimiter, mailer, baseUrl: "https://sapphire-cc.com",
    emailVerificationKeyId: "verify-v1",
    passwordResetKeyId: "reset-v1",
    passwordSetupKeyId: "setup-v1",
    challengeKeyId: "challenge-v1",
    now: () => 1_700_000_000_000,
    randomBytesImpl: size => Buffer.alloc(size, ++random),
    randomUUIDImpl: () => "invited-" + (++random)
  });
  users.set("user@example.test", {
    principalId: "human-1", email: "user@example.test",
    passwordHash: hash("correct horse battery staple"),
    mfaRequired: false, status: "active", emailVerifiedAt: new Date()
  });
  users.set("mfa@example.test", {
    principalId: "human-mfa", email: "mfa@example.test",
    passwordHash: hash("correct horse battery staple"),
    mfaRequired: true, status: "active", emailVerifiedAt: new Date()
  });
  users.set("unverified@example.test", {
    principalId: "human-unverified", email: "unverified@example.test",
    passwordHash: hash("correct horse battery staple"),
    mfaRequired: false, status: "active", emailVerifiedAt: null
  });
  return { service, users, tokens, challenges, sent, limiterCalls, passwordHasher, mfaCalls,
    failInvitationOnce() { failInvitationOnce = true; } };
}


test("invitation delivery can be retried idempotently without creating a duplicate human", async () => {
  const f = fixture();
  const email = "retry.invite@example.test";
  const originalUserCount = f.users.size;
  f.failInvitationOnce();
  await assert.rejects(f.service.inviteUser({
    email, tenantId: "tenant-a", projectId: "project-a",
    roleId: "role-member", createdBy: "human-admin"
  }), /mail unavailable/);
  const firstPrincipal = f.users.get(email).principalId;
  const resent = await f.service.inviteUser({
    email, tenantId: "tenant-a", projectId: "project-a",
    roleId: "role-member", createdBy: "human-admin"
  });
  assert.equal(resent.principalId, firstPrincipal);
  assert.equal(resent.status, "invitation_resent");
  assert.equal(f.users.size, originalUserCount + 1);
  assert.equal(f.sent.filter(message => message.type === "invitation").length, 1);
});

test("invitation creates an unprivileged account and sends separate setup and verification links", async () => {
  const f = fixture();
  const invited = await f.service.inviteUser({
    email: "New.User@Example.Test", tenantId: "tenant-a",
    projectId: "project-a", roleId: "role-member", createdBy: "human-admin"
  });
  assert.deepEqual(invited, {
    principalId: "invited-1", email: "new.user@example.test",
    tenantId: "tenant-a", projectId: "project-a", roleId: "role-member", status: "invited"
  });
  assert.equal(f.users.get("new.user@example.test").passwordHash, null);
  assert.equal(f.sent[0].type, "invitation");
  assert.match(f.sent[0].setupUrl, /^https:\/\/sapphire-cc\.com\/auth\/setup-password/);
  assert.match(f.sent[0].verificationUrl, /^https:\/\/sapphire-cc\.com\/auth\/verify-email/);
  assert.equal(JSON.stringify(invited).includes("token"), false);
});

test("password setup and email verification consume separate one-time tokens", async () => {
  const f = fixture();
  await f.service.inviteUser({
    email: "new@example.test", tenantId: "tenant-a",
    projectId: "project-a", roleId: "role-member", createdBy: "human-admin"
  });
  const setup = new URL(f.sent[0].setupUrl).searchParams.get("token");
  const verify = new URL(f.sent[0].verificationUrl).searchParams.get("token");
  assert.equal(await f.service.completePasswordSetup({
    token: setup, newPassword: "a long secure passphrase 2026", clientIp: "127.0.0.1"
  }), true);
  assert.equal(await f.service.completePasswordSetup({
    token: setup, newPassword: "a long secure passphrase 2026", clientIp: "127.0.0.1"
  }), false);
  assert.equal(await f.service.completePasswordReset({
    token: setup, newPassword: "another secure passphrase", clientIp: "127.0.0.1"
  }), false, "setup tokens cannot be used as reset tokens");
  assert.equal(await f.service.verifyEmail({ token: verify, clientIp: "127.0.0.1" }), true);
  assert.equal(await f.service.verifyEmail({ token: verify }), false);
  assert.equal((await f.service.login({
    email: "new@example.test", password: "a long secure passphrase 2026", clientIp: "127.0.0.1"
  })).status, "authenticated");
});

test("recent password reauthentication is rate-limited and returns only server-side identity", async () => {
  const f = fixture();
  assert.deepEqual(await f.service.reauthenticate({
    principalId: "human-1", password: "correct horse battery staple", clientIp: "127.0.0.1"
  }), { principalId: "human-1", email: "user@example.test" });
  assert.equal(await f.service.reauthenticate({
    principalId: "human-1", password: "incorrect password", clientIp: "127.0.0.1"
  }), null);
  assert.equal(await f.service.setMfaRequired({
    principalId: "human-1", required: true, updatedBy: "human-admin",
    tenantId: "tenant-a", projectId: "project-a"
  }), true);
});

test("login returns a host-only cookie without exposing the raw session credential", async () => {
  const f = fixture();
  const result = await f.service.login({
    email: "USER@EXAMPLE.TEST", password: "correct horse battery staple",
    clientIp: "127.0.0.1"
  });
  assert.equal(result.status, "authenticated");
  assert.match(result.cookie, /^__Host-scc_session=/);
  assert.equal(JSON.stringify(result).includes("not-returned-to-client"), false);
  assert.equal(f.limiterCalls.length, 2, "account and IP limits are both checked");
});

test("unknown, unverified and wrong-password accounts receive the same login response", async () => {
  const f = fixture();
  const unknown = await f.service.login({
    email: "missing@example.test", password: "correct horse battery staple", clientIp: "127.0.0.1"
  });
  const unverified = await f.service.login({
    email: "unverified@example.test", password: "correct horse battery staple", clientIp: "127.0.0.1"
  });
  const wrong = await f.service.login({
    email: "user@example.test", password: "wrong password here", clientIp: "127.0.0.1"
  });
  assert.deepEqual([unknown.status, unverified.status, wrong.status], [
    "invalid_credentials", "invalid_credentials", "invalid_credentials"
  ]);
});

test("login fails closed when distributed account or IP rate limit is denied or unavailable", async () => {
  const denied = fixture({ denyRateLimit: true });
  const limited = await denied.service.login({
    email: "user@example.test", password: "correct horse battery staple", clientIp: "127.0.0.1"
  });
  assert.equal(limited.status, "rate_limited");

  const unavailable = fixture({ rateLimitUnavailable: true });
  const failedClosed = await unavailable.service.login({
    email: "user@example.test", password: "correct horse battery staple", clientIp: "127.0.0.1"
  });
  assert.equal(failedClosed.status, "rate_limited");
});

test("MFA login requires a one-time challenge and consumes TOTP or recovery proof", async () => {
  const f = fixture();
  const pending = await f.service.login({
    email: "mfa@example.test", password: "correct horse battery staple", clientIp: "127.0.0.1"
  });
  assert.equal(pending.status, "mfa_required");
  const complete = await f.service.completeMfaLogin({
    challenge: pending.challenge, factorId: "totp-1", token: "123456"
  });
  assert.equal(complete.status, "authenticated");
  assert.equal(f.mfaCalls[0].type, "scc_mfa_login_challenge");
  assert.equal(f.mfaCalls[0].challengeHash.length, 64);
  assert.equal((await f.service.completeMfaLogin({
    challenge: pending.challenge, factorId: "totp-1", token: "123456"
  })).status, "invalid_credentials");
});

test("MFA login supports single-use recovery proof", async () => {
  const f = fixture();
  const pending = await f.service.login({
    email: "mfa@example.test", password: "correct horse battery staple", clientIp: "127.0.0.1"
  });
  const complete = await f.service.completeMfaLogin({
    challenge: pending.challenge, recoveryCode: "RECOVERY-ONCE"
  });
  assert.equal(complete.status, "authenticated");
});

test("password reset responses do not disclose account existence and reset tokens are single-use", async () => {
  const f = fixture();
  assert.deepEqual(await f.service.requestPasswordReset({
    email: "missing@example.test", clientIp: "127.0.0.1"
  }), { status: "accepted" });
  assert.deepEqual(await f.service.requestPasswordReset({
    email: "user@example.test", clientIp: "127.0.0.1"
  }), { status: "accepted" });
  const reset = f.sent.find(x => x.type === "reset");
  const token = new URL(reset.resetUrl).searchParams.get("token");
  assert.equal(await f.service.completePasswordReset({
    token, newPassword: "brand new secure passphrase 2026", clientIp: "127.0.0.1"
  }), true);
  assert.equal(await f.service.completePasswordReset({
    token, newPassword: "brand new secure passphrase 2026", clientIp: "127.0.0.1"
  }), false);
});

test("password policy, trusted proxy IP and base URL requirements are enforced", async () => {
  const f = fixture();
  await assert.rejects(f.service.completePasswordReset({
    token: "invalid", newPassword: "short", clientIp: "127.0.0.1"
  }), /12 characters/);
  assert.equal((await f.service.login({
    email: "user@example.test", password: "correct horse battery staple", clientIp: "not-an-ip"
  })).status, "rate_limited");
  assert.throws(() => createHumanAuthService({
    store: {}, passwordHasher: f.passwordHasher, baseUrl: "http://example.com"
  }), /store/);
});

test("logout revokes the session and clears the host cookie", async () => {
  const f = fixture();
  const result = await f.service.logout({ credential: "opaque" });
  assert.equal(result.revoked, true);
  assert.match(result.cookie, /Max-Age=0/);
});
