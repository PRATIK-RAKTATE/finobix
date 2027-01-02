# Plan: upload any document → verify statement rows → find invoices → download a statement pack

Status: **implemented behind the feature switch** (8 Dec 2026). The real-document accuracy run awaits anonymized issuer statements and labelled bills. Builds on the ITR prototype in `apps/server/src/itr` (decisions D1–D10 in `docs/decisions/itr-module.md`). `ITR_ENABLED` stays `false` until the SOW change request is approved.

## 0. The user's flow

1. The user uploads any document: bill, invoice, receipt, bank statement or card statement (PDF, image, DOCX, XLS/CSV, ZIP). Sources: web, Android Share, Android Add.
2. Finobix extracts the transactions in it.
3. Statement rows are **checked twice** before they are used:
   - Check 1: maths (balance chain, opening/closing, printed totals).
   - Check 2: an independent second read of the same statement, compared row by row.
4. Each verified row is cross-checked against everything we already processed: SMS, bank-alert email, manual entries.
5. For every statement debit, Finobix finds the matching invoice (uploaded bills → processed email → targeted Gmail search).
6. **First view:** a review screen per statement that shows, for each row, the invoice found and how confident the match is. The user confirms, rejects or picks another bill.
7. **Download:** a ZIP named after the uploaded statement. It contains the statement, every bill found, and an Excel sheet with the records.

> Assumption to confirm: "rechecked 2 times" means Check 1 + Check 2 on the statement rows. The SMS/email cross-check (step 4) is a separate third step.

## 1. What exists vs what is new

| Step | Exists | New work |
| --- | --- | --- |
| Upload a bill | Bills come only from the Gmail scan (`messageId` required) | `POST /v1/itr/documents`; bill `origin: 'upload'` |
| Read a bill | `document.service`, `ExpenseExtractor`, grounding + GST arithmetic validation, dedupe | Split PDFs that contain several invoices |
| Read a statement | Upload / import from email, spreadsheet mapping, PDF + AI fallback | Auto-detect statement vs bill |
| Check 1 | `computeChecks` (balance chain, opening/closing) | Use it as a gate; add printed-summary totals and row count |
| Check 2 | — | Independent second read + row diff |
| SMS/email cross-check | Reconcile skips statement rows already present as finance transactions | Per-row corroboration status and mismatch flags |
| Invoice matching | `match-rules.ts` scoring, subset sums, locked user decisions, one-row "Find in email" | Search stored email first; batch Gmail search for unmatched debits |
| Review view | Bills list, statement rows API | Per-statement review with confidence bands |
| Download | FY-wide ZIP: approved bills by section + `ledger.csv` | **Per-statement pack**: statement + bills + `.xlsx` |

## 2. Server work (Claude Code)

### 2.1 One upload endpoint

- `POST /v1/itr/documents` (multipart, many files, 25 MB each; ZIP unpacked server-side with a file-count and size cap).
- Classifier: a deterministic check first (date + amount + balance table, account number, "statement period"), with `decisions.low` only when unsure. The user can override with `PATCH /v1/itr/documents/:id { kind }`.
- Bills: make `messageId` optional, add `origin: 'gmail' | 'upload' | 'capture'` and `uploadId`. Store the original under `itr/docs`.
- Multi-invoice PDFs: detect page boundaries (new invoice number / header) and extract one bill per segment, keeping a `pages` range back to the original.
- When ITR is enabled, Android Add / Share receipts also create an ITR bill (`origin: 'capture'`), linked to the transaction they created.

### 2.2 Statement verification (two checks + gate)

- Each row gets `verification: { check1: 'pass' | 'fail' | 'n/a', check2: 'agree' | 'differs' | 'missing_in_second', corroboration: 'sms' | 'email' | 'manual' | 'none' | 'conflict' }`.
- **Check 1:** existing balance chain plus printed totals (debit total, credit total, transaction count on the summary page).
- **Check 2:** a second read by a different method:
  - PDF: the AI row read compared with the rule-based read, or the reverse when rules failed;
  - spreadsheet: re-read with an alternate mapping and compare with the summary.
  - Rows are diffed on date, amount and direction.
