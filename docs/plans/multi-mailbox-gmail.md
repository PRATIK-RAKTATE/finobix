# Plan: connecting more than one Gmail mailbox

Status: proposed, 8 Dec 2026. The web Mails tab (`apps/web/src/pages/MailsPage.tsx`) is already built against today's API. Nothing below is implemented yet.

## What works today, with no backend change

The server already supports several mailboxes per user:

- `email_accounts` has a unique index on `{ userId, email }`. A second Google account becomes a second row.
- The OAuth callback upserts by `{ userId, email }`. Connecting a new address adds a row. Connecting the same address again refreshes its tokens.
- The 2-minute worker syncs every connected row on its own, with a separate cursor, failed-id list and lease for each.
- Email `sourceRef` is `accountId:gmailMessageId`, so the same message seen in two mailboxes is not merged by mistake, and a spend seen in both is caught as a `duplicate`.
- ITR already picks one mailbox (`itrPrimary`) when there are several.

**How a user connects a second mailbox now:** open Mails (or Settings) and click **Connect another Gmail**. On Google's screen, choose the other account, or "Use another account". Then approve read-only access.

There are two catches:

1. **Google may skip the account chooser.** `buildAuthUrl` sends `prompt=consent` only. If the browser is signed in to a single Google account, Google goes straight to the consent screen for that account. The same mailbox gets re-connected, and the list looks unchanged. Workaround: sign in to the second account at accounts.google.com first, or use a private window.
2. **The OAuth app is in testing mode.** While the Google Cloud OAuth consent screen is in testing mode, only the listed test users can connect. Add each extra address under *Google Cloud Console → APIs & Services → OAuth consent screen → Test users*.

## Backend changes (Claude Code, `apps/server/src/email`)

1. **Always show the account chooser.** In `gmail.service.ts` `buildAuthUrl`, change to `prompt: 'select_account consent'`. Also accept an optional `loginHint` in `POST /v1/email/accounts/oauth-url` (validated as an email address) and pass it through as `login_hint`.
2. **Report "already connected".** In the OAuth callback, check whether `{ userId, email }` existed before the upsert. If it did, redirect with `?gmail=reconnected&email=<address>`. If not, redirect with `?gmail=connected&email=<address>`. The UI can then say "x@gmail.com was already connected; access refreshed" instead of a generic success.
3. **Cap mailboxes per user.** Allow at most `MAX_MAILBOXES_PER_USER` (5) connected rows. A new address past the cap is revoked and refused with `?gmail=error&reason=limit`. Add the error code to `API_ENGINEERING_STANDARD.md`.
4. **Lifetime totals per mailbox.** `lastSyncResult` covers only the latest run. Add `syncTotals: { scanned, transactions, queuedForAi }` to `EmailAccount`, increment it with `$inc` in `sync.service.ts` next to each `lastSyncResult` save, and return it from `accountToApi`. Existing rows start at 0. Backfill `transactions` from `raw_messages` once, using the `accountId:` prefix of `sourceRef`.
5. **Per-mailbox email counts and filter.** Add an optional `accountId` to `GET /v1/emails`, matched as `sourceRef` starting with `accountId:` (anchored regex, id validated as a UUID). Return the counts for that filter, so the Mails tab can show totals per mailbox and filter the list.
6. **List the messages that failed to fetch.** Add `GET /v1/email/accounts/:id/failed`, returning the Gmail ids in `syncFailedIds` with the last error per id. Store `syncFailedErrors: Record<id, string>`, capped at 200. The Mails tab can then explain the failed count.
7. **Disconnect keeps the data.** Today, deleting a mailbox keeps its `raw_messages` and transactions. Keep it that way, but return `disconnected: true` on the API items whose `accountId` no longer exists, so the UI can label them.

Tests go in `apps/server/test/finobix.api.test.ts`:
- two mailboxes connect, sync and count on their own
- reconnecting the same address doesn't duplicate it
- the cap is enforced
- the `accountId` filter only matches that mailbox's mail

Update `docs/api/finobix.openapi.yaml` too.

## Web follow-ups after the backend lands

- Mails tab: a mailbox picker above the email list (point 5), lifetime totals on each mailbox card (point 4), and a "why did these fail" drawer (point 6).
- Handle `?gmail=reconnected` and `reason=limit` in `MailsPage` and `SettingsPage`.
- Hide "Connect another Gmail" once the cap is reached.

## Order

Do 1 and 2 first: small, and they fix the confusing re-connect. Then 4 and 5 (stats), then 3, 6 and 7.
