import { createHash } from "node:crypto";

const BASE_HEADERS = Object.freeze({
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store, max-age=0",
  "pragma": "no-cache",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cross-origin-resource-policy": "same-origin"
});

function json(body, status = 200, extraHeaders = {}) {
  const headers = new Headers(BASE_HEADERS);
  for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value);
  return new Response(JSON.stringify(body), { status, headers });
}

async function readJson(request, maxBytes) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    return { error: json({ error: "unsupported_media_type" }, 415) };
  }
  if (!request.body) return { error: json({ error: "invalid_request" }, 400) };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { error: json({ error: "request_too_large" }, 413) };
      }
      chunks.push(value);
    }
  } catch {
    return { error: json({ error: "invalid_request" }, 400) };
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const parsed = JSON.parse(new TextDecoder().decode(merged));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { error: json({ error: "invalid_request" }, 400) };
    }
    return { value: parsed };
  } catch {
    return { error: json({ error: "invalid_json" }, 400) };
  }
}

function sessionCredential(request) {
  const header = request.headers.get("cookie") ?? "";
  const values = header.split(";").map(part => part.trim())
    .filter(part => part.startsWith("__Host-scc_session="))
    .map(part => part.slice("__Host-scc_session=".length));
  if (values.length !== 1 || values[0].length < 1 || values[0].length > 256) return null;
  return values[0];
}

function trustedMfaContext(identity) {
  if (!identity || typeof identity.subject !== "string" ||
      typeof identity.sessionId !== "string" || !identity.sessionId ||
      typeof identity.sessionCredential !== "string" || !identity.sessionCredential) return null;
  return Object.freeze({
    type: "scc_authenticated_session",
    subject: identity.subject,
    sessionId: identity.sessionId,
    sessionCredential: identity.sessionCredential,
    recentPasswordAuthentication: true
  });
}

function withSessionCookie(result) {
  if (!result || result.status !== "authenticated" ||
      typeof result.cookie !== "string" || !result.cookie.startsWith("__Host-scc_session=")) {
    return json({ error: "authentication_failed" }, 401);
  }
  return json({ status: "authenticated", expiresAt: result.expiresAt }, 200, {
    "set-cookie": result.cookie
  });
}

/**
 * Fetch-compatible SCC auth route adapter for Node 22 and web-standard runtimes.
 * The hosting HTTP server must mount this handler at the origin root and must
 * derive client IP only from explicitly trusted reverse proxies.
 */
