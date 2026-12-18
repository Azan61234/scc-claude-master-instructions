# Phase 7.5 — Unified guarded write execution

## Problem closed

Before this phase, `dispatchToolCall` consumed durable approval and then invoked `tool.execute` directly. That left the Phase 7 side-effect ledger, active worker fencing and provider idempotency adapter as a separate optional path. A write could therefore satisfy the approval check without being routed through the durable side-effect controls.

## Required production path

All registry write calls must use this order:

1. Resolve an allowlisted tool and validate its input schema.
2. Confirm the approval request binds the exact tool action and fixed target.
3. Require trusted server-side tenant/project/plan/task/worker context, a stable per-operation idempotency key and the current fencing token.
4. Claim the operation in the PostgreSQL side-effect ledger. The store verifies the active task lease and fencing token before acquiring the idempotency key.
5. Consume the durable approval for the exact payload hash and authenticated principal.
6. Only after approval consumption succeeds, call the provider adapter with the stable idempotency key and fencing context.
7. Complete the ledger only while the same task lease and fence remain active.

## Fail-closed behavior

- Missing side-effect store, untrusted execution context or adapter idempotency contract: reject before approval consumption or provider execution.
- Approval denial, expiry, payload mismatch or authorization error: call `abortBeforeExecution`. It changes the claim to `retryable` only when the same task/worker/fencing token still owns an active lease. A later attempt must obtain a fresh approval.
- If safe claim release cannot be proven, return an indeterminate/blocked result and require reconciliation. Do not call the provider.
- Provider errors or uncertain outcomes remain indeterminate. They are never automatically retried.
- A completed idempotent operation returns its saved replay result without another provider call or a second approval consumption; this is continuation of the already-authorized operation, not a new external write.
- Read tools remain allowlisted and do not require the write ledger.

## Preventing accidental bypass

The public registry `get(name)` method now returns immutable metadata without the executable adapter. `dispatchToolCall` resolves the private adapter through a module-private WeakMap. This prevents ordinary callers from obtaining a raw write adapter through public registry lookup.

The host application must still treat the registry and dispatch module as trusted server-side code. Do not separately export provider adapter functions or construct alternate routes that call them directly. This module-level boundary is not a substitute for deployment-level module access controls.

## Compatibility

The legacy in-memory approval verifier may still be enabled explicitly for local compatibility tests by setting `requireDurableApproval: false`. It cannot bypass the side-effect ledger, trusted execution context or downstream idempotency requirement. Production must keep the default durable approval requirement enabled.

## Verification

- Dispatch tests verify exact payload binding, active-context requirements, approval-before-provider ordering, one-time approval, completed-operation replay, no raw adapter exposure and denial without a ledger.
- Side-effect wrapper tests verify a denied pre-execution gate releases the claim without calling the provider, and fails closed if release cannot be proven.
- PostgreSQL integration coverage verifies the pre-execution release updates the operation to retryable under the exact active task/worker/fencing lease.
- Existing PostgreSQL 16 and Redis 7 integration tests remain mandatory in CI; CI configuration fails closed if required services are missing or unsafe.

## Boundaries

No new migration is required: migration 008 already defines the `retryable` side-effect state. No production database, identity provider, Stripe credential, external write or deployment is used. This phase closes the runtime dispatch gap; it does not implement SCC's actual identity provider, operator UI, notifications, secret manager, provider-specific business schemas or production SLO/DR controls.
