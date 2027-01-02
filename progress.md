# Finobix Stage 1 MVP — Progress

for now dont do this Infra / CI/CD / monitoring / backups	🔴 Not started	Only a local Docker MongoDB exists
QA / UAT	🔴 Not started	
Google Play & Google OAuth approvals	🔴 Not started	These are the critical-path external dependencies

Last updated: 23 Dec 2026

**Scope source of truth:** [`docs/SOW/sow.md`](docs/SOW/sow.md) v1.1.0 (draft). Stage 1 gets its data from **bank SMS on Android**, **Gmail on the web dashboard**, **manual entries**, and **receipt images or text that users drop in**. The Account Aggregator / bank API route is moved to Stage 2.

**Legend:** `[x]` done and verified · `[~]` partly done or unverified · `[ ]` not started

## Search that finds things · 2 Jan 2027

- [x] Transactions search (`finance/transaction-search.ts`): merchant, note, reference, bank, category, account, amount, range, date, several words, small typos. An amount shows exactly it first, then the closest.
- [x] Email and PDF text (`mail_search` collection, filled by the mail indexer): mail search and transaction search both use it, PDF matches first. Existing mail is indexed again by itself after the deploy.
- [~] Web page for it (highlights, counts, "more in all time"): in progress.
- Verification: 242 server tests (241 pass, 1 skipped); about 0.1 s or less per search with 5,000 mails and 5,000 payments on a local database. Scanned PDFs (pictures without text) are not searchable.

---

## Nothing from 1 December is lost: automatic mail and attachment retry · 2 Jan 2027

- [x] Failed attachments are downloaded again by themselves, old ones included: 5 tries (after 5, 20, 80 and 320 minutes), then once a day. When a file the AI reads arrives, the mail is read again. Files no longer in Gmail are marked `gone`.
- [x] Mail that fails to download is retried on every run with no limit on the list (it was cut at 5,000).
- [x] Mail moved out of Spam or Trash is downloaded. Every mailbox is listed once more to find mail missed earlier.
- [x] The AI retry also picks up mail whose last attempt ended with a server stop.
- Verification: 237 server tests (236 pass, 1 skipped). Not tested against a real mailbox.

---

## Accuracy: accounts, matching and totals · 23 Dec 2026 (branch `feat/accuracy`, not deployed)

- [x] Duplicates and references (`finance/transactions.service.ts`): equal payments with different bank references stay apart; both sides of a transfer are kept and linked.
- [x] My accounts (`accounts/`): saved accounts, suggested Gmail links, statement passwords per account; every clear transaction is attached to one.
- [x] Bill matching (`statements/bill-matcher.ts`, `assign.ts`): whole-statement assignment, learned senders, split and combined bills. Off by default (`BILL_MATCHING`); `hidden` runs it without showing users anything; the Bill column follows the switch.
- [x] Statements against transactions (`statements/reconcile.ts`): confirms and completes; missing payments are added only when the user agrees.
- [x] Totals: transfers and card bill payments are not spending; refunds lower it.
- [x] Screens: `/setup` after sign-up, Settings → My accounts, what is missing, transfers, refunds and automatic confirmations (with Undo) in the transaction drawer, foreign payments in their own currency, AI categorization switch. Android shows the same facts and the Undo.
- [~] `scripts/repair-accuracy.ts` for older records: not run on production.
- Verification: 186 server tests (185 pass, 1 skipped), 60 parser tests, four typechecks, web build, and 32 checks of the new screens in a browser with made-up data. The Android change is typechecked only. Not tested on real user data or with the real AI.

---

## Mail → bill accuracy fixes and advanced scanning · 11 Dec 2026

Why few bills were found for statement charges: a chain of text problems in the mail pipeline, not one cut-off.

- [x] Mail text: a "view in browser" plain-text part no longer hides the HTML receipt (`bodyText`); HTML text decodes every named entity, drops hidden preview padding and zero-width characters, collapses spaces, and puts table cells on their own lines. Big HTML bodies Gmail sends as a separate download are fetched.
- [x] Sorting: the AI sees the start of the mail plus its total lines (`classifyText`); a mail showing an amount with payment words, or a bill-like PDF, is read even when sorted as not finance (`looksLikePayment`).
- [x] Reading: the body no longer crowds out attachments (body ≤ 8k chars when attachments exist, attachments share the rest); long text keeps its start, its total lines and its end (`fitText`); the prompt asks for the final amount charged. The reader's type replaces a wrong "not finance" sort, never a user's correction (`userCorrected`).
- [x] A re-read mail corrects the transaction it added (unless the user confirmed it or chose its category) and is indexed again for statement matching.
- [x] `/advanced_scanning` (web, URL only) + `GET/POST /v1/advanced-scanning[/start|/stop]`: per user, 5 resumable steps — baseline bill coverage of every read statement → rebuild stored text from stored HTML (no Gmail; new R2 key `text.v2.gz`, old one deleted) and send mail that needs it back to the AI → wait for the mail pipeline and match index → match every statement's charges against mail again (the user's explicit request, while automatic matching stays paused) → compare with the baseline.
- Verification: server typecheck + storage import check, new tests `test/mail-text.test.ts`, `test/advanced-scan.test.ts`, full server suite, web typecheck and build.

---

