# Phase 7.3 — Provider-specific idempotency adapters

## Delivered: Stripe API v1 write adapter

`createStripeApiV1WriteAdapter` provides a concrete, opt-in adapter for a fixed Stripe API v1 POST endpoint.

- The host is fixed to `https://api.stripe.com/v1`; callers cannot supply a URL or hostname.
- The endpoint is a fixed path selected when constructing the adapter.
- `STRIPE_SECRET_KEY` is obtained only from the injected allowlisted secret provider.
- Every request includes the stable `Idempotency-Key` header and uses URL-encoded Stripe parameters.
- The adapter performs no automatic HTTP retries. Network errors and all non-success responses are conservatively quarantined by the existing side-effect wrapper for operator reconciliation.
- Only a bounded provider object reference, object/status and request ID are returned. Provider error bodies and secrets are not logged or stored.
- Input schema is exposed for registration in SCC's existing allowlisted tool registry.

## Provider retention is part of correctness

Stripe API v1 saves the first status/body after endpoint execution begins, including 500 responses. Stripe may remove idempotency keys once they are at least 24 hours old. Reusing a pruned key can create a new operation.

The adapter declares a conservative 23-hour retention window. The PostgreSQL side-effect store accepts the tool's maximum key age and checks the original operation `created_at` before reclaiming a reconciled retryable row. An expired key returns `provider_key_expired` without changing the row to `started` and without making a provider call. The operator must initiate a new business operation with a fresh key and new approval after confirming the prior operation did not occur; an old key is never silently recycled.

## Fencing and limitations

Stripe does not consume SCC's task fencing token. The adapter declares `supportsFencing: false`. SCC still verifies the active lease and fence in PostgreSQL before acquiring the operation. Stripe's idempotency key is the provider-side duplicate barrier. This is local fencing plus remote idempotency, not provider-enforced fencing.

The adapter is deliberately not wired to a live Stripe account. No credentials, payments, network calls or production configuration are used by CI. Each configured endpoint still needs a narrow input schema, exact approval target, provider reconciliation procedure and business-level tests. This phase does not claim universal Stripe safety, exactly-once execution, or production readiness.

## Verification

- Unit tests inject a fake `fetch` and verify fixed host/path, POST, idempotency header, form encoding, safe response handling, no internal retries and invalid-input rejection.
- Wrapper tests verify provider retention policy reaches the durable ledger.
- PostgreSQL integration tests prove an expired 25-hour-old key is refused under the non-owner runtime role before it can be reclaimed for another external call.
- CI uses disposable PostgreSQL/Redis services and no live provider credentials.

Primary provider contract: [Stripe — Idempotent requests](https://docs.stripe.com/api/idempotent_requests).