- **Gate:** the statement status is `verified` only when both checks pass or the user accepts each difference. Unverified rows are excluded from auto-matching (they can still be matched by hand).

### 2.3 SMS / email cross-check

For each verified row, look up finance transactions with the same account last 4 (or card last 4), date ±1 day, amount and reference:
- **Found:** `corroboration: 'sms' | 'email' | 'manual'`.
- **Same reference but different amount:** `conflict`, sent to review.
- **SMS transactions inside the statement period with no statement row:** listed as "possibly missing from statement".

### 2.4 Invoice search for each debit

Search order:
1. Bills already in the FY (Gmail scan + uploads + captures).
2. Stored candidate mail and email-ingested transactions. No Gmail call is needed.
3. Batch targeted Gmail search over the unmatched debits (merchant alias + amount + ±7 days). Rate-limited through the existing ITR worker and `AiRate`.

Matching keeps `match-rules.ts`; each match stores `score` and `reasons` (amount, date, merchant, reference, card last 4).

### 2.4a Several Gmail mailboxes per user

A user can connect any number of Gmail mailboxes (`email_accounts`, unique per `userId + email`). The invoice search must cover all of them:
- **Searching:** `EmailSource.search()` already loops over every connected mailbox, or over the `accountIds` the user picked, and tags each hit with its `accountId`. "Find in email" passes `[]`, so it searches all mailboxes.
- **Errors:** today one failing mailbox (for example an expired token) ends the run with `SERVICE_UNAVAILABLE` after the others are searched. Change this to a per-mailbox result (`searched`, `failed: reason`), so the review shows "1 mailbox needs reconnecting" without failing the whole search.
- **Speed:** search mailboxes in parallel (limit 3) instead of one after another.
- **Same invoice in two mailboxes:** this gives two bills, which `expense-dedupe` merges by vendor + invoice number. Keep the copy from the mailbox the user marks as primary.
- **Finance transactions:** `sourceRef` is the bare Gmail message ID. Prefix it with the mailbox id (`<accountId>:<gmailMessageId>`, with a migration) so IDs from two mailboxes can never collide. The same bank alert arriving in two mailboxes is already merged by the duplicate check.
- **Showing the source:** the review and the XLSX show which mailbox each bill came from ("Found in").

### 2.5 Confidence bands (for the review view)

| Band | Rule | Default |
| --- | --- | --- |
| **High** | score ≥ 0.85, or a reference-number match (0.95), and both statement checks pass | Pre-selected (`auto_matched`) |
| **Medium** | 0.60–0.85, or several candidates within the tie margin | Shown as a suggestion; needs one tap |
| **Low** | < 0.60 | Shown as "possible", not selected |
| **Not found** | no candidate | "Upload bill" / "Search email" actions |

The thresholds are constants, to be tuned on the labelled sample set.

### 2.6 Review API

- `GET /v1/itr/statements/:id/review`: statement header, check results, and for each row: date, narration, amount, verification, corroboration, best invoice (vendor, invoice no., amount, date, file link), other candidates, band and reasons.
- Totals per band, plus "invoices with no payment" for the same period and account.
- Actions reuse `POST /v1/itr/transactions/statement/:id/{confirm|reject|ignore|unlink|find-in-email}`; add `confirm-all-high`.

### 2.7 Download: statement pack

`GET /v1/itr/statements/:id/pack?include=confirmed|high|all` (default `confirmed`) streams a ZIP named after the uploaded file:

```
HDFC_CC_Apr2026.zip
└── HDFC_CC_Apr2026/
    ├── HDFC_CC_Apr2026.pdf                     ← the statement as uploaded
    ├── bills/
    │   ├── 001_2026-04-03_Amazon_INV-123.pdf   ← row number _ date _ vendor _ invoice no.
    │   ├── 002_2026-04-05_Apollo_AP-9912.pdf
    │   └── 014_2026-04-21_LIC_premium.pdf
    └── HDFC_CC_Apr2026_records.xlsx
```

