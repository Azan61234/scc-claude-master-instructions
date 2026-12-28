# Phase 7.20 — Fail-Closed Key Retirement Decision Gate

## Implemented

- Added a pure decision helper that evaluates the PostgreSQL identity store's `inspectKeyUsage` output.
- Aggregates all purpose counts for each requested key, including keys with no returned rows.
- Rejects malformed counts, duplicate key/purpose rows, duplicate key IDs and out-of-scope key IDs.
- Provides an assertion that blocks retirement whenever any live reference remains.
- Returns immutable decisions and never accesses or mutates a secret manager or keyring.

## Operator workflow

1. Deploy the replacement key alongside the old key and switch issuance to the replacement.
2. Call `inspectKeyUsage({ keyIds: [oldKeyId] })` on the PostgreSQL identity store.
3. Pass the complete result to `assertKeysRetirable({ keyIds: [oldKeyId], usage })`.
4. If the assertion fails, retain the old key and remediate every live reference. Re-run the inventory after remediation.
5. Only after a zero-reference decision, follow the approved secret-manager change process to retire the old key.
6. Independently inspect every non-identity consumer of the key; this guard covers only the six identity reference classes inventoried in Phase 7.19.

## Safety boundary

This is a fail-closed application decision helper, not automated key deletion, rotation scheduling, alerting or secret-manager integration. It cannot prove that external consumers have stopped using a key. Production retirement still requires an approved change and external dependency inventory.

## Verification

Unit tests cover aggregation, zero-use keys, blocked retirement, malformed results, duplicate rows and out-of-scope references. Full repository CI remains the merge gate.