## Bills for statement charges · 10 Dec 2026
- Every mail gets bill-matching keys without AI (`mail/match-index.ts`, background, newest first): amounts in body and PDF/text attachments, reference numbers, card last 4, sender domain, invoice links.
- `statements/bill-matcher.ts`: Pass A narrows by user, date window from the charge date (receipts −1/+10 days, bills that come first −35/+2), amount (±₹1, foreign ±5%, base+GST rows summed) or reference; Pass B scores 0–100 with reasons; Pass C asks the AI (`bill-verify.ts`) once per charge about all candidates ≥ 30, and its answer is checked against the mail before it can confirm (score ≥ 80 or same reference). User choices always win.
- Recheckable: per row ("Recheck now") and per statement ("Recheck all bills"); every statement is rechecked by itself every 6 hours, so mail indexed or read by the AI later is picked up (the AI is only asked again when a charge's candidates changed). Researchable: search the user's mail for a charge by words, dates and amount, then pick any mail as the bill.
- Web: Bill column (download / link / "n possible" / Find), side panel with all candidates, scores, reasons and AI verdict; coverage "x of y charges"; filters. Plan: `docs/plans/check_bills_in_mails_plan.md`.
- Fixed: statement POST routes had no JSON parser, so the statement password form could not work.

## Statement reading · 10 Dec 2026
- Every uploaded statement PDF is read row by row in the background (`apps/server/src/statements/`): 2–3 pages per AI call, two independent readings per chunk, up to 3 re-reads told exactly which check failed, single-page fallback, scanned pages via vision, password-locked PDFs ask for the password (saved encrypted, also tried on mail PDFs). Progress is saved per chunk, so restarts resume.
- Checks without AI: every amount must be printed on its page, rows ≥ date-and-amount lines per page, bank running balance, and opening ± rows = closing (card: previous balance + charges − credits = total due; HDFC's rupee-rounded total due accepted within ₹1).
- Statuses: verified / needs review (with the reasons and flagged rows) / needs password / failed (Retry). Existing uploads are queued on start.
- Web: status on the Statements tab; `/statements/:id` shows the summary, reconciliation and every row with its flags (owner's exception for the statement pages).
- Real run on four card statements (Axis Magnus, HDFC Infinia ×2, AMEX): all verified, 10 / 17 / 54 / 17 rows, totals reconcile.

## Full-mailbox store · 8 Dec 2026

Plan and owner decisions: [`docs/plans/full-mailbox-pipeline.md`](docs/plans/full-mailbox-pipeline.md). Behind `MAIL_PIPELINE_ENABLED` (default `false`). The old bank/receipt sync keeps running and still creates the transactions.

- [x] Phase 1, fetch and store. Every message since 1 Mar 2025 is listed page by page and resumes after a crash. After that, live sync uses Gmail `history.list`; when Gmail has forgotten the history point, the gap is listed again. Bodies up to 8 KB go in MongoDB `mail_messages`; bigger bodies (gzipped) and every attachment go to R2 through r2store. Attachments are content-addressed per user, and files over 25 MB are listed only. Spam, trash and drafts are skipped. Reconnecting a mailbox keeps its id (`mailboxId`) and its progress.
- [x] Phase 2, summarize and classify. Every message, 15 per Brainer `decisions.low` call: summary, isFinance, type, category, confidence. Users take turns; there is a per-user daily cap (`MAIL_AI_DAILY_LIMIT`). Temporary Brainer errors back off without using up attempts. Logged as `mail_classify` on the AI activity page.
- [x] Phase 3, extract. Finance mail is read in full via `decisions.medium` with the text of up to 3 attachments (PDF, DOCX, XLS, CSV, HTML, text): title, amount in paise or foreign amount, date, merchant, invoice and reference, GST, summary, ITR hint, whether money actually moved, and a check that the amount appears in the text. Locked PDFs are opened with the passwords saved in ITR Help → Settings (the mail shows "Locked PDF" with a Read again button otherwise). Scanned PDFs and photos (no text layer) go to Brainer `vision.medium`, like receipt captures; images are never written to the AI log.
- [x] Phase 3b, into the user's records (`mail/post.service.ts`). Each extracted payment becomes a transaction (`source: email`, same `sourceRef` as the old Gmail sync, status `needs_review`), or links to the one already there: same message read by the old sync, a reference or 10-minute SMS duplicate, or, for receipts and invoices, the same amount within ±3 days not already linked to other mail. Not added: bills that are due, quotes, statements, tax documents, amounts not written in the mail. With ITR Help on, bills, receipts, invoices, insurance, investment, subscription, statement and tax mail become standalone ITR bill candidates (attachments copied into ITR storage, else the body), which ITR's extractor reads and the matcher links. Marking a mail "not financial" removes the unconfirmed transaction and bills it added.
- [x] Phase 4, statement search. `GET /v1/mail/search` and the "Find the bill" box on the Mails tab, by amount (±0.5%), date (−7/+3 days) and narration text; foreign bills match as "approximate". Wired into ITR statement matching: after a statement is verified, each unmatched debit row (up to 2000) looks up its bill in stored mail and a confident hit becomes a bill candidate for the matcher (`InvoiceSearchService.stored`), before the Gmail search runs.
- [x] Phase 5, purge and UI. Delete non-financial mail (preview, batches, tombstones so it is never downloaded again, shared attachments kept); per-mail delete, "finance / not finance" corrections, reprocess. Mails tab: totals, per-mailbox download and AI progress, storage in the database and in R2, type filters, search, a mail drawer (summary, payment, text or sandboxed original, attachment download). Account deletion removes all stored mail and its R2 objects.
- Also fixed: `ai_rate` / `ai_settings` are created at startup (the 8 Dec "cannot create a new collection" failure), and the AI activity page no longer crashes on ITR or mail call kinds.
- Verification: server typecheck, storage import check, and 143 server tests passing (2 skipped), including `test/mail.test.ts` (12 tests: posting, linking to SMS and old-sync transactions, locked PDF, scan to vision, ITR bills, statement row → stored mail bill, `/v1/mail` responses against the OpenAPI spec). R2 round trip checked with the env credentials. Web typecheck and build pass. **Not yet run against a real Gmail mailbox:** set `MAIL_PIPELINE_ENABLED=true` on the server.
- `/v1/mail` is in `docs/api/finobix.openapi.yaml` (10 paths).
- Open: SOW change request; Gmail verification wording; Atlas Flex 5 GB watch; vision cost for scanned bills.

## Internal ITR prototype · 6 Dec 2026

- [x] Phase 0. Recorded scope and architecture decisions. The SOW change request is pending and `ITR_ENABLED` defaults to `false`. The imported reference directory stays local and git-ignored.
- [x] Phases 1–2. Added tenant-scoped Gmail discovery and attachment storage, bill scans and review, encrypted password settings, paise and foreign amounts, per-user Brainer usage, and a shared worker rate limit.
- [x] Phases 3–4. Added the streamed ZIP, matching against Finobix transactions, and manual decisions that survive reconciliation.
- [x] Phases 5–6. Added statement upload, email import, spreadsheet mapping, PDF parsing and balance checks. Local OCR feeds redacted images to Brainer vision when Tesseract and canvas are available. Added Find in email and explicit statement-row import.
- [~] Phase 7. Web UI built by Claude Code on 8 Dec at the owner's request: **ITR HELP** in the nav after Home (`/itr`, with Overview, Bills, Statements, Payment matches and Settings tabs) and the statement review page at `/itr/statements/:id`, covering every `/v1/itr` endpoint. The transaction drawer also has an ITR bill panel. Code: `apps/web/src/pages/itr/`, `components/itr/ItrUi.tsx`, `lib/itr.ts`. The web typecheck and build pass. **Not yet exercised against a live `ITR_ENABLED=true` API.** A live FY scan on a consented mailbox, the labelled-document accuracy run and release approvals remain pending.
- Verified against local MongoDB with Gmail and Brainer test doubles. Coverage includes two users with identical Gmail object IDs, ZIP integrity and paise totals, preserved match decisions, HDFC and ICICI XLS fixtures, a locked card PDF, real local OCR, SMS deduplication, and deletion of only the authenticated user's records and blobs.
- Review fixes (7 Dec): during a scan, user requests no longer get a `409` while the worker holds the per-user lease. The worker now yields after its current document, and bill edit / approve / reject and the ZIP export don't need the lease at all; review uses an optimistic check instead. Matching now runs automatically when a scan completes or a statement is parsed. Regression tests are in `apps/server/test/itr/work.test.ts`.
- Verification (7 Dec): server, contracts and Android typechecks, the storage import check, 115 server tests (2 skipped: the Brainer replica-set test needing `BRAINER_TEST_MONGODB_URI`, with a known legacy-index failure, and the OCR test needing `tesseract`) and 33 parser tests all pass. Run the API tests with `pnpm db:up`, then `FINOBIX_TEST_MONGODB_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true' pnpm --filter @finobix/server test`; without the variable they skip silently. `infra/docker/docker-compose.yml` raises `nofile` to 64000 because parallel test runs made local MongoDB crash with "Too many open files".
- Code: `apps/server/src/itr/`, `email/services/attachment.service.ts`, `shared/ai-rate.ts`, `packages/contracts/src/itr.ts`, tests in `apps/server/test/itr*`. Decisions D1–D10: `docs/decisions/itr-module.md`. Plan: `docs/plans/email-itr-integration.md`.

Remaining:

| Item | Owner |
| --- | --- |
| Click-through test of the ITR Help screens against a local `ITR_ENABLED=true` API | Owner + Claude Code |
| Seed Brainer routes (`node --env-file-if-exists=.env apps/server/scripts/seed-ai-routes.mjs`), raise the Brainer budget / OpenRouter key limit, set `ITR_AI_MONTHLY_USD`. This writes to the live Brainer DB, so it waits for the owner. | Owner + Claude Code |
| Live FY scan on a consented test mailbox; accuracy check on ~50 labelled documents | Owner + Claude Code |
| Install `tesseract` (and check `@napi-rs/canvas`) on the deploy image for scanned documents | Infra |
| SOW change request for ITR; Gmail consent / privacy-policy update for attachment reading | Client / owner |
| Open questions in plan §7: FY, tax regime, income documents, storing PDF passwords | Client |

Known limits (acceptable for the prototype): bill de-duplication re-reads all of the user's bills for the FY after each document (O(n²) per scan); one Gmail discovery job per server process; statement actions can still `409` while a long document processes, so the UI should retry; uploaded statements without an account mask de-duplicate only within the same file; `mail-itr/` is git-ignored reference code, to delete once the port is accepted.

---

## 1. Status at a glance

| Area | Status | Notes |
| --- | --- | --- |
| Scope & documents | 🟡 Partly done | The SOW is revised. PRD, FRD, TRD, NFR, UAT, client scope and `sow.pdf` still describe the AA route |
| Monorepo & tooling | 🟢 Done | pnpm + Turborepo, shared TypeScript packages |
| Shared packages (`contracts`, `constants`, `parsers`) | 🟢 Done for SMS + bank email | Parser tests pass (33 tests) |
| Backend (`apps/server`) | 🟢 Core API done | 12 API tests plus the copied Brainer and r2store tests pass. Not deployed. Real AI not yet configured |
| Android app (`apps/android`) | 🟡 Partly done | SMS sync, login, server-backed views and UI redesign to `ui_reference` light theme are built (`typecheck` passes). Pending: on-device UI QA after redesign, Share menu, offline queue, biometrics, Play release |
| Web dashboard (`apps/web`) | 🟢 Built & UI redesigned | Built from `web_ui_work.md` and restyled to `ui_reference` clean minimal responsive theme (light + dark, desktop/tablet/mobile verified). Pending: production deployment / `WEB_APP_ORIGINS` |
| Infra / CI/CD / monitoring / backups | 🔴 Not started | Only a local Docker MongoDB exists |
| QA / UAT | 🔴 Not started | |
| Google Play & Google OAuth approvals | 🔴 Not started | These are the critical-path external dependencies |

**SOW milestones**

- [~] **M1 — Kickoff & design:** the SOW is revised and the architecture is in place. Not yet done: the bank/sender list, sample data, and submitting the Play and Gmail approvals.
- [~] **M2 — Foundation:** backend, auth, core Android screens, web dashboard auth/shell and data protection are built (both UIs restyled to `ui_reference`). Biometrics and security hardening remain.
- [~] **M3 — SMS & email ingestion:** server ingestion, Android SMS upload, manual/image/text capture screens and web Gmail connect UI are built (`[ ]` Android Share menu, production Gmail OAuth verification).
- [~] **M4 — Insights:** API, Android Dashboard/Insights/Transactions/Review screens and Web Dashboard/Transactions/Review/AI Activity pages are built and restyled (`[~]` awaiting on-device Android UI QA).
- [ ] **M5 — QA, UAT & deployment**

---

## 2. What has been done

### 2.1 Scope and documents

- [x] Reviewed all Stage 1 docs (SOW, PRD, FRD, TRD, NFR, UAT, API standard, client scope).
- [x] Listed the items to verify with Android, Google and the client.
- [x] **SOW revised to v1.1.0 (draft)** in `docs/SOW/sow.md`:
  - [x] Replaced AA / bank-API linking with Android SMS reading and Gmail reading.
  - [x] Removed the **Bank Statement View** module, leaving 11 modules.
  - [x] Added Google Play SMS approval and Gmail restricted-scope verification as dependencies, each with a re-scope path if refused.
  - [x] Updated acceptance criteria, out-of-scope items, limitations and the warranty.
- [x] `docs/decisions/why-expo.md`: decision record for choosing Expo (React Native) over the RN CLI, Flutter, KMP or fully native apps.
- [x] Monorepo layout agreed: `apps/{server,web,android}` + `packages/*` + `infra/` + `docs/`.

### 2.2 Monorepo and tooling

- [x] pnpm workspaces (`nodeLinker: hoisted`, which React Native needs) and Turborepo.
- [x] Root scripts: `test`, `typecheck`, `android`, `android:apk`, `server:dev`, `server:start`, `db:up`.
- [x] `tsconfig.base.json`, `.env.example`, root `.gitignore` (covers secrets, generated Android code, APKs and uploads).
- [x] `README.md` and `AGENTS.md` at the root, plus `AGENTS.md` and `README.md` in each app.
- [x] `infra/docker/docker-compose.yml`: local MongoDB as a single-node replica set.

### 2.3 Shared packages

**`packages/contracts`**: Zod schemas shared by all apps

- [x] `Transaction`, `AccountBalance`, `TransactionSource` (sms / email / csv / manual / text / image), `PaymentChannel`, `AccountKind`.
- [x] Money is always integer paise.

**`packages/constants`**

- [x] 15 starter categories. The client still has to confirm the final list.
- [x] 13 Indian banks, each with SMS sender IDs and alert-email domains.

**`packages/parsers`**: rule engine, the same code on the phone and the server

- [x] Sender-ID handling (`VM-HDFCBK`, `AX-ICICIT-S`, …). Personal phone numbers are rejected.
- [x] Shared text parser that extracts amount, debit or credit, account or card last 4, channel (UPI, card, ATM, NEFT, IMPS, RTGS, auto-debit), counterparty or VPA, reference number and available balance.
- [x] Filters out OTPs, due reminders, "will be debited" notices, collect requests, failed or declined transactions and promos.
- [x] Handles SBI's format where the amount has no currency marker, and "Credit Card" wording that would otherwise flip the direction.
- [x] Bank alert email parser (`parseEmail`) and `isFinancialEmail`. `FINANCIAL_EMAIL_QUERY` limits the Gmail search.
- [x] Rule-based categorization, also used as the fallback when AI is unavailable.
- [x] De-duplication, latest balance per account, and period summary.
- [x] **20 Vitest tests pass.**

### 2.4 Backend (`apps/server`): Express 5 + MongoDB, built on amailer

Reused from the **amailer** starter:

- [x] `src/brainer/`, copied unchanged. All AI inference, budgets and capture go through it, plus the console at `/internal/brainer` (HTTP Basic auth when `ADMIN_PASSWORD` is set).
- [x] `src/r2store/`, copied unchanged. Private R2 storage, separated per user. A local-disk fallback is used in development only.
- [x] `src/email/`, refactored from amailer:
  - [x] OAuth, AES-256-GCM token encryption, token refresh and the Gmail message parser are reused.
  - [x] Changed to **`gmail.readonly`**. Each mailbox belongs to a Finobix user, and the signed OAuth state carries the user id.
  - [x] Sync searches only bank domains and payment subjects, so personal mail is never downloaded. It runs every 2 minutes and the first sync looks back 90 days.
  - [x] Removed compose, drafts, labels, projects and the assistant.
- [x] Startup and shutdown sequence and the storage-import rule check.

New modules:

- [x] **`auth`**:
  - [x] Register, login, logout and `/me`.
  - [x] Passwords hashed with scrypt.
  - [x] Opaque `fbx_` bearer tokens, stored only as a sha256 hash, with 90-day sliding expiry.
  - [x] Login rate limit.
- [x] **`finance`**:
  - [x] `POST /v1/sms/batch`: safe to resend. Drops OTPs and messages with no amount, parses with rules, records balances, merges duplicates, and queues unreadable messages for AI.
  - [x] Manual entries with `Idempotency-Key` (a reused key with a different body returns 409).
  - [x] Text and image captures (JPEG, PNG, WebP, HEIC up to 10 MB). Returns 202, then a background worker extracts the transaction with Brainer (`decisions.low` / `vision.low`) using a strict schema. The result is marked `needs_review`.
  - [x] Email ingestion: bank alerts are parsed by rules, merchant receipts go to AI.
  - [x] AI categorization of debits left `uncategorized`. A category the user chose is never overwritten, and rules stay in place when AI is unavailable.
  - [x] Transactions: list with cursor paging and filters (date, direction, category, source, status, search), get, edit (category, note, counterparty, confirming a review), and soft delete.
  - [x] `GET /v1/balances`, `GET /v1/summary`, `GET /v1/categories`.
  - [x] Worker claims use MongoDB leases, so several server processes are safe. Failures retry with backoff, up to 5 attempts.
- [x] **`shared`**: config validation, MongoDB connection, request id, CORS for the web app, problem+json errors, `{ data, meta }` responses, cursor helpers, blob store.
- [x] Every response follows `docs/api/API_ENGINEERING_STANDARD.md`.
- [x] **Tests:** 12 end-to-end API tests on real MongoDB, plus the copied Brainer and r2store tests (50 pass; 1 skipped needs a replica-set URI).
- [x] Smoke-tested the real server: health, categories, register, Brainer console. Checked that Brainer accepts all three AI request shapes.
- [x] `apps/server/README.md` lists every endpoint and the data flow.

### 2.5 Android app (`apps/android`): Expo SDK 58 / React Native 0.88

- [x] Expo app with a **local Kotlin module `sms-reader`**:
  - [x] Reads the inbox, and listens for new SMS while the app is open.
  - [x] Drops personal numbers inside Kotlin, so they never reach the app's JavaScript.
- [x] Disclosure screen before the SMS permission, as Google Play requires. It handles the denied and "don't ask again" cases.
- [x] Home screen:
  - [x] This month's spent and received totals.
  - [x] Balance cards showing when each balance was reported.
  - [x] Transactions with All / Spent / Received filters, pull to refresh, and tap to see the original SMS.
- [x] Reads 180 days of SMS on the phone. Live SMS update the list.
- [x] **Built by the other agent (reviewed):**
  - [x] Login and register screens, with "Skip for now".
  - [x] Token, device id, counters and upload point stored with `expo-secure-store`.
  - [x] SMS upload to `/v1/sms/batch`: oldest first, 500 per batch. It runs after login, after each scan, when a new SMS arrives, and on "Sync now".
  - [x] Settings screen showing the server's upload counts, pending messages, last error and sign-out.
  - [x] Replayed the app's exact requests against the real server. They match.
- [x] **APK builds:**
  - [x] `dist/finobix-sms-v0.1.1-universal.apk` (32 + 64-bit ARM) fixes "App not installed" on 32-bit phones.
  - [~] A newer APK built by the other agent is at `apps/android/android/app/build/outputs/apk/release/app-release.apk`. Not copied to `dist/`. Login in it is disabled because no server URL is set.
  - [~] Not yet confirmed installed and running on a real phone.

---

## 2.6 Update 28 Nov 2026 (parallel agents)

- **Web dashboard** was built by **Antigravity** from `web_ui_work.md` and reviewed by Claude: the demo/preview mode was removed (no sample data anywhere), a sign-out bug on a wrong password was fixed, and a live API check of every web call passes (CORS, auth, transactions, captures with real AI, account endpoints). Brainer routes `decisions.low` and `vision.low` were added (`google/gemini-2.5-flash`). Test accounts were deleted from the local database.
- **Real phone sync tested (Redmi 12 5G, local server):** the account was registered from the app. **443 bank SMS uploaded → 196 transactions, 7 balances.** Promotional senders (`-P`/`-G`), broker fund-balance notices and AutoPay-setup notices are now dropped on the phone and the server. Added Bank of Maharashtra, IPPB and India Post to `packages/constants`. Fixed payee extraction ("debited by Rs.. for UPI payment to X"): payee missing went from 155 to 6 of 196. Added `reparseSms()` plus `pnpm --filter @finobix/server reparse:sms` to re-run the rules over stored SMS after a parser change. Parser tests: 30 pass.
- Known follow-ups: AI-read rows use a bank name ("Bank of Maharashtra") instead of the code ("BOM"); merchant SMS (Razorpay/Jio/Paytm) can duplicate the bank's own debit SMS; the login screen keeps the old error message after switching to "Create account".
- **AI activity log (29 Nov):** every AI call is recorded per user in `ai_calls`: input (image bytes redacted), output, model, tokens, cost, latency and status. Entries are kept 90 days, and are included in export and account delete. API `GET /v1/ai/calls|/:id|/summary`; web page **AI activity** above Settings. Older calls were recovered with `apps/server/scripts/backfill-ai-calls.ts`, which matches Brainer's stored inputs to transactions and SMS: 170 of 176 recovered; the 6 left came from deleted test accounts.
- **Bank alerts from mobile numbers (29 Nov):** Bank of Maharashtra sometimes sends alerts from a plain mobile number, and the phone filter was dropping them. A phone-number SMS now passes only if it is a strict bank alert (masked account + debited/credited + amount + a known bank name), checked in Kotlin and in `packages/parsers`; it never goes to AI. Such transactions are **Needs review** and never update balances, because the sender can be spoofed. A one-time re-scan on the phone (`SMS_FILTER_VERSION`) picks up older ones. Also fixed: "Bal … DR" is read as a negative balance.
- **Admin AI settings (29 Nov):** admins (`ADMIN_EMAILS`) edit both system prompts and the category list from web **AI activity → AI settings**: rename, add a description hint, add custom categories, disable. One global record with version history and conflict protection. The JSON output format stays fixed in code. `/v1/categories` now serves the live list; web pickers use it. API: `GET/PUT /v1/admin/ai-settings`, `GET /v1/admin/ai-settings/history`.
- **Android tabs (29 Nov):** Dashboard · Review · (+) · Insights · Transactions, with the settings gear at the top. Settings has export (CSV/JSON), change password and delete account.
- Earlier note: `apps/web` belongs to that agent (see the ownership table in `AGENTS.md`).
- **Server:** added `POST /v1/me/password`, `GET /v1/me/export`, `DELETE /v1/me`, `GET /v1/accounts`, the `institution` / `accountLast4` filters on transactions, and per-user upload rate limits. Server tests: 58 pass, 1 skipped.
- **Android:** server-backed Home, transaction detail (category, note, delete), Add screen (manual / paste text / receipt image with `expo-image-picker`), Needs review list, session-expiry handling, category and period filters. Typecheck passes. The dev build is installed on a Redmi 12 5G (Android 15) and reaches the local server.

## 2.7 Update 30 Nov 2026 — UI redesign (`ui_reference` clean minimal responsive theme)

Redesigned all UI across **web (`apps/web`)** and **Android (`apps/android`)** to match the clean, minimal design system in `ui_reference/demo-fold-money` (`#F0F1F5` dotted canvas, `#FFFFFF` crisp hairline cards, `#E6E7EE` recessed pill trays, `#20294C` ink/primary, `#676B89` muted ink, `#42C251` positive accent, `#C72E35` debit/danger) while keeping 100% of existing API integrations, SMS ingestion, integer-paise money logic, and Finobix branding unchanged.

- [x] **Web design tokens & typography (`apps/web/index.html`, `apps/web/src/index.css`):** `DM Sans` + `Plus Jakarta Sans`, `.dottedBg`, tabular `.font-num`, hairline card/tray utilities (`.finobix-card`, `.finobix-card-elevated`, `.finobix-tray`), plus matching `.dark` mode palette.
- [x] **Web responsive layout shell (`apps/web/src/components/AppLayout.tsx`, `apps/web/src/App.tsx`):** Floating pill navbar (`lg:` >= `1024px`) with `FinobixBrandMark`, segmented nav tray, theme toggle pill, and profile dropdown; sticky header + slide-over drawer below `1024px`; updated `ProtectedRoute` loading skeleton.
- [x] **Web shared primitives & pages (`ui.tsx`, `Toast.tsx`, `AuthAmbientWaves.tsx`, `AuthPage.tsx`, `DashboardPage.tsx`, `TransactionsPage.tsx`, `TransactionDrawer.tsx`, `ReviewPage.tsx`, `AddPage.tsx`, `AiActivityPage.tsx`, `SettingsPage.tsx`, `EmailsSection.tsx`, `AiSettingsPanel.tsx`, `CaptureImage.tsx`):** Restyled all pages and modals (`CASH FLOW`, `SPENDING SUMMARY`, `RECENT TRANSACTIONS`, month-grouped ledger); preserved the landing-page animated currency notes (`$`, `₹`, `£`, `€`), ribbons, and orbital emblem exclusively in `AuthPage` / `AuthAmbientWaves`, recolored to the new `ui_reference` light/dark palette.
- [x] **Web responsive & build verification:** `@finobix/web` typecheck and Vite production build pass; Playwright visual check passes across desktop (`1440x900`), laptop (`1024x768`), tablet (`768x1024`), mobile (`390x844`), and dark mode with zero errors and zero horizontal overflow.
- [x] **Android theme tokens & shared UI (`apps/android/src/theme.ts`, `App.tsx`, `TabBar.tsx`, `ui.tsx`, `CloudTransactionRow.tsx`, `AccountActions.tsx`):** Converted from dark `#0C0D10`/`#F25C19` theme to `ui_reference` light palette (`StatusBar` `style="dark"`, circular `FinobixEmblem` in `#E6E7EE` tray, recessed `TabBar`, crisp bottom-sheet `CategoryPicker`, cards, chips, and modals) with zero added native dependencies.
- [x] **Android native screens (all 10 screens):** Restyled `LoginScreen`, `PermissionScreen`, `DashboardScreen`, `HomeScreen`, `InsightsScreen`, `ReviewScreen`, `AddScreen`, `SettingsScreen`, `TransactionScreen`, and `TransactionsScreen` preserving SMS/API/navigation/export logic intact; `@finobix/android` typecheck passes.
- [~] **Android physical device / APK UI verification:** Pending on-device visual pass after rebuilding the dev client with the new light minimal theme.

## 2.8 Update 7 Dec 2026 — payee rules, retention, and Android

- [x] Payee categories now apply to new transactions and eligible historical matches. SMS re-parsing and AI leave user-selected categories intact. Existing web Settings and transaction drawer passed local Playwright verification.
- [x] Finance retention purges 30-day soft deletes and their receipt images. Raw message body expiry is configurable and defaults to keeping bodies. Client approval is pending for the retention period.
- [x] The Finobix OpenAPI contract covers the public non-ITR API and validates live responses in MongoDB-backed tests.
- [~] Android share intake, SQLite offline queue, biometric lock, authenticated receipt viewer, and release hardening are implemented. The native manifest and production JavaScript bundle were checked. Gallery, Messages, airplane mode, biometrics, and receipt viewing still need device QA.
- [~] Android 1.1.0 uses version code `2`. Gradle produced debug and standalone QA APKs. The QA APK is `dist/finobix-v1.1.0-qa-universal.apk`, signed with the existing debug key. Production signing, Play listing work, and live login verification need the owner.
- [x] New AI-extracted bank names are normalized to institution codes. The existing login mode switch already clears stale errors. Merchant SMS deduplication still needs an anonymized payment SMS sample.
- [x] Workspace typecheck, parser tests, storage import check, and MongoDB-backed Finobix server tests passed.
- [ ] The separate optional Brainer replica-set test failed because the legacy TTL index remained. The copied Brainer module needs owner follow-up.

## 3. Known issues (fix next)

- [x] **Android — logout throws.** Fixed: an empty body returns `undefined`.
- [x] **Android — field errors are hidden.** Fixed: reads `errors[0].message`.
- [x] **Android — SMS can be silently lost on the first sync.** Fixed: sync reads the inbox oldest first in pages of 1,000 (native `getMessages(since, limit, oldestFirst)`).
- [~] **Android — no server URL.** For local testing: `apps/android/.env` = `EXPO_PUBLIC_API_URL=http://127.0.0.1:4000` with `adb reverse tcp:4000 tcp:4100` (port 4000 on this machine is used by another project) and a dev build. Still needed for release: an https URL.
- [x] **Shared rule duplicated.** Fixed: `shouldIngestSms()` in `packages/parsers`, used by the server and the app.
- [ ] **Old APK and the agent's APK not reconciled.** Rebuild one release APK with the server URL and put it in `dist/`.
- [~] **AI in memory mode.** Test credentials are now in the root `.env` (`BRAINER_MODE=production`, Atlas for Brainer, OpenRouter). Routes still need checking in `/internal/brainer`.

---

## 4. What is left to complete the project

### 4.1 Client inputs and approvals (critical path — start now)

- [ ] Client approves **SOW v1.1.0**, and a revised quotation if the commercials change.
- [ ] Regenerate `docs/SOW/sow.pdf` from v1.1.0.
- [ ] Client confirms the **launch bank / card issuer list** for SMS.
- [ ] Client confirms the **email sender list** (banks, billers, merchants).
- [ ] Client provides **anonymized real SMS and email samples** for every supported bank and sender.
- [ ] Client confirms the **starter category list**.
- [ ] Client confirms the **LLM provider** and that sending masked transaction text to it is allowed.
- [ ] Client sets up a **Google Play developer account**, and we submit the **SMS Permissions Declaration** (with permission rationale, demo video and privacy policy).
- [ ] Client sets up a **Google Cloud project**: OAuth consent screen, Gmail API, **restricted-scope verification and CASA security assessment** for `gmail.readonly`.
- [ ] **Privacy policy and consent notice** (DPDP Act 2023): what is read, why, retention, deletion and the grievance contact.
- [ ] Agree the warranty window, test device matrix (minimum Android version, devices), browsers, RPO/RTO and the availability target.

### 4.2 Credentials and environment

- [ ] Move amailer's values into Finobix's variable names: `BRAINER_MONGODB_URI`, `BRAINER_OPENROUTER_API_KEY`, `BRAINER_PAYLOAD_SECRET`.
- [ ] Set `BRAINER_MODE=production`. In `/internal/brainer`, choose models for **decisions → low** and **vision → low**, and set the monthly budget.
- [ ] R2 bucket and keys: `R2_BUCKET`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`.
- [ ] Google OAuth: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`.
- [ ] `EMAIL_ENCRYPTION_SECRET` (≥ 32 chars) and `ADMIN_PASSWORD`.
- [ ] Test the AI extraction prompts on real receipts and bills, and tune them.

### 4.3 Android app — features & remaining work

- [ ] Fix the known issues in §3 (logout 204, field errors, 5,000-message limit, server URL).
- [~] **Manual expense / income entry** screen: amount, spent or received, date, category, merchant, note. Calls `POST /v1/transactions` with an `Idempotency-Key` (built in §2.6, UI restyled in §2.7; `typecheck` passes, pending on-device UI QA).
- [~] **Drop an image:** gallery and camera (`expo-image-picker`), upload to `POST /v1/captures/image`, then poll `GET /v1/captures/:id` (built in §2.6, UI restyled in §2.7; pending on-device UI QA).
- [~] **Drop text:** paste box, calling `POST /v1/captures/text` (built in §2.6, UI restyled in §2.7; pending on-device UI QA).
- [ ] **Android Share menu:** receive shared images and text from other apps (WhatsApp, Gallery, Messages). Needs a share-intent config plugin.
- [~] **"Needs review" list:** confirm or edit AI-read transactions (`PATCH status: confirmed`) (built in §2.6, UI restyled in §2.7; pending on-device UI QA).
- [~] **Show server data when signed in:** transactions, balances and summary from the API, so manual entries, captures and Gmail transactions appear on the phone too (built in §2.6, UI restyled in §2.7; pending on-device UI QA).
- [~] **Category override** from the app (`PATCH categoryId`) (built in §2.6, UI restyled in §2.7; pending on-device UI QA).
- [~] **Expense statement filters:** category, period, account (SOW module 8) (built in §2.6, UI restyled in §2.7; pending on-device UI QA).
- [ ] **Offline queue:** local SQLite (`expo-sqlite`) for manual entries and captures made offline; sync when back online.
- [ ] **Biometric login** with `expo-local-authentication` (SOW module 2). Choose the fallback when there are no biometrics: device PIN or password.
- [~] Session expiry handling and a "signed out" message (built in §2.6, UI restyled in §2.7; pending on-device UI QA).
- [ ] Security hardening: `FLAG_SECURE` on sensitive screens, no tokens in logs, check what is backed up.
- [ ] App icon, splash screen, app name and version.
- [ ] Production signing keystore (stored safely, not in git), and a release build for Play (`.aab`).
- [ ] Play listing: Data Safety form, Financial Features declaration, screenshots.
- [ ] Test on the agreed devices, including Xiaomi, Oppo and Vivo, which kill background apps.

### 4.4 Web dashboard (`apps/web`)

- [x] Scaffold React + Vite in `apps/web` (built cleanly with Finobix Tailwind + `ui_reference` minimal components; typecheck + Vite build pass).
- [x] Login and register (standard web auth; live API checked in §2.6, restyled & Playwright verified in §2.7).
- [~] **Connect Gmail:** button → `POST /v1/email/accounts/oauth-url` → Google → back to `/settings?gmail=connected`; list, sync and disconnect mailboxes (UI built & restyled in `EmailsSection.tsx`; awaiting Google OAuth verification / production mailbox test).
- [x] **Combined balance dashboard** with "as of" times (SOW module 5; live API checked in §2.6, restyled & Playwright verified in §2.7).
- [x] **Transactions / expense statement** with category, period and account filters, and search (SOW module 8; live API checked in §2.6, restyled & Playwright verified in §2.7).
- [x] Category override, notes and the "needs review" queue (live API checked in §2.6, restyled & Playwright verified in §2.7).
- [x] Manual entry and image/text capture upload on the web (live API checked in §2.6, restyled & Playwright verified in §2.7).
- [x] Monthly summary and spend by category (charts; `DONUT`/`BAR` summary restyled & Playwright verified in §2.7).
- [~] Set `WEB_APP_ORIGINS` / `WEB_APP_URL` for CORS and the OAuth redirect (local dev CORS verified in §2.6; production URLs pending deployment).

### 4.5 Backend — remaining work

- [ ] Shared `shouldIngestSms()` in `packages/parsers`, used by both server and app.
- [ ] **Parser coverage:** add a test for every real sample, for each launch bank (debit, credit, UPI, card, ATM, NEFT/IMPS, auto-debit, balance alert) and each bank email format.
- [ ] Optional **CSV import** in one agreed format (SOW module 6), only if the client confirms.
- [ ] **Account management:** change password, delete account and all data (DPDP), export data.
- [ ] **Data retention:** delete raw SMS and email after N days if the client requires it; purge soft-deleted transactions.
- [ ] Re-parse job: re-run `parsers` over stored raw messages after parser updates.
- [ ] Rate limits on upload endpoints, per user.
- [ ] Field-level encryption for raw message bodies, if the data-protection review asks for it.
- [ ] Role-based access for support / admin users (SOW module 10); currently there is only the end-user role and the admin console password.
- [ ] OpenAPI spec for `/v1` (the API standard asks for contract-first) and contract tests.
- [ ] Decide production runtime: currently `node --import tsx`. Option: bundle with esbuild.

### 4.6 Infrastructure, operations and security (SOW module 10)

- [ ] Choose hosting and region (the client pays): MongoDB Atlas (replica set), R2 bucket, Node host.
- [ ] **Separate environments:** dev, staging, production, each with its own database, bucket, Brainer budget and OAuth client.
- [ ] HTTPS and a domain for the API (and the web app). Update the OAuth redirect URI.
- [ ] **CI/CD** (GitHub Actions):
  - [ ] typecheck, parser tests, server tests with a Mongo service, and the storage-import check;
  - [ ] Android APK/AAB build (EAS or Gradle);
  - [ ] deploy server and web.
- [ ] **Monitoring:**
  - [ ] health checks (`/healthz`), logs (pino) and OpenTelemetry (`OTEL_EXPORTER_OTLP_ENDPOINT`);
  - [ ] alerts on sync failures, the extraction failure rate, Brainer `capture_failed` events and budget.
- [ ] **Backups:** Atlas backups with the agreed RPO/RTO, plus one test restore that is documented.
- [ ] Key management: where secrets live (secret manager), and a rotation plan for `EMAIL_ENCRYPTION_SECRET` and `BRAINER_PAYLOAD_SECRET`.
- [ ] Security review: OWASP API top 10, dependency audit, and checks that no tokens or message bodies end up in logs.

### 4.7 Documentation to update

- [ ] Rewrite the **PRD, FRD, TRD, NFR and UAT** docs and `client-scope/client_scope.md` for the SMS + email scope (they still describe AA).
- [ ] Architecture and database design document (collections: `users`, `sessions`, `transactions`, `raw_messages`, `captures`, `balances`, `email_accounts`, plus Brainer's).
- [ ] Deployment and environment configuration notes (a handover deliverable).
- [ ] Update `docs/README.md` index (it links `contributing/CONTRIBUTING.md`; check the path).
- [ ] Commit the work: nothing is committed yet. Use a feature branch, then open a PR.

### 4.8 QA, UAT and handover (M5)

- [ ] QA test plan using representative SMS and email samples, mapped to the SOW §7 acceptance criteria.
- [ ] Reconcile parsed records against the samples, and measure categorization accuracy.
- [ ] Device matrix testing (Android versions, phone makers) and browser testing.
- [ ] Load test: SMS batch, list and summary at the expected user count.
- [ ] UAT with the client, then written sign-off (email or signed UAT report).
- [ ] **Handover package:**
  - [ ] Android build;
  - [ ] production web dashboard and backend;
  - [ ] source repository;
  - [ ] architecture and database docs;
  - [ ] deployment notes;
  - [ ] QA/UAT summary;
  - [ ] list of supported SMS and email templates.

---

## 5. Risks to watch

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Google Play rejects the SMS permission | No SMS reading in the Play build | Apply early with a strong rationale. The SOW fallback is email plus statement / CSV import |
| Gmail restricted-scope verification is slow or costly (CASA) | Email limited to 100 test users | Start in week 1. Fallback: a forwarding inbox the user sends bills to |
| Banks change SMS formats | Missed transactions | AI fallback for unparsed messages, and a re-parse job. Parser updates count as maintenance |
| Newer Android versions hide OTPs or restrict background SMS access | Gaps in data | Already exclude OTPs, and sync when the app opens. Test on target devices |
| AI cost and budget | Extraction pauses | Brainer budget caps, and rules run first, so AI is a fallback only |

---

## 6. How to run what exists

```bash
corepack enable && pnpm install
pnpm test && pnpm typecheck

# Server
pnpm db:up && cp .env.example .env
pnpm server:dev                      # http://127.0.0.1:4000

# Server API tests
docker run -d --rm --name finobix-test-mongo -p 127.0.0.1:27027:27017 mongo:7
FINOBIX_TEST_MONGODB_URI=mongodb://127.0.0.1:27027 pnpm --filter @finobix/server test

# Android
pnpm android                         # dev build on a USB-connected phone
pnpm android:apk                     # release APK
adb install -r dist/finobix-sms-v0.1.1-universal.apk
```
