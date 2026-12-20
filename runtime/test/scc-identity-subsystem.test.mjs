import test from "node:test";
import assert from "node:assert/strict";
import { createSccIdentitySubsystem } from "../src/scc-identity-subsystem.mjs";

const keyMap = {
  "session-v1": "SCC_SESSION_V1",
  "csrf-v1": "SCC_CSRF_V1",
  "email-v1": "SCC_EMAIL_V1",
  "reset-v1": "SCC_RESET_V1",
  "setup-v1": "SCC_SETUP_V1",
  "challenge-v1": "SCC_CHALLENGE_V1",
  "totp-v1": "SCC_TOTP_V1",
  "recovery-v1": "SCC_RECOVERY_V1",
  "service-v1": "SCC_SERVICE_V1"
};

function fixture(overrides = {}) {
  const { missingSchemaTable, ...configOverrides } = overrides;
  const calls = [];
  const pool = {
    async connect() {
      return {
        async query(sql) { calls.push(["pg", sql]); return { rows: [], rowCount: 0 }; },
        release() {}
      };
    },
    async query(sql) {
      calls.push(["pgPool", sql]);
      if (/to_regclass/.test(sql)) {
        const tables = [
          "scc_principals", "scc_human_users", "scc_tenants", "scc_projects",
          "scc_roles", "scc_permissions", "scc_role_permissions",
          "scc_tenant_memberships", "scc_auth_sessions",
          "scc_password_reset_tokens", "scc_email_verification_tokens",
          "scc_mfa_factors", "scc_mfa_recovery_codes", "scc_service_identities",
          "scc_service_credentials", "scc_security_audit_events", "scc_auth_challenges", "scc_schema_migrations"
        ];
        return { rows: [Object.fromEntries(tables.map(name => [name, name !== missingSchemaTable]))], rowCount: 1 };
      }
      if (/scc_auth_sessions|scc_auth_challenges/.test(sql)) return { rows: [], rowCount: 0 };
      return { rows: [{ ok: 1 }], rowCount: 1 };
    }
  };
  const redisClient = {
    async eval(script, options) { calls.push(["redis", script, options]); return 1; }
  };
  const secretProvider = {
    async getRequired(name) {
      calls.push(["secret", name]);
      return Buffer.from(name.padEnd(32, "0").slice(0, 32)).toString("base64url");
    }
  };
  const argon2 = {
    argon2id: 2,
    async hash(password, options) { return "$argon2id$v=19$m=65536,t=3,p=4$test$salt"; },
    async verify() { return true; },
    needsRehash() { return false; }
  };
  const totpLibrary = {
    generateSecret() { return "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; },
    async generate() { return "123456"; },
    async verify() { return { valid: true, timeStep: 56 }; },
    generateURI() { return "otpauth://totp/SCC:preflight"; }
  };
  const totpCryptoPlugin = { hmac() {} };
  const mailTransport = {
    async sendMail(message) { calls.push(["mail", message.subject]); return { messageId: "test" }; },
    async verify() { calls.push(["mailVerify"]); return true; }
  };
  const config = {
    pool, redisClient, secretProvider, keyMap, argon2,
    totpLibrary, totpCryptoPlugin, mailTransport,
    mailFrom: "no-reply@sapphire-cc.com",
    baseUrl: "https://sapphire-cc.com",
    publicOrigin: "https://sapphire-cc.com",
    allowedOrigins: ["https://sapphire-cc.com"],
    getTrustedClientIp: () => "203.0.113.10",
    sessionKeyId: "session-v1", csrfKeyId: "csrf-v1",
    emailVerificationKeyId: "email-v1", passwordResetKeyId: "reset-v1",
    passwordSetupKeyId: "setup-v1", challengeKeyId: "challenge-v1",
    totpEncryptionKeyId: "totp-v1", recoveryKeyId: "recovery-v1",
    serviceCredentialKeyId: "service-v1",
    ...configOverrides
  };
  return { config, calls };
}

test("composition root wires all SCC-owned identity services without starting a listener", async () => {
  const f = fixture();
  const subsystem = createSccIdentitySubsystem(f.config);
  assert.equal(typeof subsystem.nodeHandler, "function");
  assert.equal(typeof subsystem.fetchHandler, "function");
  assert.equal(typeof subsystem.serviceBearerGuard.authenticateRequest, "function");
  assert.equal(typeof subsystem.humanAuthService.login, "function");
  assert.equal(typeof subsystem.mfaService.beginTotpEnrollment, "function");
  assert.equal(typeof subsystem.serviceIdentityService.issueCredential, "function");
  const ready = await subsystem.preflight();
  assert.deepEqual(ready, {
    database: true, redis: true, keyVersions: 9,
    argon2id: true, totpEncryption: true, mailTransport: "verified"
  });
  assert.equal(f.calls.some(x => x[0] === "pgPool" && x[1] === "SELECT 1"), true);
  assert.equal(f.calls.some(x => x[0] === "redis"), true);
  assert.equal(f.calls.some(x => x[0] === "mailVerify"), true);
});


test("composition root rejects forged MFA session and challenge contexts", async () => {
  const f = fixture();
  const subsystem = createSccIdentitySubsystem(f.config);
  assert.equal(await subsystem.mfaService.beginTotpEnrollment({
    principalId: "human-1",
    email: "user@example.test",
    authContext: {
      type: "scc_authenticated_session",
      subject: "human-1",
      sessionId: "forged-session",
      sessionCredential: "scc1.session-v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      recentPasswordAuthentication: true
    }
  }), null);
  assert.equal(await subsystem.mfaService.verifyTotp({
    principalId: "human-1",
    factorId: "factor-1",
    token: "123456",
    authContext: {
      type: "scc_mfa_login_challenge",
      challengeHash: "a".repeat(64),
      keyId: "challenge-v1"
    }
  }), false);
  assert.equal(await subsystem.mfaService.generateRecoveryCodes({
    principalId: "human-1",
    factorId: "factor-1",
    count: 8
  }), null);
  assert.equal(f.calls.some(x => x[0] === "pgPool" && /scc_auth_sessions/.test(x[1])), true);
  assert.equal(f.calls.some(x => x[0] === "pgPool" && /scc_auth_challenges/.test(x[1])), true);
});

test("composition preflight rejects an incomplete SCC identity schema", async () => {
  const missingChallengeMigration = fixture({ missingSchemaTable: "scc_auth_challenges" });
  await assert.rejects(
    createSccIdentitySubsystem(missingChallengeMigration.config).preflight(),
    /SCC identity migrations are incomplete.*scc_auth_challenges/
  );
});

test("composition preflight fails closed when PostgreSQL, Redis or mail transport probes fail", async () => {
  const badDatabase = fixture({
    pool: {
      async connect() { return { async query() { return { rows: [], rowCount: 0 }; }, release() {} }; },
      async query() { return { rows: [], rowCount: 0 }; }
    }
  });
  await assert.rejects(createSccIdentitySubsystem(badDatabase.config).preflight(), /PostgreSQL startup preflight/);

  const badRedis = fixture({
    redisClient: { async eval() { return 0; } }
  });
  await assert.rejects(createSccIdentitySubsystem(badRedis.config).preflight(), /Redis startup preflight/);

  const badMailer = fixture({
    mailTransport: {
      async sendMail() { return { messageId: "test" }; },
      async verify() { return false; }
    }
  });
  await assert.rejects(createSccIdentitySubsystem(badMailer.config).preflight(), /mail transport verification/);
});

test("composition root rejects missing infrastructure, key purposes and invalid origins", () => {
  const f = fixture();
  assert.throws(() => createSccIdentitySubsystem({ ...f.config, pool: null }), /PostgreSQL pool/);
  assert.throws(() => createSccIdentitySubsystem({
    ...f.config, keyMap: { ...keyMap, "session-v1": undefined }
  }), /secret name/);
  assert.throws(() => createSccIdentitySubsystem({
    ...f.config, serviceCredentialKeyId: "session-v1"
  }), /distinct key ID/);
  assert.throws(() => createSccIdentitySubsystem({
    ...f.config, publicOrigin: "http://example.com"
  }), /exact HTTPS origin/);
  assert.throws(() => createSccIdentitySubsystem({
    ...f.config, publicOrigin: "https://api.sapphire-cc.com"
  }), /included in the exact allowedOrigins/);
});

test("composition preflight rejects reused key material across cryptographic purposes", async () => {
  const f = fixture({
    secretProvider: { async getRequired() {
      return Buffer.alloc(32, 9).toString("base64url");
    } }
  });
  const subsystem = createSccIdentitySubsystem(f.config);
  await assert.rejects(
    subsystem.preflight(),
    /distinct secret values/
  );
});

test("composition root fails preflight when key material is missing or malformed", async () => {
  const f = fixture({
    secretProvider: { async getRequired(name) {
      if (name === "SCC_TOTP_V1") return Buffer.alloc(16, 1).toString("base64url");
      return Buffer.alloc(32, 2).toString("base64url");
    } }
  });
  const subsystem = createSccIdentitySubsystem(f.config);
  await assert.rejects(subsystem.preflight(), /32-64 canonical bytes/);
});
