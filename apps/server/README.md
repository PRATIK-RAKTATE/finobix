# @finobix/server

Node.js + Express 5 + MongoDB API for the Android app and the web dashboard. It's a modular monolith built on the **amailer** starter.

| Module | Origin | What it does |
| --- | --- | --- |
| `src/brainer/` | amailer, unchanged | All AI inference: routing, budgets, payload capture, admin console at `/internal/brainer` |
| `src/r2store/` | amailer, unchanged | Private Cloudflare R2 storage; receipt images use the `files` domain, scoped per user |
| `src/email/` | amailer, refactored | Gmail OAuth, encrypted tokens and sync. Now read-only (`gmail.readonly`), owned by a user, and limited to financial mail |
| `src/auth/` | new | Email + password sign-up and login, opaque bearer tokens (sha256-hashed at rest) |
| `src/finance/` | new | SMS ingestion, manual entries, image/text captures, AI extraction worker, transactions, balances, summary |
| `src/shared/` | new | Config, MongoDB, the response and error format from `docs/api/API_ENGINEERING_STANDARD.md`, blob storage |

The rule parsers come from `packages/parsers`, the same code the Android app runs on the phone.

## Run locally

```bash
pnpm db:up                     # MongoDB in Docker (repo root)
cp .env.example .env           # repo root; defaults work for local dev
pnpm server:dev                # http://127.0.0.1:4000
```

With `BRAINER_MODE=memory`, Brainer uses simulated models. Rule parsing works fully. AI extraction of captures fails until real routes are configured. To configure them, set `BRAINER_MODE=production`, `BRAINER_MONGODB_URI` and `BRAINER_OPENROUTER_API_KEY`. Then open `/internal/brainer` and pick models for **decisions → low** (text extraction, categories) and **vision → low** (receipt images).

To reach the API from a phone on the same Wi-Fi, set `HOST=0.0.0.0` and use the computer's LAN IP.

## Tests

```bash
docker run -d --rm --name finobix-test-mongo -p 127.0.0.1:27027:27017 mongo:7
FINOBIX_TEST_MONGODB_URI=mongodb://127.0.0.1:27027 pnpm --filter @finobix/server test
```

## API (v1)

The full contract is in [Finobix OpenAPI](../../docs/api/finobix.openapi.yaml).

JSON endpoints return `{ "data": … }` (and `meta.pagination` on lists). Errors are RFC 9457 `application/problem+json` with a `code`. Everything except register, login, categories and the OAuth callback needs `Authorization: Bearer <token>`.

