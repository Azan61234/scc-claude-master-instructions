import { randomBytes, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { createOpaqueToken, deriveOpaqueTokenDigest } from "./opaque-token.mjs";

function requiredText(value, name, max = 128) {
  if (typeof value !== "string" || value.trim().length < 1 || value.length > max) {
    throw new TypeError(name + " is required");
  }
  return value.trim();
}

function normalizeEmail(value) {
  if (typeof value !== "string" || value.trim().length < 3 || value.length > 320) {
    throw new TypeError("email is required");
  }
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new TypeError("email is invalid");
  return email;
}

function validPassword(value) {
  if (typeof value !== "string" || Array.from(value).length < 12) {
    throw new TypeError("password must contain at least 12 characters");
  }
  if (Buffer.byteLength(value, "utf8") > 1024) throw new RangeError("password exceeds 1024 bytes");
  return value;
}

function validClientIp(value) {
  if (typeof value !== "string" || isIP(value.trim()) === 0) {
    throw new TypeError("clientIp must be a trusted, normalized IP address");
  }
  return value.trim();
}

function safeCookie(session) {
  if (!session || typeof session.cookie !== "string" || !session.cookie.startsWith("__Host-scc_session=")) {
    return null;
  }
  return Object.freeze({ status: "authenticated", cookie: session.cookie, expiresAt: session.expiresAt });
}

/**
 * SCC-owned human account lifecycle and login orchestration.
 *
 * Invitation and password-reset/email-delivery methods require an authorized
 * HTTP/agent caller. This service never trusts browser-provided principal IDs.
 * The caller must derive clientIp from a trusted proxy boundary, not an
 * arbitrary X-Forwarded-For header.
 */
export function createHumanAuthService({
  store,
  passwordHasher,
  identityRuntime,
  mfaService,
  tokenKeyring,
  rateLimiter,
  mailer,
  baseUrl,
  emailVerificationKeyId,
  passwordResetKeyId,
  passwordSetupKeyId,
  challengeKeyId,
  now = Date.now,
  randomBytesImpl = randomBytes,
  randomUUIDImpl = randomUUID
} = {}) {
  const requiredStoreMethods = [
    "createInvitedHuman", "findHumanByEmail", "findHumanByPrincipalId",
    "setMfaRequiredForProject",
    "createEmailVerificationToken", "consumeEmailVerificationToken",
    "createPasswordResetToken", "createPasswordSetupToken",
    "findActivePasswordResetToken", "consumePasswordResetToken", "createAuthChallenge",
    "findActiveAuthChallenge", "consumeAuthChallenge"
  ];
  if (!store || requiredStoreMethods.some(name => typeof store[name] !== "function")) {
    throw new TypeError("store must implement SCC human account and token operations");
  }
  if (!passwordHasher || typeof passwordHasher.hash !== "function" ||
      typeof passwordHasher.verify !== "function") {
    throw new TypeError("Argon2id passwordHasher is required");
  }
  if (!identityRuntime || typeof identityRuntime.issueSession !== "function" ||
      typeof identityRuntime.revokeSession !== "function" ||
      typeof identityRuntime.clearSessionCookie !== "function") {
    throw new TypeError("SCC identityRuntime is required");
  }
  if (!mfaService || typeof mfaService.verifyTotp !== "function" ||
      typeof mfaService.consumeRecoveryCode !== "function") {
    throw new TypeError("SCC MFA service is required");
  }
  if (!tokenKeyring || typeof tokenKeyring.getKey !== "function") {
    throw new TypeError("tokenKeyring.getKey is required");
  }
  if (!rateLimiter || typeof rateLimiter.consume !== "function") {
    throw new TypeError("distributed rateLimiter.consume is required");
  }
  if (!mailer || typeof mailer.sendInvitation !== "function" ||
      typeof mailer.sendEmailVerification !== "function" ||
      typeof mailer.sendPasswordReset !== "function") {
    throw new TypeError("mailer must implement invitation, verification and password-reset delivery");
  }
  let origin;
  try { origin = new URL(baseUrl); } catch { throw new TypeError("baseUrl must be an absolute URL"); }
  if (!["https:", "http:"].includes(origin.protocol) ||
      (origin.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname))) {
    throw new TypeError("baseUrl must use HTTPS (HTTP is allowed only on loopback)");
  }
  const keyIds = {
    email: emailVerificationKeyId,
    reset: passwordResetKeyId,
    setup: passwordSetupKeyId,
    challenge: challengeKeyId
  };
  for (const [name, keyId] of Object.entries(keyIds)) {
    if (typeof keyId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(keyId)) {
      throw new TypeError(name + " key ID is required");
    }
  }
  if (typeof now !== "function" || typeof randomBytesImpl !== "function" ||
      typeof randomUUIDImpl !== "function") {
    throw new TypeError("now and random generators must be functions");
  }

  const dummyHashPromise = Promise.resolve().then(() =>
    passwordHasher.hash(randomBytesImpl(32).toString("base64url"))
  );

  async function withinLimit(action, identity, clientIp, accountLimit, ipLimit, windowMs) {
    try {
      const ip = validClientIp(clientIp);
      const checks = [
        rateLimiter.consume("auth:" + action + ":account:" + identity, {
          limit: accountLimit, windowMs
        }),
        rateLimiter.consume("auth:" + action + ":ip:" + ip, {
          limit: ipLimit, windowMs
        })
      ];
      const results = await Promise.all(checks);
      return results.every(result => result?.allowed === true);
    } catch {
      return false;
    }
  }

  async function issueToken(keyId, expiresInMs) {
    const issued = await createOpaqueToken({
      keyId, keyring: tokenKeyring, randomBytesImpl
    });
    return {
      ...issued,
      expiresAt: new Date(now() + expiresInMs)
    };
  }

  function link(path, token) {
    const url = new URL(path, origin);
    url.searchParams.set("token", token);
    return url.toString();
  }

  async function issueSession(principalId) {
    const session = await identityRuntime.issueSession({ principalId });
    return safeCookie(session) ?? Object.freeze({ status: "invalid_credentials" });
  }

  async function completePasswordToken(token, newPassword, clientIp, allowedKeyIds) {
    if (!await withinLimit("password-complete", String(token ?? ""), clientIp, 5, 10, 15 * 60 * 1000)) return false;
    const password = validPassword(newPassword);
    const derived = await deriveOpaqueTokenDigest({ token, keyring: tokenKeyring }).catch(() => null);
    if (!derived || !allowedKeyIds.includes(derived.keyId)) return false;
    const active = await store.findActivePasswordResetToken({
      tokenHash: derived.digest, keyId: derived.keyId, now: new Date(now())
    });
    if (!active) return false;
    const encoded = await passwordHasher.hash(password);
    return store.consumePasswordResetToken({
      tokenHash: derived.digest,
      keyId: derived.keyId,
      passwordHash: encoded,
      now: new Date(now())
    });
  }

  return Object.freeze({
    /** Project invitation; PostgreSQL rechecks the inviter's permission and role scope. */
    async inviteUser({ email, tenantId, projectId, roleId, createdBy } = {}) {
      const normalizedEmail = normalizeEmail(email);
      const requestedPrincipal = requiredText(randomUUIDImpl(), "generated principalId", 128);
      const created = await store.createInvitedHuman({
        principalId: requestedPrincipal,
        email: normalizedEmail,
        tenantId,
        projectId,
        roleId,
        createdBy
      });
      if (!created) return null;
      const principalId = created.principalId;
      const setup = await issueToken(keyIds.setup, 24 * 60 * 60 * 1000);
      const setupStored = await store.createPasswordSetupToken({
        tokenHash: setup.digest, keyId: setup.keyId,
        principalId, expiresAt: setup.expiresAt
      });
      if (!setupStored) throw new Error("Unable to persist password setup token");

      let verificationUrl;
      if (created.emailVerified !== true) {
        const verification = await issueToken(keyIds.email, 24 * 60 * 60 * 1000);
        const verificationStored = await store.createEmailVerificationToken({
          tokenHash: verification.digest, keyId: verification.keyId,
          principalId, expiresAt: verification.expiresAt
        });
        if (!verificationStored) throw new Error("Unable to persist email verification token");
        verificationUrl = link("/auth/verify-email", verification.token);
      }
      await mailer.sendInvitation({
        to: normalizedEmail,
        setupUrl: link("/auth/setup-password", setup.token),
        verificationUrl,
        expiresAt: setup.expiresAt
      });
      return Object.freeze({
        principalId, email: normalizedEmail,
        tenantId, projectId, roleId,
        status: created.reused ? "invitation_resent" : "invited"
      });
    },

    async resendEmailVerification({ email, clientIp } = {}) {
      const normalizedEmail = normalizeEmail(email);
      if (!await withinLimit("verify-resend", normalizedEmail, clientIp, 3, 10, 60 * 60 * 1000)) {
        return Object.freeze({ status: "accepted" });
      }
      const user = await store.findHumanByEmail(normalizedEmail);
      if (user && user.status === "active" && !user.emailVerifiedAt) {
        const issued = await issueToken(keyIds.email, 24 * 60 * 60 * 1000);
        if (await store.createEmailVerificationToken({
          tokenHash: issued.digest, keyId: issued.keyId,
          principalId: user.principalId, expiresAt: issued.expiresAt
        })) {
          try {
            await mailer.sendEmailVerification({
              to: normalizedEmail,
              verificationUrl: link("/auth/verify-email", issued.token),
              expiresAt: issued.expiresAt
            });
          } catch {
            // Keep the response indistinguishable for existing and unknown accounts.
          }
        }
      }
      return Object.freeze({ status: "accepted" });
    },

    async verifyEmail({ token, clientIp } = {}) {
      if (!await withinLimit("email-verify", String(token ?? ""), clientIp, 10, 20, 15 * 60 * 1000)) return false;
      const derived = await deriveOpaqueTokenDigest({ token, keyring: tokenKeyring }).catch(() => null);
      if (!derived || derived.keyId !== keyIds.email) return false;
      return store.consumeEmailVerificationToken({
        tokenHash: derived.digest, keyId: derived.keyId, now: new Date(now())
      });
    },

    async requestPasswordReset({ email, clientIp } = {}) {
      const normalizedEmail = normalizeEmail(email);
      if (!await withinLimit("password-reset", normalizedEmail, clientIp, 3, 10, 60 * 60 * 1000)) {
        return Object.freeze({ status: "accepted" });
      }
      const user = await store.findHumanByEmail(normalizedEmail);
      if (user && user.status === "active" && user.emailVerifiedAt && user.passwordHash) {
        const issued = await issueToken(keyIds.reset, 30 * 60 * 1000);
        if (await store.createPasswordResetToken({
          tokenHash: issued.digest, keyId: issued.keyId,
          principalId: user.principalId, expiresAt: issued.expiresAt
        })) {
          try {
            await mailer.sendPasswordReset({
              to: normalizedEmail,
              resetUrl: link("/auth/reset-password", issued.token),
              expiresAt: issued.expiresAt
            });
          } catch {
            // Keep the response indistinguishable; a later request rotates this token.
          }
        }
      }
      return Object.freeze({ status: "accepted" });
    },

    async completePasswordSetup({ token, newPassword, clientIp } = {}) {
      return completePasswordToken(token, newPassword, clientIp, [keyIds.setup]);
    },

    async completePasswordReset({ token, newPassword, clientIp } = {}) {
      return completePasswordToken(token, newPassword, clientIp, [keyIds.reset]);
    },

    async reauthenticate({ principalId, password, clientIp } = {}) {
      let principal;
      try { principal = requiredText(principalId, "principalId", 128); } catch { return null; }
      if (typeof password !== "string" || Buffer.byteLength(password, "utf8") > 1024) return null;
      if (!await withinLimit("reauthenticate", principal, clientIp, 5, 10, 5 * 60 * 1000)) return null;
      let user = null;
      try { user = await store.findHumanByPrincipalId({ principalId: principal }); } catch { return null; }
      const dummyHash = await dummyHashPromise;
      let matches = false;
      try {
        matches = await passwordHasher.verify(user?.passwordHash ?? dummyHash, password);
      } catch {
        matches = false;
      }
      if (!user || user.status !== "active" || !user.emailVerifiedAt ||
          !user.passwordHash || !matches) return null;
      return Object.freeze({ principalId: user.principalId, email: user.email });
    },

    async setMfaRequired({ principalId, required, updatedBy, tenantId, projectId } = {}) {
      return store.setMfaRequiredForProject({
        principalId, required, updatedBy, tenantId, projectId,
        updatedAt: new Date(now())
      });
    },

    async login({ email, password, clientIp } = {}) {
      let normalizedEmail;
      try { normalizedEmail = normalizeEmail(email); } catch { return Object.freeze({ status: "invalid_credentials" }); }
      if (typeof password !== "string" || Buffer.byteLength(password, "utf8") > 1024) {
        return Object.freeze({ status: "invalid_credentials" });
      }
      if (!await withinLimit("login", normalizedEmail, clientIp, 5, 20, 15 * 60 * 1000)) {
        return Object.freeze({ status: "rate_limited" });
      }

      let user = null;
      try { user = await store.findHumanByEmail(normalizedEmail); } catch {
        return Object.freeze({ status: "invalid_credentials" });
      }
      const dummyHash = await dummyHashPromise;
      const hash = user?.passwordHash ?? dummyHash;
      let passwordMatches = false;
      try { passwordMatches = await passwordHasher.verify(hash, password); } catch { passwordMatches = false; }
      if (!user || user.status !== "active" || !user.emailVerifiedAt ||
          !user.passwordHash || !passwordMatches) {
        return Object.freeze({ status: "invalid_credentials" });
      }

      if (user.mfaRequired) {
        const issued = await issueToken(keyIds.challenge, 5 * 60 * 1000);
        const saved = await store.createAuthChallenge({
          challengeHash: issued.digest,
          keyId: issued.keyId,
          principalId: user.principalId,
          expiresAt: issued.expiresAt
        });
        if (!saved) return Object.freeze({ status: "invalid_credentials" });
        return Object.freeze({
          status: "mfa_required",
          challenge: issued.token,
          expiresAt: issued.expiresAt
        });
      }
      return issueSession(user.principalId);
    },

    async completeMfaLogin({ challenge, factorId, token, recoveryCode } = {}) {
      const derived = await deriveOpaqueTokenDigest({ token: challenge, keyring: tokenKeyring }).catch(() => null);
      if (!derived || derived.keyId !== keyIds.challenge) return Object.freeze({ status: "invalid_credentials" });
      const active = await store.findActiveAuthChallenge({
        challengeHash: derived.digest, keyId: derived.keyId, now: new Date(now())
      });
      if (!active) return Object.freeze({ status: "invalid_credentials" });

      const authContext = Object.freeze({
        type: "scc_mfa_login_challenge",
        challengeHash: derived.digest,
        keyId: derived.keyId
      });
      let verified = false;
      try {
        if (typeof recoveryCode === "string" && recoveryCode.length > 0) {
          verified = await mfaService.consumeRecoveryCode({
            principalId: active.principalId, code: recoveryCode, authContext
          });
        } else if (typeof factorId === "string" && typeof token === "string") {
          verified = await mfaService.verifyTotp({
            principalId: active.principalId, factorId, token, authContext
          });
        }
      } catch {
        verified = false;
      }
      if (!verified) return Object.freeze({ status: "invalid_credentials" });

      let consumed;
      try {
        consumed = await store.consumeAuthChallenge({
          challengeHash: derived.digest, keyId: derived.keyId, now: new Date(now())
        });
      } catch {
        return Object.freeze({ status: "invalid_credentials" });
      }
      if (!consumed || consumed.principalId !== active.principalId) {
        return Object.freeze({ status: "invalid_credentials" });
      }
      return issueSession(active.principalId);
    },

    async logout({ credential } = {}) {
      const revoked = await identityRuntime.revokeSession({ credential }).catch(() => false);
      return Object.freeze({
        revoked: revoked === true,
        cookie: identityRuntime.clearSessionCookie()
      });
    }
  });
}
