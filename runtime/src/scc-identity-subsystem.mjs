import { createHash } from "node:crypto";
import { createArgon2PasswordHasher } from "./argon2-password-hasher.mjs";
import { createBrowserRequestGuard } from "./browser-request-guard.mjs";
import { createHumanAuthService } from "./human-auth-service.mjs";
import { createMfaService } from "./mfa-service.mjs";
import { createPostgresIdentityStore } from "./postgres-identity-store.mjs";
import { createRedisRateLimiter } from "./redis-rate-limiter.mjs";
import { createSccIdentityRuntime } from "./scc-identity-runtime.mjs";
import { createSccIdentityHttpHandler } from "./scc-identity-http-handler.mjs";
import { createSccNodeHttpAdapter, getSccTrustedClientIp } from "./scc-node-http-adapter.mjs";
import { createSccSecretKeyring } from "./scc-secret-keyring.mjs";
import { createSccServiceBearerGuard } from "./scc-service-bearer-guard.mjs";
import { createSccServiceIdentityService } from "./scc-service-identity-service.mjs";
import { createSccTransactionalMailer } from "./scc-transactional-mailer.mjs";
import { createTotpProvider } from "./totp-provider.mjs";
import { createTotpSecretCipher } from "./totp-secret-cipher.mjs";

const KEY_PURPOSES = Object.freeze([
  "sessionKeyId", "csrfKeyId", "emailVerificationKeyId",
  "passwordResetKeyId", "passwordSetupKeyId", "challengeKeyId",
  "totpEncryptionKeyId", "recoveryKeyId", "serviceCredentialKeyId"
]);

function required(value, name) {
  if (typeof value !== "string" || value.trim().length < 1 || value.length > 128) {
    throw new TypeError(name + " is required");
  }
  return value.trim();
}

/**
 * Composition root for SCC's owned identity stack. All infrastructure and
 * secrets are injected; this factory never opens a listener, loads .env files,
 * creates cloud resources or invents credentials.
 */