| Method & path | Purpose |
| --- | --- |
| `POST /v1/auth/register` · `POST /v1/auth/login` | Returns `{ user, accessToken, expiresAt }`. Login takes `client: "android" \| "web"` |
| `POST /v1/auth/logout` · `GET /v1/me` | |
| `POST /v1/me/password` | `{ currentPassword, newPassword }` (min 8) → `204`. Wrong current password → `INVALID_CREDENTIALS`. Signs out every other session |
| `GET /v1/me/export` | `{ data: { user, transactions, balances, captures, aiCalls, categoryRules, emailAccounts } }`. No password hashes, tokens or storage keys |
| `DELETE /v1/me` | `{ password }` → `204`. Deletes the user, sessions, transactions, raw messages, captures and their images, balances, category rules and Gmail connections (tokens revoked at Google, best-effort) |
| `GET /v1/categories` | Enabled categories (public) |
| `GET /v1/category-rules` | List the signed-in user's payee rules |
| `POST /v1/category-rules` | Save a rule for the trimmed, case-insensitive payee in `matchValue` (1–120 characters). Takes `categoryId` and optional `applyToExisting`. Returns `{ rule, updatedCount }` in a 200 envelope. User-selected categories are preserved. |
| `DELETE /v1/category-rules/:id` | Remove the signed-in user's rule. Returns 204 on removal or 404 `NOT_FOUND` for a missing or inaccessible rule. |
| `POST /v1/sms/batch` | `{ deviceId, messages: [{ id, address, body, date }] }`, up to 500. Safe to resend. Returns counts. Rate limited (see below) |
| `POST /v1/transactions` | Manual expense or income. Send `Idempotency-Key` to make retries safe |
| `GET /v1/transactions` | `limit, cursor, from, to, direction, categoryId, source, status, search, institution, accountLast4` |
| `GET/PATCH/DELETE /v1/transactions/:id` | PATCH changes the category (sets `categorySource: "user"`), note or counterparty, or confirms an AI-read entry. Amount and date can only be edited for manual or AI-read entries |
| `POST /v1/captures/text` | Pasted message or receipt text → 202. AI extracts it in the background |
| `POST /v1/captures/image` | Multipart `file` (JPEG/PNG/WebP/HEIC, ≤ 10 MB) plus optional `note` → 202 |
| `GET /v1/captures` · `GET /v1/captures/:id` · `GET /v1/captures/:id/image` | Poll the status: `pending → done \| no_transaction \| failed` |
| `GET/PUT /v1/admin/ai-settings` · `GET /v1/admin/ai-settings/history` | **Admins only** (`ADMIN_EMAILS`): the system prompts and category list used by every AI call, versioned. `GET /v1/categories` serves the enabled categories |
| `GET /v1/emails` · `GET /v1/emails/:id` | Captured emails with status (`parsed, duplicate, ignored, pending_ai, ai_done, failed`), linked transaction and AI call. Filters `limit, cursor, status`; totals per status in `meta.counts`. The detail adds `body`, which is null after raw message retention |
| `GET /v1/ai/calls` · `GET /v1/ai/calls/:id` · `GET /v1/ai/summary` | The user's own AI activity: every AI call made for them with input, output, model, tokens, cost, latency and outcome. Kept 90 days (`ai_calls` collection) |
| `GET /v1/balances` | Latest reported balance per account |
| `GET /v1/accounts` | Distinct `[{ institution, accountKind, accountLast4 }]` seen in transactions and balances |
| `GET /v1/summary?from&to` | Spent, received, and spend by category |
| `GET /v1/email/accounts` | Connected Gmail accounts (web) |
| `POST /v1/email/accounts/oauth-url` | Returns the Google consent URL |
| `POST /v1/email/accounts/:id/sync` · `DELETE /v1/email/accounts/:id` | Sync now, or disconnect and revoke |
| `GET /v1/email/oauth/callback` | Google redirects here, then back to `WEB_APP_URL` |

### Rate limits

Upload and category rule changes are limited per user, per minute. Over the limit they return `429 RATE_LIMIT_EXCEEDED` with `Retry-After` (seconds). The counters are in memory, per process.

| Endpoints | Default | Setting |
| --- | --- | --- |
| `POST /v1/sms/batch` | 60 | `RATE_LIMIT_SMS_BATCH_PER_MIN` |
| `POST /v1/captures/text` and `/v1/captures/image` (one shared quota) | 30 | `RATE_LIMIT_CAPTURES_PER_MIN` |
| `POST /v1/transactions` | 120 | `RATE_LIMIT_MANUAL_PER_MIN` |
| `POST /v1/category-rules` and `DELETE /v1/category-rules/:id` (one shared quota) | 120 | `RATE_LIMIT_MANUAL_PER_MIN` |
| `POST /v1/auth/register` · `/v1/auth/login` | 10 per IP + email | |
| `POST /v1/me/password` · `DELETE /v1/me` | 10 per user | |

### Data retention

The finance worker runs retention daily. It permanently removes transactions soft-deleted more than 30 days ago and deletes their linked receipt images. Capture metadata and raw-message links remain so retries and SMS re-parsing preserve the deletion.

Set `RAW_MESSAGE_RETENTION_DAYS` to an approved positive integer to remove stored SMS and email bodies older than that many days. The job retains message metadata and skips active extraction leases. Leave it unset to keep message bodies. AI call records have a separate 90-day lifetime.

### How data flows

- **SMS (Android):** the phone filters bank senders and uploads them. The server re-checks and drops OTPs and messages without an amount. It stores the raw SMS, parses it with the rules and records balances. Duplicates are merged by reference number, or by the same amount and account within 10 minutes.
- **Email (web):** every 2 minutes the server runs a Gmail search limited to bank domains and payment subjects, so personal mail is never downloaded. Bank alerts are parsed by rules. Receipts from merchants go to AI.
- **Captures:** an image or text is stored, the worker calls Brainer (`vision.low` or `decisions.low`) with a strict JSON schema, and the result becomes a `needs_review` transaction.
- **Categories:** rules come first. Debits left `uncategorized` get one Brainer `decisions.low` attempt. If Brainer is unavailable, the rule category stays. A category set by the user is never overwritten.
