# ADR-0002: PID as the single permanent identity key

- Status: Accepted
- Date: 2026-12-17

## Context

Accounts could be duplicated across login providers and chains unless one
identity key is authoritative. The product promises a portable gaming identity
across Peridot apps, and email/provider credentials can change.

## Decision

- The identity is the user-chosen PID, `<handle>@pid` (e.g. `ifal@pid`), stored
  lowercase and unique. It never changes, is never reused, and cannot be
  reassigned.
- Credentials key on `(provider, providerUserId)`; email uniqueness is enforced
  across credentials.
- Wallet ownership rows reference `pid` directly (no account-hub table). One
  identity has one personal wallet.
- `pid` is the namespace prefix for ecosystem identifiers (`pid_access`,
  `pid_refresh`, `pidapp_`, `pidsk_`, `PID_*` env).

## Consequences

- Deletion is soft and preserves the PID reservation.
- Cross-stack and client caches scope by verified PID; identity data cannot be
  served under another PID.
- Database invariants live in [DATABASE.md](../DATABASE.md).
