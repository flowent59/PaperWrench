# ADR-0033: Signing in always uses a local account

## Status

Accepted. Amends [ADR-0016](0016-per-user-ephemeral-sessions.md) and
[ADR-0019](0019-remembered-credentials.md): token-only sign-in no longer exists.

## Context

Two ways to sign in, with an option to remember the token, made the first screen hard
to understand. The operator also wants to decide when newcomers stop being welcome.

## Decision

The Paperless token is asked for once, to create the account. After that, only the
username and the local password open a session. The username still comes from Paperless.

The master key becomes required to sign in. Without it the server starts, logs a
warning, and the sign-in page explains what to set. `PAPERWRENCH_REMEMBER_TOKENS` is
removed: turning it off would now mean that nobody can sign in.

`PAPERWRENCH_ALLOW_REGISTRATION` opens or closes account creation. It belongs to the
operator, next to the other server settings: PaperWrench has no administrator role. A
valid token still gives an existing account back to its owner while creation is closed.

## Consequences

An account whose Paperless token cannot read its own identity (UI settings
permission) can no longer sign in at all. The refusal names the permission.

Every signed-in person now has an encrypted token on the server. Sessions remain in
memory and still end with a restart.

Creation is open by default, as before. A valid token of the configured Paperless is
required in any case. Changing the setting needs a container restart.

## Alternatives considered

A switch in the settings page, reserved to Paperless superusers: no restart, but it
gives one user a setting that applies to all, which nothing else in PaperWrench does.
