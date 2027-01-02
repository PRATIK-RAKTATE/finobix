# Finobix — open work for agents

Last updated: 7 Dec 2026. This file lists everything in the main app that is incomplete, not connected, or not yet verified, with enough detail to finish each item without re-auditing the repo.

**Read first:** `AGENTS.md` (ownership + money rules), `apps/android/AGENTS.md`, `docs/api/API_ENGINEERING_STANDARD.md`, `progress.md`.

**Ground rules (apply to every task)**

- Respect the ownership table in `AGENTS.md`. `apps/web/**` belongs to **Antigravity**; no other agent edits it. `apps/server/**`, `apps/android/**`, `packages/**`, `docs/**` belong to **Claude Code**.
- Money is always integer **paise**. Never floats.
- Server responses go through `apps/server/src/shared/http.ts` (`ok()`, `ApiError`, `parse()`). Don't edit `src/brainer` or `src/r2store`. All AI goes through Brainer; all blobs go through r2store/`BlobStore`.
- Don't add demo, sample or seed data to any UI.
- Anything that writes to a live database, a live Brainer config, Google Cloud or Play Console needs the **owner's** go-ahead first. Those steps are marked 🔒.
- When an item is done: tick it here, update `progress.md`, and run the checks in §7.

**Status key:** ✅ verified · 🔴 broken / missing · 🟠 built on one side only · 🟡 planned, not started · 🔵 built, verification pending · 🔒 needs the owner

---

## Summary

| # | Item | Status | Owner | Size |
| --- | --- | --- | --- | --- |
| 1 | `/v1/category-rules` endpoint (the web already calls it) | ✅ | Claude Code | M |
| 2 | ITR screens on the web | 🟠 | Antigravity (+ owner 🔒) | L |
| 3 | Android: receive shared images/text (Share menu) | 🔵 | Claude Code | M |
| 4 | Android: offline queue for manual entries and captures | 🔵 | Claude Code | M |
| 5 | Android: biometric app lock | 🔵 | Claude Code | S |
| 6 | Android: security hardening | 🔵 | Claude Code | S |
| 7 | Android: receipt image on transaction detail | 🔵 | Claude Code | S |
| 8 | Android: release build (icon, splash, signing, `.aab`, fresh APK) | 🔵 / 🔒 | Claude Code + owner 🔒 | M |
| 9 | Backend: data retention and purge job | ✅ / 🔒 | Claude Code (client decides N 🔒) | S |
| 10 | Backend: OpenAPI spec for `/v1` and contract tests | ✅ | Claude Code | M |
| 11 | Verification gaps (device QA, Gmail OAuth, Brainer routes) | 🔵 | Owner + Claude Code 🔒 | — |

Suggested order: **1 → 7 → 3 → 4 → 5 → 6 → 9 → 10 → 8**. Item 2 runs in parallel (Antigravity).

---

## 1. ✅ `/v1/category-rules`

**Verified 7 Dec 2026.** MongoDB API tests and the existing web Settings and drawer passed. The drawer reported the updated transaction count and Settings removed the rule.

The web already called these endpoints when the server returned 404.

- `apps/web/src/lib/api.ts:748-769` — `getCategoryRules`, `upsertCategoryRule`, `deleteCategoryRule`
- `apps/web/src/pages/SettingsPage.tsx:~603` — the rules list shows an error state
- `apps/web/src/components/TransactionDrawer.tsx:137-158` — treats a 404 as "rules not supported" and hides the feature, so "always use this category for this payee" silently does nothing

The contract was requested in `web_ui_work.md` §7. Build it exactly as written there, so the web needs no change.

