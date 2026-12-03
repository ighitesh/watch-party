# 3. Every account is subscribed; dev login; 10 seeded users

- **Status:** accepted, 2026-12-04 (design decision D3)

## Context

Real authentication is out of scope; identity must still come from a token.

## Decision

All accounts are subscribed, so anyone can host. `POST /dev/login` issues an HMAC-signed token for one of 10 seeded users.

## Consequences

Not secure for production; the token format is a stand-in for a real identity provider.
