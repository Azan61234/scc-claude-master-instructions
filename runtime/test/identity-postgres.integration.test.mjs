import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { getIntegrationTestConfig } from "./integration-test-config.mjs";
import { createPostgresIdentityStore } from "../src/postgres-identity-store.mjs";
import { createMfaService } from "../src/mfa-service.mjs";
import { createTotpProvider } from "../src/totp-provider.mjs";
import { createTotpSecretCipher } from "../src/totp-secret-cipher.mjs";
import { createOpaqueToken } from "../src/opaque-token.mjs";

const config = getIntegrationTestConfig();

test("SCC identity schema enforces tenant RLS and append-only security audit", {
  skip: !config && "Local unit-test run: set SCC_PG_ADMIN_URL and SCC_PG_APP_URL to opt into disposable PostgreSQL integration tests"
}, async () => {
  const { Pool } = await import("pg");
  const admin = new Pool({ connectionString: config.pgAdminUrl });
  const app = new Pool({ connectionString: config.pgAppUrl });
  try {
    const database = await admin.query("SELECT current_database() AS name");
    assert.equal(database.rows[0].name, "scc_test", "identity integration tests require disposable scc_test");

    const here = dirname(fileURLToPath(import.meta.url));
    const migration = await readFile(resolve(here, "../migrations/010_scc_identity_core.sql"), "utf8");
    const challengeMigration = await readFile(resolve(here, "../migrations/011_scc_auth_challenges.sql"), "utf8");
    await admin.query(migration);
    await admin.query(challengeMigration);

    await admin.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scc_runtime_test') THEN
        CREATE ROLE scc_runtime_test LOGIN PASSWORD 'scc_runtime_test' NOSUPERUSER NOBYPASSRLS;
      END IF;
    END $$`);
    await admin.query("ALTER ROLE scc_runtime_test PASSWORD 'scc_runtime_test' NOSUPERUSER NOBYPASSRLS");
    await admin.query("GRANT USAGE ON SCHEMA public TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_projects, scc_tenant_memberships TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_principals TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT ON scc_human_users TO scc_runtime_test");
    await admin.query("GRANT UPDATE ON scc_human_users TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_email_verification_tokens, scc_password_reset_tokens TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_auth_challenges TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_service_identities, scc_service_credentials TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_auth_sessions TO scc_runtime_test");
    await admin.query("GRANT SELECT ON scc_role_permissions, scc_tenants TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_mfa_factors, scc_mfa_recovery_codes TO scc_runtime_test");
    await admin.query("GRANT SELECT, INSERT, UPDATE ON scc_security_audit_events TO scc_runtime_test");

    const role = await app.query("SELECT current_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user");
    assert.equal(role.rows[0]?.current_user, "scc_runtime_test");
    assert.equal(role.rows[0]?.rolsuper, false);
    assert.equal(role.rows[0]?.rolbypassrls, false);

    const suffix = randomUUID();
    const principal = "human-" + suffix;
    const tenantA = "tenant-a-" + suffix;
    const tenantB = "tenant-b-" + suffix;
    const projectA = "project-a-" + suffix;
    const projectB = "project-b-" + suffix;
    const roleId = "member-" + suffix;

    await admin.query("INSERT INTO scc_principals (principal_id, principal_type) VALUES ($1, 'human')", [principal]);
    await admin.query(
      "INSERT INTO scc_human_users (principal_id, email_normalized, password_hash) VALUES ($1, $2, $3)",
      [principal, "user-" + suffix + "@example.test", "$argon2id$test-placeholder-hash"]
    );
    for (const tenant of [tenantA, tenantB]) {
      await admin.query("INSERT INTO scc_tenants (tenant_id, display_name) VALUES ($1, $1)", [tenant]);
    }
    await admin.query(
      "INSERT INTO scc_projects (tenant_id, project_id, display_name) VALUES ($1, $2, $2), ($3, $4, $4)",
      [tenantA, projectA, tenantB, projectB]
    );
    await admin.query("INSERT INTO scc_roles (role_id, role_name) VALUES ($1, $2)", [roleId, roleId]);
    await admin.query(
      "INSERT INTO scc_tenant_memberships (tenant_id, project_id, principal_id, role_id) VALUES ($1, $2, $3, $4), ($5, $6, $3, $4)",
      [tenantA, projectA, principal, roleId, tenantB, projectB]
    );

    await app.query("BEGIN");
    await app.query(
      "SELECT set_config('scc.tenant_id', $1, true), set_config('scc.project_id', $2, true)",
      [tenantA, projectA]
    );
    const memberships = await app.query(
      "SELECT tenant_id, project_id FROM scc_tenant_memberships WHERE principal_id = $1",
      [principal]
    );
    assert.deepEqual(memberships.rows, [{ tenant_id: tenantA, project_id: projectA }]);
    const projects = await app.query("SELECT tenant_id, project_id FROM scc_projects");
    assert.deepEqual(projects.rows, [{ tenant_id: tenantA, project_id: projectA }]);
    await app.query(
      "INSERT INTO scc_security_audit_events (event_id, actor_principal_id, tenant_id, project_id, event_type, outcome) VALUES ($1, $2, $3, $4, 'login', 'success')",
      ["event-" + suffix, principal, tenantA, projectA]
    );
    await app.query("COMMIT");

    // Exercise the repository against real PostgreSQL: principal creation,
    // opaque session lifecycle and live permission resolution all use SCC tables.
    const identityStore = createPostgresIdentityStore({ pool: app });
    const repositoryPrincipal = "repository-human-" + suffix;
    await identityStore.createHumanIdentity({
      principalId: repositoryPrincipal,
      email: "repository-" + suffix + "@example.test",
      passwordHash: "$argon2id$integration-placeholder-hash"
    });
    await admin.query(
      "INSERT INTO scc_tenant_memberships (tenant_id, project_id, principal_id, role_id) VALUES ($1, $2, $3, $4)",
      [tenantA, projectA, repositoryPrincipal, roleId]
    );
    const permissionId = "identity:read-" + suffix;
    await admin.query(
      "INSERT INTO scc_permissions (permission_id) VALUES ($1), ('identity:manage'), ('identity:invite'), ('memory:read'), ('memory:write')",
      [permissionId]
    );
    await admin.query(
      "INSERT INTO scc_role_permissions (role_id, permission_id) VALUES ($1, $2), ($1, 'identity:manage'), ($1, 'identity:invite'), ($1, 'memory:read'), ($1, 'memory:write')",
      [roleId, permissionId]
    );

    // Service identities are project-bound; credential scopes must be a
    // subset of the creating human administrator's live project permissions.
    const servicePrincipal = "service-" + suffix;
    const serviceIdentity = await identityStore.createServiceIdentity({
      principalId: servicePrincipal, tenantId: tenantA, projectId: projectA,
      displayName: "Scoped memory worker", createdBy: repositoryPrincipal
    });
    assert.equal(serviceIdentity.projectId, projectA);
    assert.equal(await identityStore.createServiceIdentity({
      principalId: "unauthorized-service-" + suffix, tenantId: tenantB,
      projectId: projectB, displayName: "Out-of-scope worker", createdBy: repositoryPrincipal
    }), null, "service identity creation must be bound to creator's exact project membership");
    const serviceKeyring = {
      async getKey(keyId) {
        if (keyId === "service-v1") return Buffer.alloc(32, 12);
        throw new Error("unknown service key");
      }
    };
    const firstCredential = await createOpaqueToken({
      keyId: "service-v1", keyring: serviceKeyring
    });
    const credentialExpiry = new Date(Date.now() + 60 * 60 * 1000);
    const outOfScopeCredential = await createOpaqueToken({
      keyId: "service-v1", keyring: serviceKeyring
    });
    assert.equal(await identityStore.createServiceCredential({
      credentialHash: outOfScopeCredential.digest, keyId: outOfScopeCredential.keyId,
      principalId: servicePrincipal, createdBy: repositoryPrincipal,
      scopes: ["ungranted:scope"], expiresAt: credentialExpiry
    }), null, "service scopes cannot exceed the human administrator's project permissions");
    await assert.rejects(identityStore.createServiceCredential({
      credentialHash: outOfScopeCredential.digest, keyId: outOfScopeCredential.keyId,
      principalId: servicePrincipal, createdBy: repositoryPrincipal,
      scopes: ["identity:manage"], expiresAt: credentialExpiry
    }), /prohibited service scope/);
    await assert.rejects(identityStore.createServiceCredential({
      credentialHash: outOfScopeCredential.digest, keyId: outOfScopeCredential.keyId,
      principalId: servicePrincipal, createdBy: repositoryPrincipal,
      scopes: ["identity:invite"], expiresAt: credentialExpiry
    }), /prohibited service scope/);
    assert.ok(await identityStore.createServiceCredential({
      credentialHash: firstCredential.digest, keyId: firstCredential.keyId,
      principalId: servicePrincipal, createdBy: repositoryPrincipal,
      scopes: ["memory:read"], expiresAt: credentialExpiry
    }));
    assert.equal((await identityStore.findActiveServiceCredential({
      credentialHash: firstCredential.digest, keyId: firstCredential.keyId
    })).projectId, projectA);
    assert.equal(await identityStore.touchServiceCredential({
      credentialHash: firstCredential.digest, keyId: firstCredential.keyId
    }), true);

    const rotatedCredential = await createOpaqueToken({
      keyId: "service-v1", keyring: serviceKeyring
    });
    assert.ok(await identityStore.createServiceCredential({
      credentialHash: rotatedCredential.digest, keyId: rotatedCredential.keyId,
      principalId: servicePrincipal, createdBy: repositoryPrincipal,
      scopes: ["memory:read", "memory:write"], expiresAt: credentialExpiry,
      rotatedFrom: firstCredential.digest
    }));
    assert.equal(await identityStore.findActiveServiceCredential({
      credentialHash: firstCredential.digest, keyId: firstCredential.keyId
    }), null, "credential rotation must revoke the previous credential");
    assert.ok(await identityStore.findActiveServiceCredential({
      credentialHash: rotatedCredential.digest, keyId: rotatedCredential.keyId
    }));
    assert.equal(await identityStore.revokeServiceCredential({
      credentialHash: rotatedCredential.digest, keyId: rotatedCredential.keyId,
      revokedBy: repositoryPrincipal
    }), true);
    assert.equal(await identityStore.findActiveServiceCredential({
      credentialHash: rotatedCredential.digest, keyId: rotatedCredential.keyId
    }), null);

    const finalCredential = await createOpaqueToken({
      keyId: "service-v1", keyring: serviceKeyring
    });
    assert.ok(await identityStore.createServiceCredential({
      credentialHash: finalCredential.digest, keyId: finalCredential.keyId,
      principalId: servicePrincipal, createdBy: repositoryPrincipal,
      scopes: ["memory:read"], expiresAt: credentialExpiry
    }));
    assert.equal(await identityStore.disableServiceIdentity({
      principalId: servicePrincipal, disabledBy: repositoryPrincipal
    }), true);
    assert.equal(await identityStore.findActiveServiceCredential({
      credentialHash: finalCredential.digest, keyId: finalCredential.keyId
    }), null);

    // Verify email and password setup/reset tokens are single-use, expire,
    // and revoke sessions atomically when a password changes.
    const accountPrincipal = "account-human-" + suffix;
    await identityStore.createHumanIdentity({
      principalId: accountPrincipal,
      email: "account-" + suffix + "@example.test",
      passwordHash: null
    });
    const accountKeyring = {
      async getKey(keyId) {
        if (["verify-v1", "reset-v1", "setup-v1", "challenge-v1"].includes(keyId)) return Buffer.alloc(32, 11);
        throw new Error("unknown account token key");
      }
    };
    const verification = await createOpaqueToken({
      keyId: "verify-v1", keyring: accountKeyring
    });
    assert.equal(await identityStore.createEmailVerificationToken({
      tokenHash: verification.digest, keyId: verification.keyId,
      principalId: accountPrincipal, expiresAt: new Date(Date.now() + 60_000)
    }), true);
    assert.equal(await identityStore.consumeEmailVerificationToken({
      tokenHash: verification.digest, keyId: verification.keyId
    }), true);
    assert.equal(await identityStore.consumeEmailVerificationToken({
      tokenHash: verification.digest, keyId: verification.keyId
    }), false);

    const setup = await createOpaqueToken({ keyId: "setup-v1", keyring: accountKeyring });
    assert.equal(await identityStore.createPasswordSetupToken({
      tokenHash: setup.digest, keyId: setup.keyId,
      principalId: accountPrincipal, expiresAt: new Date(Date.now() + 60_000)
    }), true);
    const accountSessionHash = "d".repeat(64);
    await identityStore.createSession({
      sessionHash: accountSessionHash, keyId: "test-session-key-v1",
      principalId: accountPrincipal, expiresAt: new Date(Date.now() + 60_000)
    });
    assert.equal(await identityStore.consumePasswordResetToken({
      tokenHash: setup.digest, keyId: setup.keyId,
      passwordHash: "$argon2id$integration-password-setup-hash"
    }), true);
    assert.equal(await identityStore.consumePasswordResetToken({
      tokenHash: setup.digest, keyId: setup.keyId,
      passwordHash: "$argon2id$integration-password-setup-hash"
    }), false);
    assert.equal(await identityStore.findActiveSession({
      sessionHash: accountSessionHash, keyId: "test-session-key-v1"
    }), null, "password setup must revoke existing sessions");

    const reset = await createOpaqueToken({ keyId: "reset-v1", keyring: accountKeyring });
    assert.equal(await identityStore.createPasswordResetToken({
      tokenHash: reset.digest, keyId: reset.keyId,
      principalId: accountPrincipal, expiresAt: new Date(Date.now() + 60_000)
    }), true);
    assert.equal(await identityStore.consumePasswordResetToken({
      tokenHash: reset.digest, keyId: reset.keyId,
      passwordHash: "$argon2id$integration-password-reset-hash"
    }), true);

    const sessionHash = "b".repeat(64);
    const createdSession = await identityStore.createSession({
      sessionHash, keyId: "test-session-key-v1", principalId: repositoryPrincipal,
      expiresAt: new Date(Date.now() + 60_000)
    });
    assert.equal(createdSession.principalId, repositoryPrincipal);
    assert.equal((await identityStore.findActiveSession({
      sessionHash, keyId: "test-session-key-v1"
    })).principalId, repositoryPrincipal);
    assert.equal(await identityStore.touchSession({
      sessionHash, keyId: "test-session-key-v1"
    }), true);
    const invitedHumanId = "invited-human-" + suffix;
    const invitedHuman = await identityStore.createInvitedHuman({
      principalId: invitedHumanId,
      email: "invited-" + suffix + "@example.test",
      tenantId: tenantA, projectId: projectA, roleId,
      createdBy: repositoryPrincipal
    });
    assert.equal(invitedHuman.principalId, invitedHumanId);
    assert.equal((await identityStore.findHumanByPrincipalId({
      principalId: invitedHumanId
    })).email, invitedHuman.email);
    const resentHuman = await identityStore.createInvitedHuman({
      principalId: "invited-human-retry-" + suffix,
      email: invitedHuman.email,
      tenantId: tenantA, projectId: projectA, roleId,
      createdBy: repositoryPrincipal
    });
    assert.equal(resentHuman.principalId, invitedHumanId);
    assert.equal(resentHuman.reused, true);
    assert.equal(resentHuman.emailVerified, false);

    assert.equal(await identityStore.createInvitedHuman({
      principalId: "unauthorized-invite-" + suffix,
      email: "unauthorized-" + suffix + "@example.test",
      tenantId: tenantB, projectId: projectB, roleId,
      createdBy: repositoryPrincipal
    }), null, "invitation must be limited to the creator's exact project");

    const liveMembership = await identityStore.resolveMembership({
      subject: repositoryPrincipal, tenantId: tenantA, projectId: projectA
    });
    assert.equal(liveMembership.active, true);
    assert.deepEqual([...liveMembership.permissions].sort(), [
      permissionId, "identity:manage", "identity:invite", "memory:read", "memory:write"
    ].sort());
    await identityStore.recordSecurityEvent({
      eventId: "repository-event-" + suffix,
      actorPrincipalId: repositoryPrincipal, tenantId: tenantA, projectId: projectA,
      eventType: "identity.session.created", outcome: "success"
    });

    const factorId = "totp-" + suffix;
    assert.equal(await identityStore.createTotpFactor({
      factorId, principalId: repositoryPrincipal,
      secretCiphertext: Buffer.alloc(32, 6), encryptionKeyId: "mfa-v1"
    }), true);
    const pendingFactor = await identityStore.findTotpFactor({
      principalId: repositoryPrincipal, factorId
    });
    assert.equal(pendingFactor.verifiedAt, null);
    assert.equal(await identityStore.activateTotpFactor({
      principalId: repositoryPrincipal, factorId, timeStep: 100
    }), true);
    assert.equal(await identityStore.consumeTotpStep({
      principalId: repositoryPrincipal, factorId, timeStep: 100
    }), false, "the same TOTP step must not be accepted twice");
    assert.equal(await identityStore.consumeTotpStep({
      principalId: repositoryPrincipal, factorId, timeStep: 101
    }), true);

    const recoveryCodes = Array.from({ length: 8 }, (_, index) => ({
      codeHash: (index + 1).toString(16).padStart(64, "0"),
      keyId: "recovery-v1"
    }));
    assert.equal(await identityStore.replaceRecoveryCodes({
      principalId: repositoryPrincipal, codes: recoveryCodes
    }), true);
    assert.equal(await identityStore.consumeRecoveryCode({
      principalId: repositoryPrincipal, codeHash: recoveryCodes[0].codeHash,
      keyId: recoveryCodes[0].keyId
    }), true);
    assert.equal(await identityStore.consumeRecoveryCode({
      principalId: repositoryPrincipal, codeHash: recoveryCodes[0].codeHash,
      keyId: recoveryCodes[0].keyId
    }), false, "recovery codes must be single-use");
    assert.equal(await identityStore.setMfaRequiredForProject({
      principalId: repositoryPrincipal, required: false,
      updatedBy: repositoryPrincipal, tenantId: tenantA, projectId: projectA
    }), true);
    assert.equal(await identityStore.disableTotpFactor({
      principalId: repositoryPrincipal, factorId
    }), true);
    assert.equal(await identityStore.findTotpFactor({
      principalId: repositoryPrincipal, factorId
    }), null);

    assert.equal(await identityStore.revokeSession({
      sessionHash, keyId: "test-session-key-v1"
    }), false, "disabling the factor already revoked all sessions in the same transaction");
    assert.equal(await identityStore.findActiveSession({
      sessionHash, keyId: "test-session-key-v1"
    }), null);

    const mfaSessionHash = "c".repeat(64);
    await identityStore.createSession({
      sessionHash: mfaSessionHash, keyId: "test-session-key-v1",
      principalId: repositoryPrincipal, expiresAt: new Date(Date.now() + 60_000)
    });

    // Exercise full MFA enrollment, replay rejection and recovery-code
    // consumption against the real PostgreSQL store and pinned otplib provider.
    const otplib = await import("otplib");
    const nodeCrypto = await import("@otplib/plugin-crypto-node");
    const totpProvider = createTotpProvider({ totp: otplib, crypto: nodeCrypto.crypto });
    const mfaKeyring = {
      async getKey(keyId) {
        if (keyId === "mfa-v1") return Buffer.alloc(32, 4);
        if (keyId === "recovery-v1") return Buffer.alloc(32, 5);
        throw new Error("unknown test key");
      }
    };
    let mfaNow = Math.floor(Date.now() / 30_000) * 30_000;
    const mfaService = createMfaService({
      store: identityStore,
      totp: totpProvider,
      secretCipher: createTotpSecretCipher({ keyring: mfaKeyring, activeKeyId: "mfa-v1" }),
      recoveryKeyring: mfaKeyring,
      recoveryKeyId: "recovery-v1",
      rateLimiter: { async consume() { return { allowed: true }; } },
      authorize: async ({ principalId, action, authContext }) => {
        if (authContext?.type === "scc_mfa_login_challenge") {
          if (!["mfa:verify", "mfa:recovery:use"].includes(action)) return false;
          const active = await identityStore.findActiveAuthChallenge({
            challengeHash: authContext.challengeHash,
            keyId: authContext.keyId,
            now: new Date(mfaNow)
          });
          return active?.principalId === principalId;
        }
        return authContext?.subject === principalId;
      },
      requireRecentAuthentication: async ({ principalId, authContext }) =>
        authContext?.subject === principalId && authContext.recentPasswordAuthentication === true,
      now: () => mfaNow
    });
    const enrollment = await mfaService.beginTotpEnrollment({
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true },
      email: "repository-" + suffix + "@example.test"
    });
    const provisionedSecret = new URL(enrollment.uri).searchParams.get("secret");
    const firstCode = await totpProvider.generateCode({
      secret: provisionedSecret, epoch: Math.floor(mfaNow / 1000)
    });
    assert.equal(await mfaService.confirmTotpEnrollment({
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true }, factorId: enrollment.factorId, token: firstCode
    }), true);
    mfaNow += 30_000;
    const secondCode = await totpProvider.generateCode({
      secret: provisionedSecret, epoch: Math.floor(mfaNow / 1000)
    });
    assert.equal(await mfaService.verifyTotp({
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true }, factorId: enrollment.factorId, token: secondCode
    }), true);
    assert.equal(await mfaService.verifyTotp({
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true }, factorId: enrollment.factorId, token: secondCode
    }), false, "a TOTP step may only be consumed once");
    assert.equal(await identityStore.setMfaRequiredForProject({
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true }, required: true,
      updatedBy: repositoryPrincipal, tenantId: tenantA, projectId: projectA
    }), true);
    const loginChallenge = await createOpaqueToken({
      keyId: "challenge-v1", keyring: accountKeyring
    });
    assert.equal(await identityStore.createAuthChallenge({
      challengeHash: loginChallenge.digest, keyId: loginChallenge.keyId,
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true }, expiresAt: new Date(Date.now() + 60_000)
    }), true);
    assert.deepEqual(await identityStore.findActiveAuthChallenge({
      challengeHash: loginChallenge.digest, keyId: loginChallenge.keyId
    }), { principalId: repositoryPrincipal });
    mfaNow += 30_000;
    const challengeCode = await totpProvider.generateCode({
      secret: provisionedSecret, epoch: Math.floor(mfaNow / 1000)
    });
    assert.equal(await mfaService.verifyTotp({
      principalId: repositoryPrincipal,
      factorId: enrollment.factorId,
      token: challengeCode,
      authContext: {
        type: "scc_mfa_login_challenge",
        challengeHash: loginChallenge.digest,
        keyId: loginChallenge.keyId
      }
    }), true, "verified login challenge must authorize only its own second factor");
    const consumedChallenge = await identityStore.consumeAuthChallenge({
      challengeHash: loginChallenge.digest, keyId: loginChallenge.keyId
    });
    assert.equal(consumedChallenge?.principalId, repositoryPrincipal);
    assert.equal(await identityStore.consumeAuthChallenge({
      challengeHash: loginChallenge.digest, keyId: loginChallenge.keyId
    }), null, "MFA login challenge must be single-use");
    assert.equal(await identityStore.disableTotpFactor({
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true }, factorId: enrollment.factorId
    }), false, "mandatory MFA cannot be disabled by the ordinary user flow");
    assert.equal(await identityStore.setMfaRequired({
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true }, required: false
    }), true);

    const recovery = await mfaService.generateRecoveryCodes({
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true }, factorId: enrollment.factorId, count: 8
    });
    assert.equal(recovery.length, 8);
    assert.equal(await mfaService.consumeRecoveryCode({
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true }, code: recovery[0]
    }), true);
    assert.equal(await mfaService.consumeRecoveryCode({
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true }, code: recovery[0]
    }), false);
    assert.equal(await mfaService.disableTotpFactor({
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true }, factorId: enrollment.factorId
    }), true);
    assert.equal(await identityStore.findActiveSession({
      sessionHash: mfaSessionHash, keyId: "test-session-key-v1"
    }), null, "disabling MFA must revoke all existing sessions atomically");
    assert.equal(await mfaService.verifyTotp({
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true }, factorId: enrollment.factorId, token: secondCode
    }), false);
    assert.equal(await mfaService.consumeRecoveryCode({
      principalId: repositoryPrincipal, authContext: { subject: repositoryPrincipal, recentPasswordAuthentication: true }, code: recovery[1]
    }), false, "disabling MFA revokes remaining recovery codes");

    await assert.rejects(
      app.query("UPDATE scc_security_audit_events SET outcome = 'failure' WHERE event_id = $1", ["event-" + suffix]),
      /append-only/
    );

    await app.query("BEGIN");
    await app.query(
      "SELECT set_config('scc.tenant_id', $1, true), set_config('scc.project_id', $2, true)",
      [tenantB, projectB]
    );
    const isolated = await app.query(
      "SELECT tenant_id, project_id FROM scc_tenant_memberships WHERE principal_id = $1",
      [principal]
    );
    assert.deepEqual(isolated.rows, [{ tenant_id: tenantB, project_id: projectB }]);
    await app.query("COMMIT");

    const constraints = await admin.query(`
      SELECT table_name, column_name
        FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (table_name, column_name) IN (
           ('scc_auth_sessions', 'session_hash'),
           ('scc_auth_sessions', 'key_id'),
           ('scc_mfa_factors', 'secret_ciphertext'),
           ('scc_mfa_factors', 'encryption_key_id'),
           ('scc_mfa_factors', 'last_totp_step'),
           ('scc_mfa_recovery_codes', 'key_id'),
           ('scc_service_credentials', 'credential_hash'),
           ('scc_service_credentials', 'expires_at')
         )`);
    assert.equal(constraints.rows.length, 8, "session, MFA replay/encryption and service credential fields must exist");
  } finally {
    await app.end();
    await admin.end();
  }
});