### Contract

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| `GET` | `/v1/category-rules` | — | `200 { data: CategoryRule[] }` |
| `POST` | `/v1/category-rules` | `{ matchValue: string (trimmed, 1–120), categoryId: string, applyToExisting?: boolean }` | `200 { data: { rule: CategoryRule, updatedCount: number } }` |
| `DELETE` | `/v1/category-rules/:id` | — | `204` (404 `NOT_FOUND` if not the caller's rule) |

`CategoryRule = { id: string, matchValue: string, categoryId: string, createdAt: ISO, updatedAt: ISO }`

### Behaviour

- **Scope:** per user. A rule matches a transaction when `counterparty`, trimmed and lower-cased, **equals** the rule's `matchValue`, trimmed and lower-cased. The spec says "counterparty or payee number"; the payee VPA or phone number ends up in `counterparty` today, so matching on `counterparty` covers both. Use equality, not substring, so "Amazon" doesn't swallow "Amazon Pay Later".
- **Upsert:** use one rule per `(userId, matchKey)`, where `matchKey = matchValue.trim().toLowerCase()`. A second POST with the same value updates the `categoryId` and keeps the `id`. Store the user's original casing in `matchValue`.
- **Validate** `categoryId` with the same `assertCategory` used by `PATCH /transactions/:id` (`apps/server/src/finance/routes.ts:132`). An unknown or disabled category returns `422 VALIDATION_ERROR` at pointer `/categoryId`.
- **`applyToExisting: true`:** update the user's non-deleted transactions whose `counterparty` matches (case-insensitive, anchored and escaped regex, or a stored lower-case field) **and** whose `categorySource !== 'user'`. Set `categoryId` and `categorySource: 'rule'`, bump `updatedAt`, and return the modified count as `updatedCount`. Never overwrite a category the user picked by hand. If the flag is false or missing, `updatedCount` is `0`.
- **New transactions:** apply the rule at insert time, for every source (SMS, email, manual without an explicit category, text/image captures). The single choke point is `TransactionsService.insert()` in `apps/server/src/finance/transactions.service.ts:158`. Before `insertOne`, if `tx.categorySource !== 'user'` and `tx.counterparty` matches a rule, set `categoryId` from the rule and `categorySource: 'rule'`. Cache the user's rules per call (one `find` per insert is fine for now).
- **AI categorization must not undo a rule.** `CapturesService.categorizeNext()` (`captures.service.ts:~285-306`) only picks up `categoryId: 'uncategorized', categorySource: 'rule'`. A rule-assigned row is never `uncategorized`, so AI leaves it alone. Keep it that way, and add a test.
- **SMS re-parse** (`ingest.service.ts:~154-181`) overwrites `categoryId` when `categorySource === 'rule'`. After re-parse, re-apply the user's rules so a rule-set category survives. Simplest fix: run the same rule lookup before the `$set`.
- **Rate limit:** reuse the `perUser(max, what)` helper in `routes.ts:~149` (for example `perUser(limits.manualPerMin, 'rule changes')`) on POST and DELETE.

### Implementation files

- **New `apps/server/src/finance/category-rules.service.ts`** — collection `category_rules`, doc `{ _id, userId, matchValue, matchKey, categoryId, createdAt, updatedAt }`, unique index `{ userId: 1, matchKey: 1 }`. Methods `list`, `upsert`, `remove`, `applyToExisting`, `match(userId, counterparty)`.
- **`apps/server/src/finance/models.ts`** — add the collection to `FinanceCollections` and its index to `financeCollections()`.
- **`apps/server/src/finance/routes.ts`** — three routes with zod bodies via `parse()`.
- **`apps/server/src/finance/transactions.service.ts`** — rule lookup in `insert()`.
- **`apps/server/src/finance/ingest.service.ts`** — re-apply rules after re-parse.
- **`apps/server/src/finance/index.ts`** — wire the service in.
- **`apps/server/src/finance/user-data.service.ts`** — include rules in `export()` (as `categoryRules`) and delete them in `delete()` (DPDP).
- **`packages/contracts/src/index.ts`** — optional: export a `CategoryRule` zod schema.
- **`apps/server/README.md`** — document the endpoints.
- **`web_ui_work.md` §7** — mark the request as done.

### Tests (`apps/server/test/finobix.api.test.ts`)

1. POST creates a rule; GET lists it; a second POST with different casing updates the same `id`.
2. An unknown category returns 422; an empty or 121-char `matchValue` returns 422.
3. `applyToExisting` updates matching rows, skips `categorySource: 'user'` rows and deleted rows, and returns the correct `updatedCount`.
4. A new manual transaction and a new SMS from that counterparty get the rule's category.
5. User A cannot see or delete user B's rule (404).
6. `GET /v1/me/export` includes rules; `DELETE /v1/me` removes them.

**Done when:** the tests pass, the web Settings rules list loads without an error, and saving a rule from the drawer reports `updatedCount`.

---

## 2. 🟠 ITR screens on the web (owner: Antigravity)

**Problem.** The server ITR module (`apps/server/src/itr/`, about 25 routes under `/v1/itr`) is built and tested, but `apps/web` has no ITR UI. The routes are only mounted when `ITR_ENABLED=true` **and** Gmail is configured (`apps/server/src/app.ts:116`). The flag defaults to `false` (`.env.example:46`).

**Hand-off docs (already written):** `web_ui_work.md` §6e, `docs/api/itr.openapi.yaml`, `docs/decisions/itr-module.md`, `docs/plans/email-itr-integration.md`.

**Web work (Antigravity only):**

- [ ] **Bills page:** start a scan (`POST /v1/itr/scan`), poll `GET /v1/itr/scan/status`, list and filter bills, open one, then edit, approve or reject it (`PATCH /v1/itr/bills/:id`). A `409` means the bill changed: reload and retry.
- [ ] **Statements page:** upload (multipart `file`, `fy`), import from email, unlock locked PDFs, edit column mapping, show balance-check results, review matches, import rows explicitly.
- [ ] **ITR settings:** consent and saved PDF passwords (`GET/PUT /v1/itr/settings`, `GET /v1/itr/consent`).
- [ ] **Export ZIP:** `GET /v1/itr/export?fy=…` with a bearer token.
- [ ] **Match again** button (`POST /v1/itr/reconcile`).
- [ ] **Transaction drawer:** show the `bill` status label and link when present; add "Find in email" (`/v1/itr/transactions/{source}/{id}`).
- [ ] Hide the whole ITR nav when `/v1/itr/*` returns 404 (flag off).

**Owner / Claude Code steps 🔒:**

- [ ] Seed the Brainer ITR routes: `node --env-file-if-exists=.env apps/server/scripts/seed-ai-routes.mjs`. This writes to the live Brainer DB.
- [ ] Raise the Brainer budget or OpenRouter key limit; set `ITR_AI_MONTHLY_USD`.
- [ ] Set `ITR_ENABLED=true` on the target environment.
- [ ] Live FY scan on a consented test mailbox; accuracy run on about 50 labelled documents.
- [ ] Install `tesseract` and check `@napi-rs/canvas` on the deploy image (needed for scanned PDFs).
- [ ] Client: SOW change request for ITR; Gmail consent / privacy-policy update for reading attachments.

---

## 3. 🔵 Android — receive shared images and text

**Implemented.** Uses the SDK 58 sharing plugin and prefilled capture forms. Gallery and Messages device testing remains.

**Goal.** In WhatsApp, Gallery or Messages, the user taps Share → Finobix. An image becomes a receipt capture and text becomes a text capture, both reusing the existing Add screen flow.

**Steps**

1. Add share-intent support with a config plugin. Keep `android/` generated (never edit it by hand). Either:
   - a maintained library compatible with Expo SDK 58 (check `node_modules/expo/bundledNativeModules.json` and the SDK 58 docs first), installed with `npx expo install`; or
   - a small local plugin in `apps/android/plugins/` that adds `ACTION_SEND` intent filters for `image/*` and `text/plain` to `MainActivity`, plus a tiny Kotlin module in `apps/android/modules/` that returns the shared `content://` URI or text.
2. In `apps/android/src/App.tsx`, on launch and on new intent: if signed in, push the `add` screen with a prefilled tab (image or text). If not signed in, show the login screen and keep the share pending until sign-in.
3. `AddScreen.tsx`: accept an `initial` prop (`{ kind: 'image', uri } | { kind: 'text', text }`) and reuse the existing upload paths: `POST /v1/captures/image` with an `Idempotency-Key`, `POST /v1/captures/text`, then poll `GET /v1/captures/:id`.
4. Images over 10 MB or with an unsupported type: show the server's error, don't crash.

**Done when:** sharing a photo from Gallery and a text from Messages each produce a capture that appears in Review. Run `pnpm typecheck` and a dev build on a device.

---

## 4. 🔵 Android — offline queue

**Implemented.** SQLite persists retry keys and pending entries. Settings shows queued work and failed requests. Airplane-mode device testing remains.

**Goal.** A manual entry or capture made with no network is saved locally and sent automatically later, with no duplicates.

**Steps**

1. `npx expo install expo-sqlite` (plus `@react-native-community/netinfo` if needed for connectivity events).
2. New `apps/android/src/cloud/outbox.ts`: table `outbox(id TEXT PK, kind TEXT, idempotencyKey TEXT, payload TEXT, fileUri TEXT NULL, attempts INT, lastError TEXT NULL, createdAt INT)`.
   - Generate the `Idempotency-Key` **when the item is queued**, not when it's sent, so a retry can't create a second transaction. The server already dedupes on it.
   - For images, copy the picked file into the app's document directory (`expo-file-system`) so it survives the picker's cache being cleared.
3. `AddScreen.tsx` / `api.ts`: on a network error (not a 4xx), put the item in the outbox and show "Saved — will sync when online".
4. Flush the outbox on app foreground, after login, when connectivity returns, and on "Sync now" in Settings. Process oldest first. Drop an item on a 4xx and show its error in Settings; on a 5xx or network error, keep it and back off.
5. Settings: show the pending outbox count next to the SMS pending count.
6. Sign-out and account delete must clear the outbox and its copied files.

**Done when:** in airplane mode, adding one manual entry and one image, then going back online, produces exactly one transaction and one capture on the server.

---

## 5. 🔵 Android — biometric app lock (SOW module 2)

**Implemented.** Secure Store keeps the lock setting. The 60-second timeout and Android credential fallback need device testing and client confirmation.

1. `npx expo install expo-local-authentication`.
2. Settings toggle "Lock with fingerprint / face", stored in `expo-secure-store`, default off.
3. When it's on, show a lock screen on cold start and after more than 60 s in the background (`AppState`), before any financial data renders.
4. If the device has no biometrics enrolled, fall back to the device PIN or pattern (`disableDeviceFallback: false`). If the device has no screen lock at all, disable the toggle and explain why. ⚠ The client still has to confirm this fallback (`progress.md` §4.3).
5. "Forgot / can't unlock" → sign out (the server token is cleared; data is safe on the server).

---

## 6. 🔵 Android — security hardening

**Implemented.** Verified the generated manifest and activity for backup, screenshot, and cleartext settings. The Android production bundle contains the intended HTTPS origin. Screenshot behavior still needs device testing.

- [x] `FLAG_SECURE` on the whole app (blocks screenshots and the recent-apps preview), through a config plugin or a few lines in the existing Kotlin module. If the client wants screenshots, limit it to the transaction, dashboard and settings screens.
- [x] Backups: set `android:allowBackup="false"`, or add backup rules that exclude secure-store and SQLite (see item 4), through `app.json` / a plugin.
- [x] Logs: `grep -rn "console\." apps/android/src` and remove anything that prints tokens, SMS bodies, amounts or API responses. Strip `console.*` from release builds.
- [x] Confirm `EXPO_PUBLIC_API_URL` is `https://` in release builds and that cleartext traffic is off in release.

---

## 7. 🔵 Android — receipt image on transaction detail

**Implemented.** The transaction screen checks capture kind, downloads the authenticated image, and opens it full screen. Device testing remains.

Both clients use `GET /v1/captures/:id/image` for stored receipts.

1. `apps/android/src/cloud/api.ts`: add `captureImageUri(id)`. It downloads with the bearer header using `expo-file-system` into the cache, because the React Native `<Image>` can't send auth headers reliably.
2. `TransactionScreen.tsx`: if `captureId` is set and the capture kind is `image`, show a thumbnail that opens full screen. Handle 404 ("Image unavailable").
3. Delete cached images on sign-out.

---

## 8. 🔵 / 🔒 Android — release build

Finobix 1.1.0 uses Android version code `2`. The debug build and standalone QA build passed Gradle. The verified QA APK is `dist/finobix-v1.1.0-qa-universal.apk` and uses the existing debug signing key. The signing workflow takes the owner’s keystore from the build environment.

- [x] Branded app icon, adaptive icon and splash assets are configured in `apps/android/app.json`.
- [x] Set `expo.version` to `1.1.0` and `android.versionCode` to `2`.
- [x] The release signing config plugin reads the owner’s keystore settings from the environment.
- [ ] 🔒 The owner supplies the production signing keystore and credentials.
- [x] Built and verified a debug-signed universal APK for device QA.
- [ ] 🔒 Build the owner-signed Play `.aab` and `finobix-v<version>-universal.apk`, then replace the stale APK.
- [ ] Rebuild the app with `EXPO_PUBLIC_API_URL=https://finobix-api.k9arobix.com` in `apps/android/.env`. Earlier builds contain the old Railway address, which no longer works.
- [ ] 🔒 Verify login against the production API on a device.
- [ ] 🔒 Play listing: Data Safety form, Financial Features declaration, SMS Permissions Declaration (with demo video and privacy policy), screenshots.

---

## 9. ✅ / 🔒 Backend — data retention

**Verified 7 Dec 2026.** Local MongoDB tests covered the 30-day purge, linked blob deletion, and raw body retention with and without a configured day count. Activation of raw-body retention remains with the owner.

1. Purge soft-deleted transactions (`deletedAt` older than 30 days) with a daily job in the finance worker. Also delete their linked capture blobs.
2. Optional, if the client sets N 🔒: delete `raw_messages.body` (keep the metadata row) after N days. Use a scheduled job, not a TTL index, because the row is referenced by `transactions.rawMessageId`. Use config key `RAW_MESSAGE_RETENTION_DAYS` (unset means keep).
3. Add tests and document both in `apps/server/README.md`.

---

## 10. ✅ Backend — OpenAPI for `/v1`

- [x] Write `docs/api/finobix.openapi.yaml` covering auth, me, sms, transactions, captures, balances, summary, accounts, categories, category-rules, emails, email accounts, ai calls and admin AI settings. Follow `docs/api/itr.openapi.yaml` for style, and the problem+json error shape and `{ data, meta }` envelope from the API standard.
- [x] Add a contract test that loads the spec and checks a few live responses against it (for example with `ajv`). It runs only when `FINOBIX_TEST_MONGODB_URI` is set, like the other API tests.

---

## 11. 🔵 Built but not verified (owner involvement)

| Item | What's needed |
| --- | --- |
| Android redesign (`ui_reference` light theme) | Rebuild the dev client, then do a visual pass of all 10 screens on a real phone (Redmi 12 5G available). Fix overflow, clipped text and contrast. |
| Gmail connect (web Settings) | 🔒 Google Cloud OAuth client and consent screen; set `GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI` and `WEB_APP_ORIGINS`/`WEB_APP_URL`. Then connect a real mailbox and confirm bank alerts arrive as transactions. Restricted-scope verification / CASA is a client task. |
| Brainer AI routes | 🔒 In `/internal/brainer`, confirm `decisions.low` and `vision.low` point at the chosen model and set the monthly budget. Then run 10 real receipts and 10 pasted texts and tune the prompts in web **AI activity → AI settings**. |
| Production deploy | Server is on a Hostinger VPS at `https://finobix-api.k9arobix.com` (PM2, behind a Cloudflare Tunnel); settings are in the `.env` at the root of its checkout. The web app isn't deployed yet. CI/CD, monitoring and backups are deferred for now (see `progress.md`). |

---

## 12. Known small bugs (pick up when nearby)

- [x] Fixed for new AI-read rows. Previously, they could store a bank **name** ("Bank of Maharashtra") instead of the bank **code** ("BOM") in `institution`, which splits balances and account filters. Normalize to the code from `packages/constants` in `extraction.service.ts`.
- [ ] Merchant SMS deduplication needs a real anonymized payment SMS fixture. Merchant SMS (Razorpay, Jio, Paytm) can duplicate the bank's own debit SMS. Extend `findDuplicate` in `transactions.service.ts` for merchant senders. Add a parser test with a real anonymized sample first (see `AGENTS.md`).
- [x] Confirmed the existing login mode switch clears the previous error in `LoginScreen.tsx`.

---

## Checks before marking anything done

```bash
corepack pnpm typecheck                                   # all workspaces
corepack pnpm --filter @finobix/parsers test
node apps/server/scripts/check-storage-imports.js        # also runs inside the server typecheck and test
pnpm db:up
FINOBIX_TEST_MONGODB_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true' \
  corepack pnpm --filter @finobix/server test             # skips silently without the variable
corepack pnpm --filter @finobix/android typecheck         # Android items
```

Then tick the item in this file and add a dated line to `progress.md`.