- **Statement file:** the name and extension come from the upload, sanitized for Windows and macOS. Password-locked PDFs are exported as stored, not unlocked.
- **Bill files:** the prefix is the statement row number, so the folder sorts in statement order. A bill that pays several rows is stored once, and each row points to it. Bills extracted from part of a multi-invoice PDF are exported as that page range.
- **`_records.xlsx`** has three sheets:
  - **Transactions:**
    - row no., date, narration, reference, debit, credit, balance;
    - Check 1, Check 2, SMS/email confirmation;
    - match status, confidence band, score;
    - bill file name (a hyperlink to `bills/…`);
    - vendor, invoice no., invoice date, invoice amount, GSTIN, GST amount, suggested ITR section;
    - found in (mailbox address, "Uploaded" or "Phone capture").
  - **Bills without payment:** bills from the same account and period that are not linked to any row.
  - **Summary:**
    - statement details, period, opening/closing balance;
    - both check results;
    - counts per band, debit total, total covered by bills, total missing bills;
    - totals per suggested ITR section with the note "confirm with your CA".
- Amounts are written as numbers in rupees (converted from paise at export), with the INR number format. Written with SheetJS (`xlsx`, already a server dependency).
- The existing FY-wide ZIP (`GET /v1/itr/export`) also gets an `.xlsx` and one folder per statement in this layout.

### 2.8 Pipeline status and worker

- `ItrDocument.status`: `uploaded → classifying → extracting → check1 → check2 → crosscheck → matching → ready | needs_review | error`.
- Runs on the existing per-user ITR work lease (`work.ts`). Matching reruns automatically when any document completes.
- `GET /v1/itr/documents/:id` returns the status so the UI can show progress.

### 2.9 Contracts, tests and docs

- Zod types in `packages/contracts/src/itr.ts`; `docs/api/itr.openapi.yaml` updated.
- Tests:
  - upload and classify;
  - multi-invoice split;
  - Check 2 diff (row missing, amount differs);
  - corroboration conflict;
  - confidence bands;
  - pack contents: file names, bill de-duplication, XLSX cell values in rupees, hyperlinks, another user's files never included.
- Fixtures: anonymized real statements per bank / card issuer, plus about 50 labelled bills for the accuracy run.

## 3. Web and Android

- **Web (Antigravity, request via `web_ui_work.md` §7):**
  - upload drop zone with per-file progress;
  - statement review screen: row list with band chips (High / Medium / Low / Not found), a side-by-side bill preview, confirm / reject / choose another, "Confirm all High";
  - check banner (Check 1 / Check 2 / SMS-email);
  - "Download statement pack" with an include option.
- **Android (Claude Code):** Share and Add send files to `POST /v1/itr/documents` when ITR is on; read-only status list.

## 4. Owner actions

1. Server `.env` on the VPS: `ITR_ENABLED=true`, `ITR_AI_MONTHLY_USD`. Run `seed-itr-routes.mjs` (writes to the live Brainer DB). Raise the Brainer / OpenRouter budget.
2. Add `tesseract` (English data) to the server image for scanned documents.
3. Provide 2–3 anonymized statements per bank / card issuer and a set of real bills.
4. Get the SOW change request for ITR approved; update the Gmail consent / privacy text for attachment reading.
5. Decide the financial year and tax regime, and whether to store PDF passwords.

## 5. Order of work

1. Upload endpoint, classifier, bill `origin: 'upload'` (2.1).
2. Statement pack download with XLSX (2.7), built on today's matching, so the output can be checked early.
3. Check 2 and the gate (2.2).
4. SMS/email cross-check and email-first invoice search (2.3, 2.4).
5. Confidence bands and review API (2.5, 2.6), then the web brief.
6. Multi-invoice split, Android hookup, accuracy run on the samples.
