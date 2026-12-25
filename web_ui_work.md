# Web dashboard (`apps/web`) — work brief for the UI agent

**Owner:** Claude Code, since 23 Dec 2026 (owner's decision). Before that the UI was built by another agent, so older notes below mention it.

Read first: root `AGENTS.md`, `docs/SOW/sow.md` (modules 1, 3, 5, 7, 8, 9), `docs/api/API_ENGINEERING_STANDARD.md` and `apps/server/README.md`.

---

## 1. Boundaries (important)

| You may edit | Do not edit (another agent is working there) |
| --- | --- |
| `apps/web/**` (create it) | `apps/server/**` |
| A `"web:dev"` / `"web:build"` script in the root `package.json` | `apps/android/**` |
| `pnpm-lock.yaml`, only through `pnpm install` / `pnpm add --filter @finobix/web` | `packages/**` (import from them, don't change them) |
| | `progress.md`, `AGENTS.md`, `docs/**` |

- If you need a server change (a new endpoint, a new field or a new filter), **don't make it yourself**. Add it to §7 "Requests to the backend" at the bottom of this file and build against the contract you wrote there. Claude will implement it.
- Don't commit. Leave changes in the working tree.

## 2. Stack

- **React + Vite + TypeScript**, package name `@finobix/web`, in `apps/web`. Add `"typecheck": "tsc --noEmit"`, `"dev"` and `"build"` scripts so `turbo` picks it up.
- Routing with `react-router`. Server state with `@tanstack/react-query`.
- Styling is your choice (Tailwind + shadcn/ui is fine). It must be responsive down to tablet width and support light and dark mode.
- Charts: Recharts or similar.
- Import shared code from the workspace:
  - `@finobix/constants`: categories (`id`, `name`, colors and icons if present) and the bank list;
  - `@finobix/contracts`: Zod types (`TransactionSource`, `PaymentChannel`, …).
  These packages export TypeScript source (`main: src/index.ts`), so Vite compiles them. Add them as `workspace:*` dependencies.
- API base URL from `VITE_API_URL` (default `http://localhost:4000`). Dev server on **port 5173**: the server's CORS (`WEB_APP_ORIGINS`) and the Gmail OAuth redirect (`WEB_APP_URL`) already allow `http://localhost:5173`.

## 3. Rules that matter

- **No demo, sample, mock or seed data** anywhere in the app or the database. Empty states are shown instead.

- **Money is integer paise.** Never use floats for amounts. Show it as `₹1,23,456.78` with `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })` on `paise / 100`, only at display time. To send a typed amount, parse the rupee string to paise without float math: split on `.` and pad the paise part.
- Dates from the API are ISO 8601. Display them in IST (`Asia/Kolkata`). Date-only filters (`from`, `to`) accept `YYYY-MM-DD`, which the server reads as IST midnight. `to` is exclusive.
- Store the bearer token in memory plus `localStorage` (web only, acceptable for Stage 1). On any `401`, clear it and send the user to `/login?expired=1`.
- Never log tokens or raw message bodies to the console.

## 4. API contract (what exists now)

Run the server: `pnpm db:up && pnpm server:dev` (repo root). It listens on `http://127.0.0.1:4000`.

**Envelope.** A success is `{ data, meta? }`. Lists put paging in `meta.pagination = { limit, hasMore, nextCursor }`. An error is `application/problem+json`:

```json
{ "type": "...", "title": "...", "status": 422, "detail": "One or more fields are invalid.", "code": "VALIDATION_ERROR",
  "errors": [{ "pointer": "/amountPaise", "code": "TOO_SMALL", "message": "..." }] }
```

Show `errors[].message` next to the field (map `pointer` to the field name), otherwise `detail`. Error `code`s include `INVALID_CREDENTIALS`, `USER_ALREADY_EXISTS`, `AUTHENTICATION_REQUIRED`, `RATE_LIMIT_EXCEEDED`, `IDEMPOTENCY_CONFLICT` and `EMAIL_NOT_CONFIGURED`.

**Auth.** Every route except register, login and categories needs `Authorization: Bearer <token>`.

| Call | Body / query | Returns |
| --- | --- | --- |
| `POST /v1/auth/register` | `{ email, password (≥ 8), name? }` | `{ user, accessToken, expiresAt }` |
| `POST /v1/auth/login` | `{ email, password, client: "web" }` | same |
| `POST /v1/auth/logout` | | `204` |
| `GET /v1/me` | | `{ id, email, name, createdAt }` |
| `GET /v1/categories` | | `[{ id, name, … }]` |
| `GET /v1/transactions` | `limit (≤ 100), cursor, from, to, direction (debit\|credit), categoryId, source (sms\|email\|csv\|manual\|text\|image), status (confirmed\|needs_review), search` | `Transaction[]` + pagination |
| `GET /v1/transactions/:id` | | `Transaction` |
| `POST /v1/transactions` | header `Idempotency-Key: <uuid>`; `{ direction, amountPaise, occurredAt (ISO with offset), categoryId?, counterparty?, note?, channel?, accountKind?, accountLast4?, institution? }` | `201 Transaction` |
| `PATCH /v1/transactions/:id` | any of `{ categoryId, note, counterparty, status: "confirmed" }`. `direction`, `amountPaise` and `occurredAt` only when `source` is `manual`, `text` or `image` | `Transaction` |
| `DELETE /v1/transactions/:id` | | `204` |
| `POST /v1/captures/text` | `{ text (3–20000), note? }` | `202 Capture` |
| `POST /v1/captures/image` | multipart: `file` (JPEG/PNG/WebP/HEIC ≤ 10 MB), `note?` | `202 Capture` |
| `GET /v1/captures` · `GET /v1/captures/:id` | `status?` | `Capture` (poll every 2 s until `status` is not `pending`/`processing`) |
| `GET /v1/captures/:id/image` | | the image bytes (send the auth header, so fetch it as a blob) |
| `GET /v1/balances` | | `[{ institution, accountKind, accountLast4, balancePaise, reportedAt, source }]` |
| `GET /v1/summary` | `from, to` | `{ spentPaise, receivedPaise, count, byCategory: [{ categoryId, spentPaise, count }] }` |
| `GET /v1/email/accounts` | | connected Gmail accounts |
| `POST /v1/email/accounts/oauth-url` | | `{ url }`: set `window.location = url`. Google returns the user to `WEB_APP_URL/settings?gmail=connected` (or `?gmail=error&reason=…`) |
| `POST /v1/email/accounts/:id/sync` · `DELETE /v1/email/accounts/:id` | | sync now / disconnect |

`Transaction`:

```ts
{ id, source, direction: 'debit'|'credit', amountPaise, currency: 'INR', occurredAt, institution, accountKind,
  accountLast4: string|null, channel, counterparty: string|null, reference: string|null, balancePaise: number|null,
  categoryId, categorySource: 'rule'|'ai'|'user', status: 'confirmed'|'needs_review', note: string|null,
  captureId: string|null, createdAt, updatedAt }
```

On a local server without Google credentials, the Gmail endpoints return `503 EMAIL_NOT_CONFIGURED`. Show a friendly "Gmail connection isn't set up on this server" state. Image and text captures end in `failed` until real AI keys are set. Handle that state in the UI.

## 5. Screens to build (SOW modules in brackets)

1. [x] **Login / Register** [1]: email + password. Show field errors. Show an "expired" banner when `?expired=1`.
2. [x] **Dashboard** [5, 9]:
   - this month's spent / received / net (`/v1/summary` with the first day of the month and the first day of the next month);
   - balance cards, one per account, each with "as of {reportedAt}" in relative time. Show a stale badge when older than 7 days;
   - spend by category: donut or bar;
   - the last 10 transactions;
   - a "N items need review" banner linking to the review queue.
3. [x] **Transactions / expense statement** [8]:
   - a table with filters: period presets (this month, last month, last 3 months, custom), direction, category, source and search;
   - infinite scroll or "Load more" using `nextCursor`;
   - row click opens a side drawer with the full details: change the category (dropdown, saves with PATCH), note, counterparty, and delete with a confirm.
   - Show a small "source" chip (SMS / Email / Manual / Receipt), and an "AI" chip when `categorySource === 'ai'`.
4. [x] **Needs review** [7]: list `status=needs_review`. Each item shows the extracted fields, the capture image (for image captures) and two actions: edit, and Confirm (`PATCH { status: 'confirmed', … }`).
5. [x] **Add** [6]: three tabs.
   - *Manual entry*: amount, spent/received, date and time, category, merchant, note. Generate a new `Idempotency-Key` per form open, so a double-click doesn't create two entries.
   - *Upload receipt*: drag-and-drop or file picker → upload → show progress, then poll the capture → link to the review item.
   - *Paste text*: a textarea → `POST /v1/captures/text` → same polling.
6. [x] **Settings** [3]:
   - *Gmail*: a Connect button, the list of connected mailboxes (email, last sync, status), Sync now, Disconnect with a confirm. Handle `?gmail=connected` and `?gmail=error` with a toast.
   - *Account*: name and email (read only), sign out. Change password, export data and delete account use the endpoints in §6.
   - *Privacy*: a short explanation of what is read (bank SMS on the phone, and only bank or payment emails from Gmail) and what is never read.

Every list needs empty, loading (skeleton) and error states. The first-run empty dashboard should point to "Connect Gmail" and "Install the Android app".

**What is left / waiting on backend or credentials:**
- Live end-to-end verification of §6 endpoints (`POST /v1/me/password`, `GET /v1/me/export`, `DELETE /v1/me`, `GET /v1/accounts`, `institution` / `accountLast4` filters on `GET /v1/transactions`) once implemented in `apps/server`; the UI is wired to those contracts and gracefully handles `404` until then.
- Live Gmail OAuth round-trip and AI receipt/text extraction (`done` state with capture image preview in Needs Review) once `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` and `BRAINER_OPENROUTER_API_KEY` are configured.

## 6. Endpoints coming soon (build the UI against these contracts)

Claude is adding these to the server now. Until they land you'll get a `404`; show the error and keep going.

| Call | Body | Returns |
| --- | --- | --- |
| `POST /v1/me/password` | `{ currentPassword, newPassword }` | `204`. Other sessions are signed out |
| `GET /v1/me/export` | | `{ data: { user, transactions, balances, captures, emailAccounts } }`: save it as `finobix-export.json` |
| `DELETE /v1/me` | `{ password }` | `204`. All data is deleted. Clear the token and go to `/login` |
| `GET /v1/transactions` | adds the `institution` and `accountLast4` filters | for the "account" filter in the statement view |
| `GET /v1/accounts` | | `[{ institution, accountKind, accountLast4 }]`, the distinct accounts seen, for the account filter dropdown |

## 6b. Added by Claude (owner's request, 29 Nov)

- **AI activity page** (`/ai`, nav item above Settings): `apps/web/src/pages/AiActivityPage.tsx`, backed by `GET /v1/ai/calls`, `/v1/ai/calls/:id` and `/v1/ai/summary`.
- Export now also includes `aiCalls`.
- **AI settings tab** (admins only, `user.isAdmin`): `components/AiSettingsPanel.tsx`. Categories are now live from `GET /v1/categories` (`useCategoryList()` in `lib/categories.ts`); don't use the static `CATEGORIES` constant for pickers.

## 6c. To build: Emails on the AI activity page (owner's request, 29 Nov)

**Status:** Implemented by Antigravity (`corepack pnpm --filter @finobix/web typecheck` and `build` passing).

**Antigravity builds this.** The server part is done and tested.

- On `/ai` (`AiActivityPage.tsx`), add an **Emails** section **below** the AI activity list: every captured email and its status.
- Columns: received (IST), sender, subject, status, result. Result = amount (`amountPaise`, signed by `direction`) and counterparty, else `error`, else "—".
- Status labels: `pending_ai` Waiting for AI · `ai_done` Read by AI · `parsed` Read by rules · `duplicate` Already recorded · `ignored` Not saved · `failed` Failed. For `ignored`/`failed`, show `error` when present. `ai_done` with `transaction.status = needs_review` also gets a "Needs review" chip.
- Above the list: count chips from `meta.counts` that act as status filters. `meta.counts` always covers all emails, even when filtered. Also show the mailbox, its sync state and last sync from `GET /v1/email/accounts`.
- Row click: open a drawer with `body` (render as plain text, never HTML), "Open AI call" when `aiCallId` is set, "Open transaction" when `transaction` is set. `aiCallId` can be null (AI calls are kept 90 days; rule-parsed emails have none).
- `refetchInterval` 15 s, "Load more" with `nextCursor`, plus empty, loading and error states. No sample data.

| Call | Query | Returns |
| --- | --- | --- |
| `GET /v1/emails` | `limit` (1–100, default 50), `cursor`, `status` | `data: Email[]`, `meta: { pagination, counts: { total, parsed, duplicate, ignored, pending_ai, ai_done, failed } }` |
| `GET /v1/emails/:id` | | `Email & { body: string }` |

```ts
type Email = { id: string; sender: string; subject: string | null; receivedAt: string;
  status: 'parsed' | 'duplicate' | 'ignored' | 'pending_ai' | 'ai_done' | 'failed';
  attempts: number; error: string | null; aiCallId: string | null;
  transaction: { id: string; direction: 'debit' | 'credit'; amountPaise: number; currency: 'INR';
    foreignAmount: ForeignAmount | null; // see 6d
    counterparty: string | null; categoryId: string; status: 'confirmed' | 'needs_review' } | null;
  createdAt: string; updatedAt: string };
```

Also: a capture with `status: 'no_transaction'` can now carry an `error` (unknown currency); show it.

## 6d. Show foreign payments in their own currency (owner's request, 29 Nov)

**Status:** built by Claude Code, 23 Dec 2026.

**Antigravity builds this.** Until then these rows show as ₹0.00 on the web.

- Every transaction has `foreignAmount: { currency: string; amountMinor: number; decimals: number } | null` (USD 6.45 = `{ currency: 'USD', amountMinor: 645, decimals: 2 }`). Nothing is converted.
- `amountPaise` is **0** until the user enters the rupee amount. **If `foreignAmount && amountPaise === 0`, show the foreign amount (`$6.45`) instead of ₹0.00**, everywhere an amount appears. Once `amountPaise > 0`, show rupees, with the original amount as secondary text.
- Edit form: the rupee amount is optional for these ("Rupees charged by your bank"). Leave `amountPaise` out of the PATCH when blank (0 is rejected). It can be edited even after confirming. Confirming without a rupee amount is allowed.
- `GET /v1/summary` adds `foreign: [{ currency, decimals, direction, amountMinor, count }]`: confirmed foreign payments without a rupee amount. They are in no rupee total. Show them separately ("+ $32.83 in foreign payments").
- `Email.transaction` (6c) has the same field. CSV export: add a "Foreign amount" column and leave INR blank.

## 6e. ITR documents and statement reconciliation

> **Built (8 Dec 2026, Claude Code, at the owner's request):** `apps/web/src/pages/itr/**`, `components/itr/ItrUi.tsx`, `lib/itr.ts`, the `/itr` routes, the **ITR HELP** nav item and `TransactionItrPanel` in `TransactionDrawer`. Antigravity: restyle freely, but don't rebuild these screens.

The internal ITR API is enabled with `ITR_ENABLED=true`. The web app can request `GET /v1/itr/consent` to discover availability and display the Gmail and retention notice before a scan. Keep the existing Finobix theme and use shared schemas from `@finobix/contracts`. [ITR OpenAPI](docs/api/itr.openapi.yaml)

- Add **ITR** navigation with **Bills**, **Statements** and **Settings** tabs. Let the user choose a financial year and optionally select connected mailboxes. Starting a scan requires `consent: true`.
- Poll `GET /v1/itr/scan/status?fy=…` for counts, progress, ETA and cost. Offer Scan FY, Pause, Resume, Stop and Retry according to run state.
- Page bills with `meta.pagination.nextCursor`. Filters cover status, section and duplicates. The bill drawer shows the source file, effective fields, extracted quotes, validation reasons and payment links. Allow field edits and Approve, Reject, Unlock and Re-extract. Suggested ITR sections should say **Confirm with your CA**.
- Show the section totals from the scan status response. Download the ZIP from `GET /v1/itr/export?fy=…` with a bearer token. The ZIP contains approved originals, the ledger and summary, plus a CSV identifying documents still awaiting review.
- Statements support multipart upload with `file` and `fy`, import from an email bill, row context and editable column mapping. Present balance check results, locked PDF and mapping states, and actions for match review and explicit row import into Finobix.
- The transaction detail response includes `bill` when ITR is enabled. Use its status and linked bill IDs for the drawer label and link. Use `/v1/itr/transactions/{source}/{id}` for review and Find in email.
- All INR amounts are paise. Show foreign values as returned in `foreignAmount` with the precision in `decimals`.
- Matching runs by itself when a scan completes and when a statement finishes parsing. Offer **Match again** (`POST /v1/itr/reconcile`) for after bill edits.
- Bill edit, approve and reject and the ZIP export work while a scan runs. A bill edit that returns `409` means the bill changed since it was loaded: reload it and let the user retry. Other actions can take up to about 20 s during a scan while the current document finishes, so show a pending state. A `409` after that means "try again shortly".

## 7. Requests to the backend (UI agent: add here)

<!-- Format: METHOD /path — body — response — why the UI needs it -->

- [x] Category-rule API implemented and verified locally via Settings and the transaction drawer, including the count of updated past transactions.

- `GET /v1/category-rules` — — `[{ id, matchValue, categoryId, createdAt, updatedAt }]` — list user-defined payee/number auto-categorization rules in Settings and TransactionDrawer.
- `POST /v1/category-rules` — `{ matchValue: string (1–120), categoryId: string, applyToExisting?: boolean }` — `{ rule: { id, matchValue, categoryId, createdAt, updatedAt }, updatedCount: number }` — upsert a rule so future transactions whose counterparty or payee number matches `matchValue` (case-insensitive) are automatically assigned `categoryId`, and optionally update all existing matching transactions when `applyToExisting` is true.
- `DELETE /v1/category-rules/:id` — — `204` — allow deleting an auto-categorization rule from Settings or TransactionDrawer.

### AI categorization switch (admin, from Claude Code, 8 Dec 2026)

**Status:** built by Claude Code, 23 Dec 2026.

Backend is ready. In **AI activity → AI settings** add an **"AI categorization"** switch, **off by default**:
- Read the state from `GET /v1/admin/ai-settings` → `data.current.aiCategorization`, and the warning text from `data.aiCategorizationWarning`.
- Turning it **on**: first show a confirmation dialog with the warning text (it says this can cost ₹5,000 or more a month and that no feature depends on it). Only on confirm send `PUT /v1/admin/ai-settings/categorization` `{ "enabled": true, "acknowledgeCost": true }`. Without `acknowledgeCost` the server answers 422 with the warning as `detail`.
- Turning it **off**: no dialog, send `{ "enabled": false }`.
- Response: the updated `AiSettings`. Admin only (403 otherwise).

### ITR upload and statement review

- Add a multi-file drop zone. Send multipart `fy` and repeated `files` fields to `POST /v1/itr/documents`. Track transfer progress per file, then poll `GET /v1/itr/documents/:id` for processing status. Link bills and statements from the returned IDs. Offer Bill or Statement via `PATCH /v1/itr/documents/:id` when classification needs review or is wrong.
- Build a paginated statement review from `GET /v1/itr/statements/:id/review`. Show maths and independent-read results, accepted differences, corroboration conflicts, possibly missing SMS, and mailbox failures. Submit the current revision and explicitly selected issues and row checks to `POST /v1/itr/statements/:id/accept-verification`. Offer reparse for older statements that have no verification results.
- Show each debit’s best invoice and alternatives with High, Medium, Low or Not found and the reasons. Preview the original alongside the statement row using the authenticated file URL, and show “Found in” for each invoice. Reuse the row actions for confirmation, rejection, selection and email search. Add “Confirm all High” using `POST /v1/itr/statements/:id/confirm-all-high`.
- Offer “Search email” for unmatched verified debits and show mailbox-specific reconnect or retry messages. Let the user select a primary connected mailbox via `PUT /v1/itr/mailboxes/primary`.
- Add “Download statement pack” with Confirmed, High or All via `GET /v1/itr/statements/:id/pack?include=…`. The default is Confirmed. The FY export also includes the workbook and statement folders.

The schemas and request bodies are in [the ITR OpenAPI contract](docs/api/itr.openapi.yaml).

### My accounts, transfers and refunds

**Status:** built by Claude Code, 23 Dec 2026. Setup is `/setup` (opened after sign-up), accounts and what is missing are in Settings, transfers, refunds and automatic confirmations are in the transaction drawer.

## 8. Done means

- [x] `corepack pnpm --filter @finobix/web typecheck` and `build` pass.
- [x] Every screen in §5 works against the local server. Verified via Playwright E2E against `@finobix/server` + MongoDB: real register, manual entry, receipt upload, text capture polling (`failed` without AI keys), filters, drawer category change, Needs Review, Settings (`503 EMAIL_NOT_CONFIGURED` notice, `?gmail=connected` toast, dark/light mode, tablet `768×1024` viewport), and sign out.
- [x] ~~Skip login / preview mode with sample data~~: **removed** at the owner's request. The app must show only real data from the server, so don't add demo, sample or seed data.
- [x] `apps/web/README.md` explains how to run it and lists its environment variables.
- [x] Update this file: tick what is done in §5 and list what is left.
