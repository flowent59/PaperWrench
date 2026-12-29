# Authentication and local accounts

All routes below live under `/api/v1/auth`. Requests and responses use JSON;
responses (including errors) are `Cache-Control: no-store`. Secrets never appear
in responses. State-changing browser requests must pass the existing origin guard.

| Method / path | Request | Result |
| --- | --- | --- |
| `GET /options` | None; public | `{ "accounts_available": true, "registration_open": true }`. Accounts need a configured master key. |
| `POST /register` | `{ "token": "…", "password": "…", "locale": "en" }` | Validates the Paperless token, obtains identity, creates the account or replaces its credentials, and creates a session. |
| `POST /login` | `{ "username": "alice", "password": "…" }` | Verifies the local password, decrypts and revalidates the saved token, then creates a session. |
| `GET /registration` | Session cookie | `{ "open": true, "can_change": false }`; `can_change` for a Paperless superuser. |
| `PUT /registration` | Session + CSRF; `{ "open": false }` | Opens or closes account creation for everyone. Paperless superusers only, else `403 AUTH_NOT_ADMIN`. |
| `GET /me` | Session cookie | Current session. |
| `PUT /credentials` | Session + CSRF; `{ "token": "…", "password": "…" }` | Validates a token for the same identity, replaces credentials, rotates the current session and invalidates other owner sessions. |
| `DELETE /credentials` | Session + CSRF | Removes saved credentials, invalidates all owner sessions and clears the cookie; `204`. Application data remains. |
| `POST /logout` | Session + CSRF | Destroys the current session; `204`. The account remains. |

Session responses contain `user_id`, `username`, `display_name`, `expires_at`,
`csrf_token` and `locale`. Cookies are opaque, HttpOnly and
SameSite=Strict, with Secure determined by the deployment setting/scheme.

The username is never accepted by `/register`; it comes from Paperless. New local
passwords require 12–1024 characters; tokens are bounded to 4096 characters.
`locale` remains optional (`en` by default) and preserves the existing preference.

Identity comes from the validated profile, or its authenticated UI-settings
fallback on Paperless versions whose profile omits it. The fallback requires
UI-settings view permission. Local owner keys remain stable through a separate
non-secret identity binding, retained even after saved credentials are deleted.

A valid Paperless token is sufficient recovery proof, so `/register` for an
existing identity replaces its saved token/password without asking for the old
local password. Username conflicts with another identity fail without adoption.
Password login also refuses changed usernames, instance URLs, tampered ciphertext,
missing keys, revoked tokens and identity mismatches. Supply a fresh valid token
to recover; if the upstream username changed, enrollment refreshes it.

While registration is closed, `/register` still replaces the credentials of an existing
account and still accepts a Paperless superuser. Anyone else receives
`403 AUTH_REGISTRATION_CLOSED`, and nothing is stored. See
[ADR-0033](decisions/0033-local-accounts-only.md).

A `400` from Paperless while reading the profile returns `502 PAPERLESS_BAD_REQUEST`:
its `PAPERLESS_ALLOWED_HOSTS` usually lacks the host of `PAPERLESS_URL`.

`AUTH_INVALID_CREDENTIALS` is the common `401` for unknown username, wrong
password, unrecoverable token or invalid upstream credential. Storage unavailable
returns `503 AUTH_STORAGE_UNAVAILABLE`. Unsupported identity or a conflicting
identity returns `409 AUTH_IDENTITY_UNSUPPORTED` / `AUTH_IDENTITY_CONFLICT`.
Ten login/replacement attempts per minute per direct peer are allowed; additional
attempts return `429 AUTH_RATE_LIMITED`. This is an in-process limit, reset on
restart, and proxied clients can share a bucket. It does not trust forwarded IPs.

Master key configuration and backup/recovery limits are documented in
[deployment.md](deployment.md#local-accounts).