export function createSccIdentitySubsystem({
  pool,
  redisClient,
  secretProvider,
  keyMap,
  argon2,
  totpLibrary,
  totpCryptoPlugin,
  mailTransport,
  mailFrom,
  mailReplyTo,
  baseUrl,
  publicOrigin,
  allowedOrigins,
  getTrustedClientIp,
  sessionKeyId,
  csrfKeyId,
  emailVerificationKeyId,
  passwordResetKeyId,
  passwordSetupKeyId,
  challengeKeyId,
  totpEncryptionKeyId,
  recoveryKeyId,
  serviceCredentialKeyId,
  sessionTtlMs = 8 * 60 * 60 * 1000,
  idleTimeoutMs = Math.min(sessionTtlMs, 30 * 60 * 1000),
  maxBodyBytes = 16 * 1024,
  rateLimitPrefix = "scc:ratelimit:",
  maxArgon2Concurrent = 2,
  maxArgon2Queue = 32,
  totpIssuer = "Sapphire Consulting Corporation",
  now = Date.now,
  randomBytesImpl,
  randomUUIDImpl,
  onDecision
} = {}) {
  if (!pool || typeof pool.connect !== "function" || typeof pool.query !== "function") {
    throw new TypeError("PostgreSQL pool with connect/query is required");
  }
  if (!redisClient || typeof redisClient.eval !== "function") {
    throw new TypeError("Redis client with eval is required");
  }
  if (!secretProvider || typeof secretProvider.getRequired !== "function") {
    throw new TypeError("allowlisted SCC secretProvider.getRequired is required");
  }
  if (!keyMap || typeof keyMap !== "object" || Array.isArray(keyMap)) {
    throw new TypeError("keyMap is required");
  }
  if (typeof getTrustedClientIp !== "function") {
    throw new TypeError("trusted getTrustedClientIp callback is required");
  }
  const keyIds = {
    sessionKeyId, csrfKeyId, emailVerificationKeyId, passwordResetKeyId,
    passwordSetupKeyId, challengeKeyId, totpEncryptionKeyId,
    recoveryKeyId, serviceCredentialKeyId
  };
  const uniqueIds = new Set();
  for (const purpose of KEY_PURPOSES) {
    const id = required(keyIds[purpose], purpose);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new TypeError(purpose + " is invalid");
    if (uniqueIds.has(id)) throw new TypeError("each cryptographic purpose must use a distinct key ID");
    uniqueIds.add(id);
  }
  for (const id of uniqueIds) {
    if (!Object.hasOwn(keyMap, id)) throw new TypeError("keyMap is missing key ID " + id);
  }
  if (!Array.isArray(allowedOrigins) || allowedOrigins.length < 1) {
    throw new TypeError("allowedOrigins must contain the SCC browser origins");
  }

  const keyring = createSccSecretKeyring({ secretProvider, keyMap });
  const store = createPostgresIdentityStore({ pool });
  const rateLimiter = createRedisRateLimiter({ client: redisClient, prefix: rateLimitPrefix });
  const passwordHasher = createArgon2PasswordHasher({
    argon2, maxConcurrent: maxArgon2Concurrent, maxQueue: maxArgon2Queue
  });
  const totp = createTotpProvider({ totp: totpLibrary, crypto: totpCryptoPlugin });
  const secretCipher = createTotpSecretCipher({
    keyring, activeKeyId: totpEncryptionKeyId,
    ...(randomBytesImpl ? { randomBytesImpl } : {})
  });
  const identityRuntime = createSccIdentityRuntime({
    store, keyring, sessionKeyId, sessionTtlMs, idleTimeoutMs, now, randomBytesImpl, onDecision
  });
  const authorizeMfaOperation = async ({ principalId, action, authContext } = {}) => {
    if (!authContext || typeof authContext !== "object" || Array.isArray(authContext)) return false;
    if (authContext.type === "scc_mfa_login_challenge") {
      if (!["mfa:verify", "mfa:recovery:use"].includes(action)) return false;
      const active = await store.findActiveAuthChallenge({
        challengeHash: authContext.challengeHash,
        keyId: authContext.keyId,
        now: new Date(now())
      });
      return active?.principalId === principalId;
    }
    if (authContext.type === "scc_authenticated_session") {
      if (authContext.subject !== principalId ||
          typeof authContext.sessionCredential !== "string" ||
          typeof authContext.sessionId !== "string") return false;
      const live = await identityRuntime.authenticate({
        credential: authContext.sessionCredential
      });
      return live?.subject === principalId && live.sessionId === authContext.sessionId;
    }
    return false;
  };
  const requireRecentMfaAuthentication = async ({ principalId, authContext } = {}) =>
    authContext?.type === "scc_authenticated_session" &&
    authContext.subject === principalId &&
    typeof authContext.sessionCredential === "string" &&
    authContext.recentPasswordAuthentication === true;

  const mfaService = createMfaService({
    store, totp, secretCipher, recoveryKeyring: keyring,
    recoveryKeyId, rateLimiter, issuer: totpIssuer, now, randomBytesImpl,
    authorize: authorizeMfaOperation,
    requireRecentAuthentication: requireRecentMfaAuthentication
  });
  const mailer = createSccTransactionalMailer({
    transport: mailTransport, from: mailFrom, replyTo: mailReplyTo
  });
  const humanAuthService = createHumanAuthService({
    store, passwordHasher, identityRuntime, mfaService,
    tokenKeyring: keyring, rateLimiter, mailer, baseUrl,
    emailVerificationKeyId, passwordResetKeyId, passwordSetupKeyId,
    challengeKeyId, now, randomBytesImpl, randomUUIDImpl
  });
  const serviceIdentityService = createSccServiceIdentityService({
    store, keyring, credentialKeyId: serviceCredentialKeyId, now, randomBytesImpl
  });
  const csrfGuard = createBrowserRequestGuard({
    allowedOrigins, keyring, activeKeyId: csrfKeyId, randomBytesImpl
  });
  const serviceBearerGuard = createSccServiceBearerGuard({ serviceIdentityService });
  const fetchHandler = createSccIdentityHttpHandler({
    humanAuthService, identityRuntime, csrfGuard, mfaService,
    getClientIp: getSccTrustedClientIp, maxBodyBytes
  });
  const nodeHandler = createSccNodeHttpAdapter({
    fetchHandler, publicOrigin, getClientIp: getTrustedClientIp
  });
  if (!allowedOrigins.includes(publicOrigin)) {
    throw new TypeError("publicOrigin must be included in the exact allowedOrigins list");
  }

  async function preflight() {
    const ids = [...Object.keys(keyMap)];
    const keys = await Promise.all(ids.map(id => keyring.getKey(id)));
    const fingerprints = new Set(keys.map(key =>
      createHash("sha256").update(key).digest("hex")
    ));
    if (fingerprints.size !== keys.length) {
      throw new Error("SCC cryptographic key purposes/versions must use distinct secret values");
    }
    const totpKey = await keyring.getKey(totpEncryptionKeyId);
    if (totpKey.length !== 32) throw new Error("TOTP encryption key must be exactly 32 bytes");
    const databaseProbe = await pool.query("SELECT 1");
    if (!Array.isArray(databaseProbe?.rows) || databaseProbe.rows.length !== 1) {
      throw new Error("PostgreSQL startup preflight returned an invalid response");
    }
    const requiredIdentityTables = [
      "scc_principals", "scc_human_users", "scc_tenants", "scc_projects",
      "scc_roles", "scc_permissions", "scc_role_permissions",
      "scc_tenant_memberships", "scc_auth_sessions",
      "scc_password_reset_tokens", "scc_email_verification_tokens",
      "scc_mfa_factors", "scc_mfa_recovery_codes", "scc_service_identities",
      "scc_service_credentials", "scc_security_audit_events", "scc_auth_challenges", "scc_schema_migrations"
    ];
    const schemaProbe = await pool.query(
      `SELECT ${requiredIdentityTables.map(table =>
        `to_regclass('public.${table}') IS NOT NULL AS "${table}"`
      ).join(", ")}`
    );
    if (!Array.isArray(schemaProbe?.rows) || schemaProbe.rows.length !== 1) {
      throw new Error("SCC identity schema preflight returned an invalid response");
    }
    const missingIdentityTables = requiredIdentityTables.filter(
      table => schemaProbe.rows[0][table] !== true
    );
    if (missingIdentityTables.length) {
      throw new Error(`SCC identity migrations are incomplete; missing tables: ${missingIdentityTables.join(", ")}`);
    }
    const redisProbe = await redisClient.eval("return 1", { keys: [], arguments: [] });
    if (Number(redisProbe) !== 1) throw new Error("Redis startup preflight returned an invalid response");
    const dummyHash = await passwordHasher.hash("SCC identity startup preflight passphrase");
    if (passwordHasher.needsRehash(dummyHash)) {
      throw new Error("Argon2id preflight hash does not match the configured policy");
    }
    const secret = totp.generateSecret();
    const encrypted = await secretCipher.encrypt({
      principalId: "scc-preflight", factorId: "scc-preflight", secret
    });
    const decrypted = await secretCipher.decrypt({
      principalId: "scc-preflight", factorId: "scc-preflight",
      keyId: encrypted.keyId, ciphertext: encrypted.ciphertext
    });
    if (decrypted !== secret) throw new Error("TOTP encryption preflight mismatch");
    if (typeof mailTransport.verify === "function") {
      const mailReady = await mailTransport.verify();
      if (mailReady !== true) throw new Error("Transactional mail transport verification failed");
    }
    return Object.freeze({
      database: true, redis: true, keyVersions: keys.length,
      argon2id: true, totpEncryption: true,
      mailTransport: typeof mailTransport.verify === "function" ? "verified" : "injected"
    });
  }

  return Object.freeze({
    store, keyring, rateLimiter, passwordHasher, totp, secretCipher,
    identityRuntime, mfaService, mailer, humanAuthService,
    serviceIdentityService, csrfGuard, serviceBearerGuard,
    fetchHandler, nodeHandler, preflight
  });
}
