# Plan: bring mail-itr's email, ITR and statement processing into Finobix

Status: **implemented as an internal prototype** behind `ITR_ENABLED` (see [`docs/decisions/itr-module.md`](../decisions/itr-module.md) and `progress.md`). The open questions in §7 and the SOW change request are still pending · Written 6 Dec 2026 · Owner: Claude Code (server, packages, docs) · UI: Antigravity (`apps/web`)

Implementation is available as the internal, default-off prototype. The decision record and web handoff describe the implemented contract and release dependencies. [Decisions](../decisions/itr-module.md) · [OpenAPI](../api/itr.openapi.yaml) · [Web handoff](../../web_ui_work.md#6e-itr-documents-and-statement-reconciliation)

Source being merged: `mail-itr/server/src/email/**` (about 13k lines including tests), plus its two design docs:
`mail-itr/itr_statements_plan.md` (bills → ITR bundle) and `mail-itr/statement_reconciliation_plan.md` (statements ↔ bills).

---

## 0. Before any code: scope

The current SOW v1.1.0 **excludes** most of this feature:

- §10 Other exclusions: "parsing of email attachments, including password-protected PDF statements; parsers for arbitrary PDFs"
- §10 Stage 2: "bill capture with OCR and missing-bill reminders; credit-card statement aggregation"
- §2 module 4 limits email to "the agreed list of senders". ITR discovery searches far wider (invoice / receipt / Form 16 / premium …).

So this is a **Change Request (SOW §9)**: a new module "ITR documents & statement reconciliation", with its own price and time. It also changes the Gmail verification story: we'd be reading attachments and non-bank mail, and the Google security assessment and privacy policy have to say so. **Get the CR approved, or label this an internal prototype behind a feature flag, before Phase 2 ships to users.**

---

## 1. What exists on each side

| Capability | Finobix `apps/server` today | mail-itr `server` |
| --- | --- | --- |
| Tenancy | Multi-user (`userId` on every row, bearer auth) | **Single user**: no `userId`; settings, passwords and runs are global |
| Gmail OAuth, token encryption, refresh | ✅ `gmail.readonly`, state signed with userId | ✅ same code plus send / modify scopes |
| Sync | Query window: only bank / payment mail, never stored, handed to `finance.ingestEmails` | Full mailbox via `historyId`; every message, body and attachment row stored |
| Message store | ❌ (only `raw_messages` for parsed financial mail) | `email_messages`, `email_attachments`, bodies gzipped to R2 |
| Attachments | ❌ not fetched | `getAttachmentBytes`, R2 copy, on-demand fetch |
| AI classification of all mail | ❌ | `intelligence.service.ts` (7 categories, summaries, tasks) |
| Compose / drafts / labels / projects / assistant | ❌ removed on purpose | ✅ |
| ITR pipeline: discovery → PDF / DOCX / vision text → extraction → checks → dedupe → review → ZIP | ❌ | ✅ (`expense-*.ts`, `document.service.ts`, `expense.worker.ts`) |
| Statement upload (PDF / XLS / XLSX / CSV) + matching to bills | ❌ | ✅ (`statement-*.ts`, `statement.worker.ts`) |
| API format | `ok()` / `ApiError` / `parse()`, problem+json, cursor paging | Raw JSON, `{ error }`, page numbers |
| Money | Integer **paise** | Rupee **floats** (`total: number`, rounded to 2 dp) |
| Storage | r2store `files` domain, `tenantId = userId`, local-disk fallback in dev | r2store `email` domain, GridFS fallback |
| `brainer/`, `r2store/` | Identical (`diff -rq` shows only notes files differ) | Identical |

---

## 2. Decisions (recommendations; confirm the ones marked ❓)

**D1. ❓ What "all email" means.** Recommended: **all connected mailboxes and all ITR-relevant mail, not the whole inbox.**
Do not port the full-mailbox sync, the inbox UI, compose, drafts, labels, projects, the assistant or classifying every email. Reasons: Finobix is `gmail.readonly` by design; the SOW promises users that only financial mail is read; storing every user's whole mailbox is a large privacy and DPDP liability; and classifying every email costs about $0.0005 × all mail × all users. ITR discovery works without it: mail-itr already finds candidates with a Gmail search plus attachment-filename and sender rules, and the `ai.categories` source is only one of four.
If the client actually wants a full mail client inside Finobix, that's a separate, much larger CR (scope, Gmail scopes, storage cost). Decide this first, because it changes Phases 1–2.

**D2. Separate `itr` module.** Following AGENTS.md ("build features as separate modules"):
- `apps/server/src/email/`: grows a slim message store and attachment access (Phase 1). It stays the only code that talks to Gmail.
- `apps/server/src/itr/` (new): bills, documents, extraction, statements, reconciliation, export. It talks to Gmail only through an interface the email module exposes.
- Routes: `/v1/itr/...`, behind `requireUser`.

**D3. Everything is per user.** Every new collection gets `userId`, and every query and unique index starts with it (`{ userId, attachmentId }`, `{ userId, sha256 }`, `{ userId, dedupeKey }`). Per-user data that's global today:
- ITR settings: sender domains, section rules, merchant aliases, column-mapping fingerprints
- saved PDF passwords (encrypted with the email module's `CryptoService`)
- scan runs and their counters

**D4. Money in paise.** The model still returns rupee numbers; converting to paise happens in the validation step (`Math.round(x * 100)`, with grounding checks on the original string). Stored fields become `totalPaise`, `subtotalPaise`, `cgstPaise` and so on. Foreign bills reuse `ForeignAmount` from `finance/models.ts`: no automatic FX conversion, the same rule as 6d in `web_ui_work.md`. mail-itr's RBI-rate conversion is dropped, or becomes a flagged suggestion only. Port `expense-precision.test.ts` and extend it for paise.

**D5. Match bills against Finobix transactions, not only uploaded statements.** This is the main gain from merging. Finobix already holds bank debits from SMS and email (`transactions`, with `reference`, `counterparty`, `accountLast4`, `channel`). `statement-match.service.ts` scores (transaction, bill) pairs. Give it a source adapter so it can match:
1. `transactions` rows (sms / email / manual): available with no upload at all;
2. uploaded statement rows (`itr_statement_txns`), as in mail-itr.

Uploaded statement rows that aren't already in `transactions` can later be offered as a **CSV/XLS import** into finance. That covers SOW module 6, "limited CSV import". Dedupe against SMS rows with the existing `@finobix/parsers` de-duplication.

**D6. Storage only through r2store.** No GridFS. Add an `itr` grant on the `files` domain, or a separate `itr` domain (decide with the r2store config), with `tenantId = userId`. Keys:
- `itr/docs/<expenseId>/<file>`: original attachments
- `itr/text/<attachmentId>.txt.gz`: extracted-text cache
- `itr/statements/<id>/<file>`: statement originals

Extend `shared/blob-store.ts`, which has the local-disk fallback for dev, rather than copying `attachment.service.ts`'s storage code. `scripts/check-storage-imports.js` must keep passing.

**D7. AI through Brainer, logged per user.** mail-itr needs routes Finobix hasn't configured: `decisions.medium` (Haiku 5.5, strict schema), `vision.medium`, and `text.high` (Sonnet 5.5 escalation). Port `seed-itr-routes.mjs` as `apps/server/scripts/seed-itr-routes.mjs`. Raise the Brainer monthly budget (the cost estimate is about $2–5 per user per FY, so it needs a per-user cap). Add `itr_extract`, `itr_statement` and `itr_tiebreak` to `AiCallKind` and write `ai_calls` rows, so the AI activity page shows ITR calls too. Never send passwords, PAN or tokens to a model; this is already true in mail-itr, so keep its tests.

**D8. Fair workers.** mail-itr's worker pool assumes one user. With many users, one user's 1,000-document scan must not starve everyone else's SMS AI queue. Claim round-robin by `userId` (or cap in-flight items per user, e.g. 4), keep the AIMD back-off, and share one global RPM token bucket with the finance worker.

**D9. Disconnect and deletion.**
- Disconnecting a mailbox stops discovery. Extracted bills and stored originals stay, because they are the user's records, until the user deletes them. Say so in the consent text.
- `DELETE /v1/me` deletes all `itr_*` rows and R2 objects through a new `UserDataProvider`.
- Export includes bills and statement transactions as JSON (not the binaries).

**D10. New dependencies** (in `apps/server`):
- `unpdf`, `mammoth`, `archiver`
- `@napi-rs/canvas`: native; check it installs on the deploy image, and only scanned PDFs need it
- `xlsx` from the SheetJS CDN tarball (the npm copy is outdated). Check that pnpm accepts the tarball URL with `nodeLinker: hoisted`.

---

## 3. File map (mail-itr → Finobix)

`copy` = small edits only · `adapt` = add `userId`, paise and API standard · `drop` = not brought over (see D1)

| mail-itr `server/src/email/` | Destination | Action |
| --- | --- | --- |
| `services/gmail.service.ts` | `email/services/gmail.service.ts` | Add only `getAttachmentBytes` and `searchRemoteMessageIds`. No send / modify / trash |
| `services/sync.service.ts` | n/a | **drop**; keep Finobix's query-window sync |
| `services/attachment.service.ts` | `email/services/attachment.service.ts` | adapt: bytes via Gmail + BlobStore; per-user tenant |
| `services/sanitize.service.ts` | already in Finobix | none |
| `services/context.service.ts`, `intelligence.service.ts`, `prompts/index.ts` | n/a | **drop** (classification of all mail and the assistant). Keep the *idea* of attachment filenames as a discovery signal |
| `controllers/email.controller.ts`, `routes/email.routes.ts` | n/a | **drop** (inbox, compose and so on). Rewrite the needed endpoints in Finobix style |
| `models/collections.ts` | `itr/models.ts` + `email/models.ts` | adapt: `itr_bills`, `itr_runs`, `itr_statements`, `itr_statement_txns`, `itr_settings`, `email_messages_lite`, `email_attachments`. All indexes start with `userId` |
| `models/expense.types.ts`, `statement.types.ts` | `packages/contracts/src/itr.ts` (DTOs + zod) + `itr/models.ts` (Mongo docs) | adapt: shared DTOs so web and Android can import them |
| `prompts/expense.ts`, `prompts/statement.ts` | `itr/prompts/` | copy |
| `services/document.service.ts` | `itr/services/document.service.ts` | copy plus a BlobStore text cache |
| `services/expense-discovery.service.ts` | `itr/services/discovery.service.ts` | adapt: Gmail query + filename + sender sources; no `ai_category` |
| `services/expense-extractor.service.ts` | `itr/services/extractor.service.ts` | adapt: per-user `ai_calls` logging |
| `services/expense-validation.ts`, `expense-dedupe.ts` | `itr/services/` | copy plus paise conversion |
| `services/expense.service.ts` | `itr/services/bills.service.ts` | adapt: `userId` everywhere, per-user settings and passwords |
| `services/expense-export.service.ts` | `itr/services/export.service.ts` | adapt (paise → ₹ formatting only in CSV) |
| `services/statement-parser.service.ts`, `statement-files.ts` | `itr/services/` | adapt: BlobStore, no GridFS |
| `services/statement-match.service.ts` | `itr/services/match.service.ts` | adapt: source adapter for Finobix `transactions` (D5) |
| `services/statement.service.ts` | `itr/services/statements.service.ts` | adapt |
| `workers/expense.worker.ts`, `statement.worker.ts` | `itr/workers/` | adapt: fair per-user claims (D8) |
| `controllers/expense.controller.ts`, `statement.controller.ts`, `routes/expense.routes.ts` | `itr/routes.ts` | **rewrite** with `ok()`, `ApiError`, `parse()` and cursor paging |
| `scripts/seed-itr-routes.mjs` | `apps/server/scripts/` | copy |
| `test/expense-documents`, `expense-pipeline`, `expense-precision`, `statement-parser`, `statement-match`, `helpers/pdf.ts` | `apps/server/test/itr/` | copy, then fix imports, `userId` and paise |
| `test/expense-api.test.ts` | `apps/server/test/itr.api.test.ts` | rewrite against `/v1/itr` with two users (tenant isolation) |

---

## 4. Phases

Each phase ends with `pnpm --filter @finobix/server typecheck` and `test` green, and with `progress.md` updated.

| # | Scope | Done when |
| --- | --- | --- |
| **0** | Housekeeping. Keep `mail-itr/` out of git (it is untracked and holds `.env` and `.npm-cache`); add it to `.gitignore` until the port is done, then delete it or move it outside the repo. Get the CR (§0) and D1 answered. Record decisions D1–D10 in `docs/decisions/itr-module.md` | Decisions recorded; CR status known |
| **1** | **Email foundation.** `gmail.getAttachmentBytes` / `searchRemoteMessageIds`. A slim per-user message store (metadata, sanitized body, attachment refs, only for messages that become ITR candidates). `attachment.service` on BlobStore. Email module exposes `EmailSource` (`search(userId, query)`, `getMessage`, `getAttachment`) to `itr` | A test fetches one attachment per user through BlobStore; user A can't reach user B's |
| **2** | **Bill pipeline (server).** `itr` module, collections, discovery, `document.service` (PDF text, DOCX, HTML, saved passwords), extraction, validation, paise, dedupe, fair worker, Brainer route seed, `ai_calls` logging. Endpoints: `POST /v1/itr/scan`, `GET /v1/itr/scan/status`, pause / resume / stop / retry, `GET/PATCH /v1/itr/bills[/:id]`, approve / reject / reextract / unlock, `GET/PUT /v1/itr/settings` | Ported pipeline and document tests pass; a two-user API test passes; one real FY scan on a test mailbox gives `extracted` / `needs_review` items with reasons |
| **3** | **Export.** ZIP (per-section folders, `ledger.csv`, `summary.csv`, `needs-review.csv`), streamed, never stored | ZIP opens cleanly; amounts in the CSVs match paise totals |
| **4** | **Reconciliation against Finobix transactions** (D5): match bills to SMS / email / manual debits; `bill.payment`; transaction ↔ bill link; review endpoints | Fixtures for exact, reference, foreign, split, refund, tie and cross-FY cases pass; re-running keeps user decisions |
| **5** | **Statement upload.** PDF / XLS / XLSX / CSV upload (multer, which Finobix already uses), header detection, column mapping, balance checks, PDF AI parsing with grounding, `import-from-email`, matching on statement rows too | HDFC / ICICI XLS and a locked card PDF parse and pass balance checks |
| **6** | **Vision and extras.** Scanned PDFs and images via `vision.medium`, "Find in email" for No-bill rows, optional import of statement rows into `transactions` | Image receipts extract; imported rows don't duplicate SMS rows |
| **7** | **UI brief + QA.** Add §6e to `web_ui_work.md` for Antigravity (below). Measure accuracy on about 50 labelled real documents before turning on bulk approve | UI agent confirms; accuracy numbers recorded in `progress.md` |

Phases 2 and 4 are the core value. Phase 5 can be left out if the client only wants bills plus SMS matching.

---

## 5. Web UI brief (for `web_ui_work.md` §6e, written when the Phase 2 API lands)

Antigravity owns `apps/web`. Claude only adds the contract.

- New nav item **ITR** with tabs **Bills | Statements | Settings**, porting the layout from `mail-itr/client/src/modules/email/components/itr/*` to the Finobix `ui_reference` theme:
  - **Processing panel:** live counts, progress, ETA, cost; Scan FY / Pause / Resume / Retry
  - **Bills table** with filter chips
  - **Bill drawer:** document preview, editable fields with source quotes, Approve / Reject / Unlock
  - **Summary per ITR section**
  - **Export ZIP**
- In the transaction drawer: "Bill: AWS INV-889 ✓" / "No bill found", with a link to the ITR tab.
- Amounts come as paise and `ForeignAmount`, the same display rules as 6d.
- Android: nothing in this plan. A read-only ITR summary can follow later.

---

## 6. Risks

| Risk | Mitigation |
| --- | --- |
| Gmail verification / security assessment now covers attachment reading | Update the data-flow description and privacy policy before submission (SOW §11) |
| Extraction errors end up in someone's tax filing | Code checks gate everything; nothing exports unless approved; the ITR section is a suggestion, labelled "confirm with your CA" |
| Locked PDFs need PAN or DOB as passwords | Encrypted, per user, never sent to AI, deletable in Settings; user opt-in |
| Cost per user is unbounded | Per-user monthly AI cap; scan only after an explicit "Scan FY" click; text cache prevents re-runs |
| `@napi-rs/canvas` native build on the deploy target | Only needed for scanned PDFs; feature-detect and mark those `needs_review` if it's missing |
| Two copies of r2store / brainer drift | They're identical now; don't edit either, and delete `mail-itr/` after Phase 7 |

## 7. Open questions for the client / owner

1. D1: is "all email" a full mail client, or all ITR-relevant mail? (Recommended: the latter.)
2. CR: approve ITR + statements as a paid change, or keep it an internal feature-flagged prototype for now?
3. Which FY first (2025-26 belated / revised by 31 Dec 2026, or 2026-27)? Old or new regime, salaried or 44ADA? This decides which ITR sections matter.
4. Should income documents (Form 16, AIS / 26AS, CAS, broker P&L) be included in v1?
5. Is storing PDF passwords (encrypted) acceptable to the client's privacy policy?
