# Phase 7.12 — SCC Transactional Email

## Implemented

- scc-transactional-mailer.mjs provides provider-neutral templates for project invitations, email verification and password reset.
- It accepts an injected sendMail transport, so SCC can use its approved SMTP/Nodemailer transport or internal mail gateway without coupling identity to an external identity provider.
- Sender and optional reply-to are explicit deployment configuration; no sender address, SMTP host, password or API key is hardcoded.
- Action URLs must use HTTPS (loopback HTTP is development-only). HTML values and URLs are escaped, plain-text alternatives are included, and link expiry is stated.
- Delivery errors propagate to the caller; password-reset and verification flows preserve generic user responses.
- The existing allowlisted secret-provider and SCC keyring modules remain the key-management boundary. Key IDs map to distinct allowlisted secret names; missing or malformed key material fails closed.

## Not configured

- No live SMTP host, sender address, transport credentials or delivery provider is configured in this repository.
- CI uses a fake transport only. No email is sent during tests.
- Production setup must verify sender-domain ownership, SPF, DKIM, DMARC, bounce/complaint handling, suppression lists, delivery monitoring and operational retry policy.
- Do not log complete action URLs or tokens. Avoid link-tracking/rewrite features for authentication emails.
