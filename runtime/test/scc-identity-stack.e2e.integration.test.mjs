import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "redis";
import { getIntegrationTestConfig } from "./integration-test-config.mjs";
import { createSccIdentitySubsystem } from "../src/scc-identity-subsystem.mjs";

const config = getIntegrationTestConfig({ requireRedis: true });

test("SCC identity end-to-end: invitation, password, MFA, session, reset and worker credentials", {
  skip: !config && "Set SCC_PG_ADMIN_URL, SCC_PG_APP_URL and SCC_REDIS_URL for disposable end-to-end integration"
}, async () => {
  const { Pool } = await import("pg");
  const argon2Module = await import("argon2");
  const argon2 = argon2Module.default ?? argon2Module;
  const totpLibrary = await import("otplib");
  const nodeCrypto = await import("@otplib/plugin-crypto-node");
  const admin = new Pool({ connectionString: config.pgAdminUrl });
  const app = new Pool({ connectionString: config.pgAppUrl });
  const redisClient = createClient({ url: config.redisUrl });
  await redisClient.connect();
  let server;

  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const tenantId = "e2e-tenant-" + suffix;
  const projectId = "e2e-project-" + suffix;
  const adminRoleId = "e2e-admin-role-" + suffix;
  const memberRoleId = "e2e-member-role-" + suffix;
  const adminPrincipalId = "e2e-admin-" + suffix;
  const adminEmail = "admin-" + suffix + "@example.test";
  const userEmail = "user-" + suffix + "@example.test";
  const adminPassword = "SCC-Admin-Password-2026!";
  const userPassword = "SCC-User-Password-2026!";
  const resetPassword = "SCC-User-Password-2027!";
  const mailMessages = [];
  const keyMap = {
    ["session-" + suffix]: "SCC_E2E_SESSION_" + suffix.toUpperCase(),
    ["csrf-" + suffix]: "SCC_E2E_CSRF_" + suffix.toUpperCase(),
    ["email-" + suffix]: "SCC_E2E_EMAIL_" + suffix.toUpperCase(),
    ["reset-" + suffix]: "SCC_E2E_RESET_" + suffix.toUpperCase(),
    ["setup-" + suffix]: "SCC_E2E_SETUP_" + suffix.toUpperCase(),
    ["challenge-" + suffix]: "SCC_E2E_CHALLENGE_" + suffix.toUpperCase(),
    ["totp-" + suffix]: "SCC_E2E_TOTP_" + suffix.toUpperCase(),
    ["recovery-" + suffix]: "SCC_E2E_RECOVERY_" + suffix.toUpperCase(),
    ["service-" + suffix]: "SCC_E2E_SERVICE_" + suffix.toUpperCase()
  };
  const ids = Object.keys(keyMap);
  const mailTransport = {
    async sendMail(message) { mailMessages.push(message); return { messageId: "e2e-" + mailMessages.length }; },
    async verify() { return true; }
  };

  try {
    const database = await admin.query("SELECT current_database() AS name");
    assert.equal(database.rows[0].name, "scc_test");
    const here = dirname(fileURLToPath(import.meta.url));
    await admin.query(await readFile(resolve(here, "../migrations/010_scc_identity_core.sql"), "utf8"));
    await admin.query(await readFile(resolve(here, "../migrations/011_scc_auth_challenges.sql"), "utf8"));

    await admin.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scc_runtime_test') THEN
        CREATE ROLE scc_runtime_test LOGIN PASSWORD 'scc_runtime_test' NOSUPERUSER NOBYPASSRLS;
      END IF;
    END $$`);
    await admin.query("ALTER ROLE scc_runtime_test PASSWORD 'scc_runtime_test' NOSUPERUSER NOBYPASSRLS");
    await admin.query("GRANT USAGE ON SCHEMA public TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_projects, scc_tenant_memberships TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_principals TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_human_users TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_email_verification_tokens, scc_password_reset_tokens TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_auth_challenges TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_service_identities, scc_service_credentials TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_auth_sessions TO scc_runtime_test");
    await admin.query("GRANT SELECT ON scc_role_permissions, scc_tenants TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_mfa_factors, scc_mfa_recovery_codes TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_security_audit_events TO scc_runtime_test");

    await admin.query("INSERT INTO scc_tenants (tenant_id, display_name) VALUES ($1, $1)", [tenantId]);
    await admin.query(
      "INSERT INTO scc_projects (tenant_id, project_id, display_name) VALUES ($1, $2, $2)",
      [tenantId, projectId]
    );
    await admin.query("INSERT INTO scc_roles (role_id, role_name) VALUES ($1, $2), ($3, $4)", [
      adminRoleId, adminRoleId, memberRoleId, memberRoleId
    ]);
    await admin.query(
      "INSERT INTO scc_permissions (permission_id) VALUES ('identity:manage'), ('identity:invite'), ('memory:read'), ('memory:write') ON CONFLICT (permission_id) DO NOTHING"
    );
    await admin.query(
      "INSERT INTO scc_role_permissions (role_id, permission_id) VALUES " +
      "($1, 'identity:manage'), ($1, 'identity:invite'), ($1, 'memory:read'), ($1, 'memory:write'), " +
      "($2, 'memory:read')",
      [adminRoleId, memberRoleId]
    );

    const subsystem = createSccIdentitySubsystem({
      pool: app,
      redisClient,
      secretProvider: {
        async getRequired(name) {
          return Buffer.from(name.padEnd(32, "0").slice(0, 32)).toString("base64url");
        }
      },
      keyMap,
      argon2,
      totpLibrary,
      totpCryptoPlugin: nodeCrypto.crypto,
      mailTransport,
      mailFrom: "no-reply@sapphire-cc.com",
      baseUrl: "https://sapphire-cc.com",
      publicOrigin: "https://sapphire-cc.com",
      allowedOrigins: ["https://sapphire-cc.com"],
      getTrustedClientIp: () => "203.0.113.77",
      sessionKeyId: ids[0],
      csrfKeyId: ids[1],
      emailVerificationKeyId: ids[2],
      passwordResetKeyId: ids[3],
      passwordSetupKeyId: ids[4],
      challengeKeyId: ids[5],
      totpEncryptionKeyId: ids[6],
      recoveryKeyId: ids[7],
      serviceCredentialKeyId: ids[8],
      rateLimitPrefix: "scc:e2e:" + suffix + ":",
      maxArgon2Concurrent: 1,
      maxArgon2Queue: 8
    });
    const preflight = await subsystem.preflight();
    server = createServer(subsystem.nodeHandler);
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const requestBase = "http://127.0.0.1:" + server.address().port;
    assert.equal(preflight.database, true);
    assert.equal(preflight.redis, true);
    assert.equal(preflight.argon2id, true);
    assert.equal(preflight.totpEncryption, true);
    assert.equal(preflight.mailTransport, "verified");

    const adminHash = await subsystem.passwordHasher.hash(adminPassword);
    await subsystem.store.createHumanIdentity({
      principalId: adminPrincipalId, email: adminEmail, passwordHash: adminHash
    });
    await admin.query(
      "UPDATE scc_human_users SET email_verified_at = NOW() WHERE principal_id = $1",
      [adminPrincipalId]
    );
    await admin.query(
      "INSERT INTO scc_tenant_memberships (tenant_id, project_id, principal_id, role_id) VALUES ($1, $2, $3, $4)",
      [tenantId, projectId, adminPrincipalId, adminRoleId]
    );

    const invitation = await subsystem.humanAuthService.inviteUser({
      email: userEmail, tenantId, projectId, roleId: memberRoleId, createdBy: adminPrincipalId
    });
    assert.ok(invitation?.principalId);
    const invitationMail = mailMessages.at(-1);
    const setupLine = invitationMail.text.split("\n").find(line => line.startsWith("Set your password: "));
    const verifyLine = invitationMail.text.split("\n").find(line => line.startsWith("Verify your email: "));
    assert.ok(setupLine && verifyLine);
    const setupToken = new URL(setupLine.slice("Set your password: ".length)).searchParams.get("token");
    const verificationToken = new URL(verifyLine.slice("Verify your email: ".length)).searchParams.get("token");
    assert.equal(await subsystem.humanAuthService.completePasswordSetup({
      token: setupToken, newPassword: userPassword, clientIp: "203.0.113.77"
    }), true);
    assert.equal(await subsystem.humanAuthService.verifyEmail({
      token: verificationToken, clientIp: "203.0.113.77"
    }), true);

    const browserHeaders = {
      origin: "https://sapphire-cc.com",
      "content-type": "application/json",
      "x-scc-trusted-client-ip": "198.51.100.99"
    };
    async function post(path, body, extraHeaders = {}) {
      return fetch(requestBase + path, {
        method: "POST",
        headers: { ...browserHeaders, ...extraHeaders },
        body: JSON.stringify(body)
      });
    }
    async function csrf(cookie) {
      const response = await fetch(requestBase + "/auth/csrf", {
        headers: { cookie }
      });
      assert.equal(response.status, 200);
      return (await response.json()).csrfToken;
    }
    function cookieValue(response) {
      const value = response.headers.get("set-cookie");
      assert.ok(value?.startsWith("__Host-scc_session="));
      return value.split(";")[0];
    }

    const login = await post("/auth/login", { email: userEmail, password: userPassword });
    assert.equal(login.status, 200);
    assert.equal((await login.json()).status, "authenticated");
    const firstCookie = cookieValue(login);
    const firstCsrf = await csrf(firstCookie);

    const beginEnrollment = await post("/auth/mfa/enroll/begin", { password: userPassword }, {
      cookie: firstCookie, "x-scc-csrf": firstCsrf
    });
    assert.equal(beginEnrollment.status, 200);
    const enrollment = await beginEnrollment.json();
    const secret = new URL(enrollment.uri).searchParams.get("secret");
    const enrollmentCode = await subsystem.totp.generateCode({
      secret, epoch: Math.floor(Date.now() / 30_000) * 30 - 30
    });
    const confirmEnrollment = await post("/auth/mfa/enroll/confirm", {
      factorId: enrollment.factorId, token: enrollmentCode, password: userPassword
    }, { cookie: firstCookie, "x-scc-csrf": firstCsrf });
    assert.equal(confirmEnrollment.status, 200);
    assert.equal((await confirmEnrollment.json()).enabled, true);
    assert.match(confirmEnrollment.headers.get("set-cookie"), /Max-Age=0/);

    const totpLogin = await post("/auth/login", { email: userEmail, password: userPassword });
    assert.equal(totpLogin.status, 200);
    const totpChallenge = (await totpLogin.json()).challenge;
    const loginCode = await subsystem.totp.generateCode({
      secret, epoch: Math.floor(Date.now() / 1000)
    });
    const totpCompleted = await post("/auth/mfa/complete", {
      challenge: totpChallenge, factorId: enrollment.factorId, token: loginCode
    });
    assert.equal(totpCompleted.status, 200);
    const recoverySessionCookie = cookieValue(totpCompleted);
    const recoverySessionCsrf = await csrf(recoverySessionCookie);
    const recoveryResponse = await post("/auth/mfa/recovery-codes", {
      factorId: enrollment.factorId, count: 8, password: userPassword
    }, { cookie: recoverySessionCookie, "x-scc-csrf": recoverySessionCsrf });
    assert.equal(recoveryResponse.status, 200);
    const recoveryCodes = (await recoveryResponse.json()).codes;
    assert.equal(recoveryCodes.length, 8);
    const mfaLogin = await post("/auth/login", { email: userEmail, password: userPassword });
    assert.equal(mfaLogin.status, 200);
    const mfaChallenge = (await mfaLogin.json()).challenge;
    const completedMfa = await post("/auth/mfa/complete", {
      challenge: mfaChallenge, recoveryCode: recoveryCodes[0]
    });
    assert.equal(completedMfa.status, 200);
    const secondCookie = cookieValue(completedMfa);
    const secondCsrf = await csrf(secondCookie);
    const logout = await post("/auth/logout", {}, {
      cookie: secondCookie, "x-scc-csrf": secondCsrf
    });
    assert.equal(logout.status, 200);
    assert.equal((await logout.json()).revoked, true);
    assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);

    await subsystem.humanAuthService.requestPasswordReset({
      email: userEmail, clientIp: "203.0.113.77"
    });
    const resetMail = mailMessages.at(-1);
    const resetLine = resetMail.text.split("\n").find(line => line.startsWith("Reset password: "));
    assert.ok(resetLine);
    const resetToken = new URL(resetLine.slice("Reset password: ".length)).searchParams.get("token");
    assert.equal(await subsystem.humanAuthService.completePasswordReset({
      token: resetToken, newPassword: resetPassword, clientIp: "203.0.113.77"
    }), true);
    const oldPasswordLogin = await post("/auth/login", { email: userEmail, password: userPassword });
    assert.equal(oldPasswordLogin.status, 401);
    const newPasswordLogin = await post("/auth/login", { email: userEmail, password: resetPassword });
    assert.equal(newPasswordLogin.status, 200);
    assert.equal((await newPasswordLogin.json()).status, "mfa_required");

    const servicePrincipalId = "e2e-worker-" + suffix;
    const createdService = await subsystem.serviceIdentityService.createIdentity({
      principalId: servicePrincipalId, tenantId, projectId,
      displayName: "E2E scoped worker", createdBy: adminPrincipalId
    });
    assert.equal(createdService.projectId, projectId);
    const expiry = new Date(Date.now() + 60 * 60 * 1000);
    const issued = await subsystem.serviceIdentityService.issueCredential({
      principalId: servicePrincipalId, createdBy: adminPrincipalId,
      scopes: ["memory:read"], expiresAt: expiry
    });
    assert.ok(issued.credential);
    const bearer = "Bearer " + issued.credential;
    const serviceIdentity = await subsystem.serviceBearerGuard.authenticateRequest({
      authorization: bearer, tenantId, projectId, requiredScope: "memory:read"
    });
    assert.equal(serviceIdentity.subject, servicePrincipalId);
    assert.equal(await subsystem.serviceBearerGuard.authenticateRequest({
      authorization: bearer, tenantId, projectId, requiredScope: "memory:write"
    }), null);
    assert.equal(await subsystem.serviceBearerGuard.authenticateRequest({
      authorization: bearer, tenantId, projectId: "wrong-project", requiredScope: "memory:read"
    }), null);

    const rotated = await subsystem.serviceIdentityService.rotateCredential({
      principalId: servicePrincipalId, createdBy: adminPrincipalId,
      scopes: ["memory:read"], expiresAt: expiry,
      previousCredential: issued.credential
    });
    assert.ok(rotated.credential);
    assert.equal(await subsystem.serviceBearerGuard.authenticateRequest({
      authorization: bearer, tenantId, projectId, requiredScope: "memory:read"
    }), null, "rotation revokes the previous credential atomically");
    assert.equal((await subsystem.serviceBearerGuard.authenticateRequest({
      authorization: "Bearer " + rotated.credential,
      tenantId, projectId, requiredScope: "memory:read"
    })).subject, servicePrincipalId);
    assert.equal(await subsystem.serviceIdentityService.disableIdentity({
      principalId: servicePrincipalId, disabledBy: adminPrincipalId
    }), true);
    assert.equal(await subsystem.serviceBearerGuard.authenticateRequest({
      authorization: "Bearer " + rotated.credential,
      tenantId, projectId, requiredScope: "memory:read"
    }), null, "disabling a service identity revokes all credentials");
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await redisClient.quit();
    await app.end();
    await admin.end();
  }
});
