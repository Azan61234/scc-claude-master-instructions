# Phase 7.19 — Credential Rotation and Key Retirement Safety

## Implemented

- Added inspectKeyUsage({ keyIds, now }) to the PostgreSQL identity store.
- Reports live reference counts by key version and purpose for human sessions, password-reset tokens, email-verification tokens, MFA recovery codes, service credentials and active MFA encryption factors.
- Excludes revoked, consumed, expired and disabled records where those lifecycle fields apply.
- Validates a bounded list of 1–32 unique key IDs and returns counts only; no credential, token hash, ciphertext or principal identifiers are exposed.
- Added repository tests covering all six key-reference classes and invalid key lists.

## Safe key rotation procedure

1. Provision a new random key in the approved secret manager under a new allowlisted secret name and key ID.
2. Deploy the new key alongside the previous version; keep the old key available for verification/decryption.
3. Switch issuance to the new key ID. New service credentials can be rotated through the existing atomic rotateCredential flow, which creates the replacement and revokes the previous credential in one PostgreSQL transaction.
4. Run inspectKeyUsage for the old key ID. Do not retire it while any live reference remains.
5. Allow expiring one-time credentials to expire or revoke/replace remaining credentials. For active MFA factors, re-encrypt with the new encryption key before retirement.
6. Re-run the inventory and require zero live references for every purpose, then remove the old key mapping and revoke the old secret in the secret manager under an approved change record.

## Security boundaries

- The inventory is an operational preflight, not an automated secret-manager rotation job.
- A zero count is valid only for the six identity tables covered by this query; callers must also inspect any other application/service that uses the same key ID.
- This phase does not provision secrets, mutate production key mappings, or revoke keys.
- Human session-token periodic rotation, automated key rotation/alerting, secret-manager integration and production rotation drills remain separate gates.

## Verification

- Unit tests assert that all six identity reference classes are queried and that returned rows contain only key ID, purpose and active count.
- The full PostgreSQL/Redis CI suite remains the required merge gate.