export function createSccIdentityHttpHandler({
  humanAuthService,
  identityRuntime,
  csrfGuard,
  mfaService,
  getClientIp,
  maxBodyBytes = 16 * 1024
} = {}) {
  const serviceMethods = [
    "login", "logout", "requestPasswordReset", "completePasswordReset",
    "completePasswordSetup", "resendEmailVerification", "verifyEmail",
    "completeMfaLogin", "inviteUser", "reauthenticate", "setMfaRequired"
  ];
  if (!humanAuthService || serviceMethods.some(name => typeof humanAuthService[name] !== "function")) {
    throw new TypeError("humanAuthService is missing required SCC auth operations");
  }
  if (!identityRuntime || typeof identityRuntime.authenticate !== "function" ||
      typeof identityRuntime.authorize !== "function" ||
      typeof identityRuntime.clearSessionCookie !== "function") {
    throw new TypeError("identityRuntime authenticate/authorize/cookie operations are required");
  }
  const mfaMethods = [
    "beginTotpEnrollment", "confirmTotpEnrollment",
    "generateRecoveryCodes", "disableTotpFactor"
  ];
  if (!mfaService || mfaMethods.some(name => typeof mfaService[name] !== "function")) {
    throw new TypeError("mfaService is missing required enrollment/recovery operations");
  }
  if (!csrfGuard || typeof csrfGuard.isAllowedOrigin !== "function" ||
      typeof csrfGuard.issueCsrfToken !== "function" ||
      typeof csrfGuard.verifyRequest !== "function") {
    throw new TypeError("browser request guard is required");
  }
  if (typeof getClientIp !== "function") throw new TypeError("trusted getClientIp callback is required");
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1024 || maxBodyBytes > 64 * 1024) {
    throw new RangeError("maxBodyBytes must be between 1024 and 65536");
  }

  async function authenticate(request) {
    const credential = sessionCredential(request);
    if (!credential) return null;
    const identity = await identityRuntime.authenticate({ credential });
    if (!identity) return null;
    return Object.freeze({ ...identity, sessionCredential: credential });
  }

  async function requireCsrf(request, identity) {
    if (!identity || typeof identity.sessionId !== "string") return false;
    const binding = createHash("sha256").update(identity.sessionId, "utf8").digest("hex");
    return csrfGuard.verifyRequest({
      method: request.method,
      origin: request.headers.get("origin"),
      csrfToken: request.headers.get("x-scc-csrf"),
      sessionDigest: binding
    });
  }

  async function clientIp(request) {
    try {
      const ip = await getClientIp(request);
      return typeof ip === "string" ? ip : null;
    } catch {
      return null;
    }
  }

  return async function handleSccIdentityRequest(request) {
    if (!(request instanceof Request)) return json({ error: "invalid_request" }, 400);
    try {
    const method = request.method.toUpperCase();
    const pathname = new URL(request.url).pathname;

    if (method === "GET" && pathname === "/auth/csrf") {
      const identity = await authenticate(request);
      if (!identity) return json({ error: "unauthenticated" }, 401);
      const binding = createHash("sha256").update(identity.sessionId, "utf8").digest("hex");
      const token = await csrfGuard.issueCsrfToken({ sessionDigest: binding });
      return json({ csrfToken: token, expiresAt: identity.expiresAt });
    }

    if (method !== "POST") return json({ error: "not_found" }, 404);
    if (!csrfGuard.isAllowedOrigin(request.headers.get("origin"))) {
      return json({ error: "origin_denied" }, 403);
    }
    const parsed = await readJson(request, maxBodyBytes);
    if (parsed.error) return parsed.error;
    const body = parsed.value;
    const ip = await clientIp(request);

    if (pathname === "/auth/login") {
      const result = await humanAuthService.login({
        email: body.email, password: body.password, clientIp: ip
      });
      if (result.status === "authenticated") return withSessionCookie(result);
      if (result.status === "mfa_required") {
        return json({ status: "mfa_required", challenge: result.challenge, expiresAt: result.expiresAt });
      }
      if (result.status === "rate_limited") return json({ error: "rate_limited" }, 429);
      return json({ error: "invalid_credentials" }, 401);
    }

    if (pathname === "/auth/invitations") {
      if (![body.email, body.tenantId, body.projectId, body.roleId, body.password].every(value => typeof value === "string")) {
        return json({ error: "invalid_request" }, 400);
      }
      const identity = await authenticate(request);
      if (!identity) return json({ error: "unauthenticated" }, 401);
      if (!await requireCsrf(request, identity)) return json({ error: "csrf_denied" }, 403);
      const reauthenticated = await humanAuthService.reauthenticate({
        principalId: identity.subject, password: body.password, clientIp: ip
      });
      if (!reauthenticated) return json({ error: "reauthentication_required" }, 401);
      const allowed = await identityRuntime.authorize({
        identity, permission: "identity:invite",
        tenantId: body.tenantId, projectId: body.projectId
      });
      if (!allowed) return json({ error: "forbidden" }, 403);
      const invited = await humanAuthService.inviteUser({
        email: body.email,
        tenantId: body.tenantId,
        projectId: body.projectId,
        roleId: body.roleId,
        createdBy: identity.subject
      });
      if (!invited) return json({ error: "invitation_not_allowed" }, 403);
      return json({
        status: "invited", principalId: invited.principalId,
        tenantId: invited.tenantId, projectId: invited.projectId
      }, 201);
    }

    if (pathname === "/auth/mfa/enroll/begin") {
      if (typeof body.password !== "string") return json({ error: "invalid_request" }, 400);
      const identity = await authenticate(request);
      if (!identity) return json({ error: "unauthenticated" }, 401);
      if (!await requireCsrf(request, identity)) return json({ error: "csrf_denied" }, 403);
      const reauthenticated = await humanAuthService.reauthenticate({
        principalId: identity.subject, password: body.password, clientIp: ip
      });
      if (!reauthenticated) return json({ error: "reauthentication_required" }, 401);
      const authContext = trustedMfaContext(identity);
      if (!authContext) return json({ error: "unauthenticated" }, 401);
      const enrollment = await mfaService.beginTotpEnrollment({
        principalId: identity.subject, email: reauthenticated.email, authContext
      });
      if (!enrollment) return json({ error: "mfa_enrollment_unavailable" }, 429);
      return json({ factorId: enrollment.factorId, uri: enrollment.uri });
    }

    if (pathname === "/auth/mfa/enroll/confirm") {
      if (typeof body.factorId !== "string" || typeof body.token !== "string" || typeof body.password !== "string") {
        return json({ error: "invalid_request" }, 400);
      }
      const identity = await authenticate(request);
      if (!identity) return json({ error: "unauthenticated" }, 401);
      if (!await requireCsrf(request, identity)) return json({ error: "csrf_denied" }, 403);
      const reauthenticated = await humanAuthService.reauthenticate({
        principalId: identity.subject, password: body.password, clientIp: ip
      });
      if (!reauthenticated) return json({ error: "reauthentication_required" }, 401);
      const authContext = trustedMfaContext(identity);
      if (!authContext) return json({ error: "unauthenticated" }, 401);
      const confirmed = await mfaService.confirmTotpEnrollment({
        principalId: identity.subject, factorId: body.factorId, token: body.token, authContext
      });
      if (!confirmed) return json({ enabled: false }, 400);
      return json({ enabled: true, reauthenticationRequired: true }, 200, {
        "set-cookie": identityRuntime.clearSessionCookie()
      });
    }

    if (pathname === "/auth/mfa/recovery-codes") {
      if (typeof body.password !== "string" || typeof body.factorId !== "string" ||
          (body.count !== undefined && (!Number.isInteger(body.count) || body.count < 8 || body.count > 20))) {
        return json({ error: "invalid_request" }, 400);
      }
      const identity = await authenticate(request);
      if (!identity) return json({ error: "unauthenticated" }, 401);
      if (!await requireCsrf(request, identity)) return json({ error: "csrf_denied" }, 403);
      const reauthenticated = await humanAuthService.reauthenticate({
        principalId: identity.subject, password: body.password, clientIp: ip
      });
      if (!reauthenticated) return json({ error: "reauthentication_required" }, 401);
      const authContext = trustedMfaContext(identity);
      if (!authContext) return json({ error: "unauthenticated" }, 401);
      const codes = await mfaService.generateRecoveryCodes({
        principalId: identity.subject, factorId: body.factorId, count: body.count ?? 10, authContext
      });
      if (!codes) return json({ error: "recovery_codes_unavailable" }, 429);
      return json({ codes }, 200);
    }

    if (pathname === "/auth/mfa/disable") {
      if (typeof body.password !== "string" || typeof body.factorId !== "string") {
        return json({ error: "invalid_request" }, 400);
      }
      const identity = await authenticate(request);
      if (!identity) return json({ error: "unauthenticated" }, 401);
      if (!await requireCsrf(request, identity)) return json({ error: "csrf_denied" }, 403);
      const reauthenticated = await humanAuthService.reauthenticate({
        principalId: identity.subject, password: body.password, clientIp: ip
      });
      if (!reauthenticated) return json({ error: "reauthentication_required" }, 401);
      const authContext = trustedMfaContext(identity);
      if (!authContext) return json({ error: "unauthenticated" }, 401);
      const disabled = await mfaService.disableTotpFactor({
        principalId: identity.subject, factorId: body.factorId, authContext
      });
      if (!disabled) return json({ error: "mfa_policy_required_or_factor_unavailable" }, 409);
      return json({ disabled: true }, 200, {
        "set-cookie": identityRuntime.clearSessionCookie()
      });
    }

    if (pathname === "/auth/mfa/policy") {
      if (typeof body.principalId !== "string" || typeof body.required !== "boolean" ||
          typeof body.tenantId !== "string" || typeof body.projectId !== "string" ||
          typeof body.password !== "string") {
        return json({ error: "invalid_request" }, 400);
      }
      const identity = await authenticate(request);
      if (!identity) return json({ error: "unauthenticated" }, 401);
      if (!await requireCsrf(request, identity)) return json({ error: "csrf_denied" }, 403);
      const reauthenticated = await humanAuthService.reauthenticate({
        principalId: identity.subject, password: body.password, clientIp: ip
      });
      if (!reauthenticated) return json({ error: "reauthentication_required" }, 401);
      const allowed = await identityRuntime.authorize({
        identity, permission: "identity:manage",
        tenantId: body.tenantId, projectId: body.projectId
      });
      if (!allowed) return json({ error: "forbidden" }, 403);
      const updated = await humanAuthService.setMfaRequired({
        principalId: body.principalId,
        required: body.required,
        updatedBy: identity.subject,
        tenantId: body.tenantId,
        projectId: body.projectId
      });
      if (!updated) return json({ updated: false }, 409);
      const headers = body.principalId === identity.subject
        ? { "set-cookie": identityRuntime.clearSessionCookie() }
        : {};
      return json({ updated: true }, 200, headers);
    }

    if (pathname === "/auth/password/reset/request") {
      await humanAuthService.requestPasswordReset({ email: body.email, clientIp: ip });
      return json({ status: "accepted" }, 202);
    }

    if (pathname === "/auth/password/reset/complete") {
      if (typeof body.token !== "string" || typeof body.newPassword !== "string") {
        return json({ error: "invalid_request" }, 400);
      }
      const updated = await humanAuthService.completePasswordReset({
        token: body.token, newPassword: body.newPassword, clientIp: ip
      });
      return json({ updated: updated === true }, updated ? 200 : 400);
    }

    if (pathname === "/auth/password/setup") {
      if (typeof body.token !== "string" || typeof body.newPassword !== "string") {
        return json({ error: "invalid_request" }, 400);
      }
      const updated = await humanAuthService.completePasswordSetup({
        token: body.token, newPassword: body.newPassword, clientIp: ip
      });
      return json({ updated: updated === true }, updated ? 200 : 400);
    }

    if (pathname === "/auth/email/verify") {
      if (typeof body.token !== "string") return json({ error: "invalid_request" }, 400);
      const verified = await humanAuthService.verifyEmail({ token: body.token, clientIp: ip });
      return json({ verified: verified === true }, verified ? 200 : 400);
    }

    if (pathname === "/auth/email/verification/resend") {
      if (typeof body.email !== "string") return json({ status: "accepted" }, 202);
      await humanAuthService.resendEmailVerification({ email: body.email, clientIp: ip });
      return json({ status: "accepted" }, 202);
    }

    if (pathname === "/auth/mfa/complete") {
      const result = await humanAuthService.completeMfaLogin({
        challenge: body.challenge,
        factorId: body.factorId,
        token: body.token,
        recoveryCode: body.recoveryCode
      });
      if (result.status === "authenticated") return withSessionCookie(result);
      return json({ error: "invalid_credentials" }, 401);
    }

    if (pathname === "/auth/logout") {
      const identity = await authenticate(request);
      if (!identity) return json({ error: "unauthenticated" }, 401);
      if (!await requireCsrf(request, identity)) return json({ error: "csrf_denied" }, 403);
      const credential = sessionCredential(request);
      const result = await humanAuthService.logout({ credential });
      return json({ revoked: result.revoked === true }, 200, { "set-cookie": result.cookie });
    }

    return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) {
        return json({ error: "invalid_request" }, 400);
      }
      return json({ error: "internal_error" }, 500);
    }
  };
}
