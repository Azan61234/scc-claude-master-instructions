# Phase 7.21 — Credential Rotation Readiness Gate

## Implemented

- Added a pure rotation-readiness evaluator on top of the Phase 7.19 usage inventory and Phase 7.20 retirement decision.
- Requires retiring key versions to be absent from the active issuance key-ID set.
- Requires zero live identity references for every retiring key.
- Requires an explicit external-consumer review attestation with a non-empty change/evidence reference.
- Returns immutable per-key decisions and explicit blockers; malformed inventories fail closed.

## Controlled rotation workflow

1. Provision a new version through the approved SCC secret manager. Do not overwrite the old secret value.
2. Add a distinct key ID and secret-name mapping; deploy the new mapping while retaining old mappings needed for verification/decryption.
3. Change the relevant active issuance/encryption configuration to the new key ID. Confirm new credentials/ciphertexts record the new key ID.
4. Verify old credentials remain verifiable/decryptable where required, and test rollback to the prior configuration without deleting old key material.
5. Inventory live references with `inspectKeyUsage`; evaluate them with the rotation-readiness helper.
6. Independently review every consumer outside the six Phase 7.19 identity classes. Record the approved change or evidence reference.
7. Retire old material only after the readiness decision is eligible, external consumers are confirmed clear, and the normal change approval is granted.
8. Remove old key mappings only after all old-version reads are no longer required and the rollback window has closed.

## Safety and operational boundaries

- The helper does not provision, rotate, delete or read secret-manager values.
- The external-consumer review is an operator attestation, not an automated discovery mechanism or cryptographic proof.
- A zero count in the identity inventory is not sufficient on its own: non-identity consumers may still depend on the key.
- Keep key IDs immutable and never reuse a retired ID for different key material.
- Do not log key values, raw credentials, token contents, TOTP seeds or secret-manager responses.
- Rotation cadence, alert thresholds, deployment-specific key mappings and rollback windows remain environment decisions and must be approved before production use.

## Verification

Unit tests cover successful readiness, active-issuance blocking, live-reference blocking, missing external evidence, malformed input and immutable output. This phase does not constitute production integration or authorize key retirement.
