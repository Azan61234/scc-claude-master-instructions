# Phase 7.13 — SCC Node HTTP Adapter

## Implemented

- scc-node-http-adapter.mjs bridges Node's built-in http.Server request/response objects to the Fetch-compatible SCC identity handler.
- The public origin is explicit and must be HTTPS; loopback HTTP is development-only. Absolute-form requests targeting another origin are rejected.
- Hop-by-hop and Host headers are stripped before constructing the Fetch Request.
- Any client-supplied x-scc-trusted-client-ip header is removed. The adapter injects a replacement only after the configured trusted getClientIp callback returns a valid IP address.
- getSccTrustedClientIp reads only the internal metadata header for use by the Fetch auth handler.
- Fetch Response status, headers and streaming body are passed back to Node without buffering the full response.
- Adapter errors return generic no-store responses; the optional error callback receives only the error class/name, never request headers, body or credential material.

## Deployment contract

- Mount the adapter on the existing SCC Node HTTPS server. This module does not create a listener, bind a port or configure TLS.
- getClientIp must trust the direct socket or parse forwarding headers only from explicitly allowlisted reverse-proxy CIDRs.
- Pass getSccTrustedClientIp as the Fetch handler's getClientIp callback when using this adapter.
- Do not expose the internal x-scc-trusted-client-ip header through another ingress path.

The adapter is integration-tested against a local Node HTTP server. No live SCC server is configured or started by CI.
