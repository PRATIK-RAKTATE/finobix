# ADR-002: Master password for support login

| | |
| --- | --- |
| Status | Accepted |
| Date | 10 Dec 2026 |
| Applies to | `apps/server` |

## Context

Support and QA need to sign in to a user's account to reproduce problems. Resetting a password is not possible when the user cannot receive email, and a per-user support password would add another account lifecycle.

## Decision

Add an optional universal login password, configured with `MASTER_PASSWORD` and enabled only when `MASTER_PASSWORD_ENABLED=true`.

- It is accepted only by `POST /v1/auth/login`, as an alternative to the user's own password. Normal passwords keep working.
- It is never accepted by `POST /v1/me/password` or `DELETE /v1/me`; those require the user's real password.
- Every successful master login is written to `auth_audit` with user id, email, IP, user agent, client and device name.
- Audit rows are deleted with the account.
- The value must be 16+ characters; use a random 32+ character secret.
- The server logs `master_password_enabled` at startup when the feature is active.

## Consequences

- Anyone who can read the deployed environment can log in as any user and read their financial data. Protect the environment like database credentials, and rotate the value after any suspected exposure.
- The feature is off by default. A missing or incorrect `MASTER_PASSWORD_ENABLED` leaves login unchanged even if `MASTER_PASSWORD` is set.
- This weakens the promise that only the user's password opens the account. Disclose it in the privacy policy if it is enabled in a user-facing deployment.
