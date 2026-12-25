# Plan: store every email, summarize and process it, find bills for statement rows

Status: **all five phases built (8 Dec 2026), behind `MAIL_PIPELINE_ENABLED`.** Extracted payments become transactions or link to existing ones, bills go to ITR Help, statement rows find their bill in stored mail, locked PDFs use the saved passwords and scans go to vision. See `progress.md` for what is done and what is left. Code: `apps/server/src/mail/`, web `components/mail/FullMailbox.tsx`. Owner: Claude Code (server, packages, docs). UI: Antigravity, except `MailsPage`.

This replaces decision D1 in [`email-itr-integration.md`](email-itr-integration.md) ("all ITR-relevant mail, not the whole inbox"). The reason: today's filter (bank senders plus subject words) misses finance mail. On 8 Dec 2026 the owner's mailbox gave 48 captured emails, none from a bank domain.

## Owner's decisions (8 Dec 2026)

1. **Scope:** download, store, summarize and process **every** email in each connected mailbox, from the floor date (1 Dec 2026 since 25 Dec 2026; originally 1 Mar 2025) to now, then live.
2. **Keep every full body.** Body ≤ 8 KB goes in MongoDB. Bigger bodies and **every attachment** go to Cloudflare R2 (through r2store).
3. **The user deletes non-financial mail** when they choose to, from both MongoDB and R2. Nothing is auto-deleted.
4. **The same Atlas cluster stays.** No separate cluster now.
5. **Statement matching:** when the user uploads a bank or card statement, each transaction row must find its bill or receipt among the stored emails, searching by **date, amount and text**.

Still open, not blocking Phase 1:
- **SOW Change Request.** SOW v1.1.0 §4/§5 limits processing to the agreed sender list, and §10 excludes attachment parsing. Until the client approves, this runs as an internal prototype behind `MAIL_PIPELINE_ENABLED`.
- **Gmail verification.** Google's restricted-scope security assessment and the privacy policy must describe storing whole mailboxes.

---

## 1. Pipeline

```
Gmail ─► 1 Fetch & store ─► 2 Summarize & classify ─► 3 Extract (finance only) ─► 4 Link ─► 5 Search index
         every email          every email (AI)            body + attachments (AI)      txns, bills    date · amount · text
```

Every email has one `stage` and `status`. Any stage can be re-run from what's stored, without downloading from Gmail again.

### Stage 1: Fetch and store (no AI)
- **Backfill:** `messages.list` from the floor date (`EMAIL_SYNC_FLOOR`, 1 Dec 2026) to now, resumable page token, newest first, so recent mail shows up quickly.
- **Live:** after backfill, `history.list` from the saved `historyId` every 2 minutes. It picks up new mail and deletions. If Gmail says the `historyId` is too old (404), run a short re-list for the gap.
- `messages.get?format=full`, then the bytes of every attachment (`attachments.get`).
- **Where things go:**

| Data | Store |
| --- | --- |
| Headers, labels, snippet, size, thread, attachment list, stage and status, summary and extracted fields | MongoDB `mail_messages` |
| Plain-text body **≤ 8 KB** | inline in `mail_messages.text` |
| Plain-text body **> 8 KB** | R2 `mail/<userId>/<accountId>/<gmailId>/text.txt.gz`; Mongo keeps `textRef` plus the first 2 KB as `textHead` |
| Sanitized HTML body (any size) | R2 `…/<gmailId>/body.html.gz`, for "view original" |
| Every attachment | R2 `…/<gmailId>/att/<sha256>`; Mongo `mail_attachments` row with name, mime, size and sha256. Identical files are stored once per user |

- Attachments over a size cap (e.g. 25 MB) are listed but not downloaded; they can be fetched on demand.
- Concurrency: 4–8 per mailbox, with a global cap across users, inside Gmail's per-user quota. The quota allows roughly 3,000 `messages.get` a minute; attachments use quota too.

### Stage 2: Summarize and classify (every email, small model via Brainer)
- Rules first, free: known bank, card and biller domains (`INSTITUTIONS` plus a merchant list) → type set by rule; Gmail labels (`CATEGORY_SOCIAL`, …) as hints.
  - Built (10 Dec 2026, `mail/rules.ts`): plain OTP, sign-in/security and `CATEGORY_SOCIAL` mail without money words, amounts or attachments is marked `done` with no AI call. Classify batches 40 emails and returns no summary; the extract step writes `summary` for finance mail only. Defaults: `MAIL_AI_WORKERS=12` (classify loops capped at 4), `AI_GLOBAL_RPM=600`, `MAIL_AI_DAILY_LIMIT=0`.
- **One AI call per batch of ~10–20 emails.** Input per email: sender, subject, date, labels, attachment names and the first ~1.5 KB of text.
- Output (strict schema), per email:
  - `summary`: one line
  - `isFinance`
  - `type`: `bank_alert | card_alert | bill | receipt | invoice | statement | tax_doc | insurance | investment | salary | refund | subscription | otp_security | personal | newsletter | promotion | other`
  - `categoryId`
  - `confidence`
  - `needsExtraction`
- Logged in `ai_calls` as kind `mail_classify`. Low confidence → `isFinance = true`, so finance mail is not lost.

### Stage 3: Extract (finance emails only, bigger model with attachments)
- Text comes from the full body plus attachment text: PDF, DOCX, XLS and images, via the ITR module's `document.service`. Saved PDF passwords are used; vision handles scans.
- Output:
  - `title`
  - `amountPaise`, plus `foreignAmount {currency, amountMinor}` for non-INR bills
  - `txnDate`
  - `merchant`
  - `invoiceNo` and `reference`
  - `accountLast4` and `cardLast4`
  - `upiVpa`
  - `gst` (`cgst`/`sgst`/`igst` in paise)
  - `summary` (2–3 lines)
  - `itrSectionHint`
  - confidence for each field
- Same rules as now: **paise**; the amount string must appear in the source; no automatic FX conversion.
- Bank alerts that `parseEmail` reads stay on rules: free and exact.
- Logged as `mail_extract`.

### Stage 4: Link
- Debits and credits → `transactions` through the existing ingest path: de-duplicated against SMS, and AI-read ones get `needs_review`.
- Bills, receipts, invoices, tax docs, insurance and investment proofs → ITR bills (`itr_bills`), pointing at the email and its attachments. The ITR module's own Gmail discovery is retired, leaving one pipeline.

### Stage 5: Search index for statement matching
When a statement is uploaded (PDF/XLS/CSV, parsed by `itr/statement-parser.service.ts`), each row `{date, amountPaise, narration, ref, cardLast4, upiVpa}` gets candidates from MongoDB instead of a live Gmail search (`invoice-search.service.ts` today):

1. **Amount:** `{userId, amountPaise}` exact or within ±0.5% / ±₹1, and `{userId, foreignAmount.amountMinor}`. Card rows for USD bills differ from the INR amount, so foreign-currency bills match on date plus merchant, with the amount within a ±5% FX band and marked "approximate".
2. **Date:** `txnDate` (or the email date) within −7/+3 days of the row; refunds within 90 days (as `match-rules.ts` does today).
3. **Text:** MongoDB text index on `title + merchant + summary + invoiceNo + reference + subject + sender`, searched with the narration's merchant tokens and aliases (`merchantTokens`, `aliasKeys`) and the row's `ref`.
4. **Score and assign** with the existing `match-rules.ts`: amount, date, merchant, payment-method and ref signals, one bill paying several rows, several bills summing to one row.

Indexes:
- `{userId, amountPaise, txnDate}`
- `{userId, "foreignAmount.amountMinor", txnDate}`
- `{userId, txnDate}`
- text index `{title, merchant, summary, invoiceNo, reference, subject, from}` with weights
- `{userId, accountId, gmailId}` unique

If the text index proves too weak, add Atlas Search or embeddings later.

---

## 2. Deleting non-financial mail (user action)

- Web Mails tab: "Delete non-financial mail", with a preview of the count and size by type (newsletters, promotions, personal…), and per-email delete.
- Server: `POST /v1/mail/purge {types?, accountId?, before?}` runs as a background job. It deletes the R2 objects (text, HTML, attachments not shared with a kept email) and then the Mongo rows.
- It **keeps a tombstone** `{userId, accountId, gmailId, purgedAt}`, so the live sync and any backfill never download that email again.
- Emails linked to a transaction or an ITR bill can't be purged until the link is removed.
- Account deletion removes everything (Mongo plus R2), as today.

---

## 3. Collections and APIs

New collections (the cluster is at 278 of 500): `mail_messages` (attachments are stored inside each message), `mail_sync` (per-mailbox download state) and `mail_tombstones`. Purge runs in batches inside the request, so there's no jobs collection. All are created with their indexes **at server start**, the lesson from the 8 Dec `ai_rate` failure. Collections that exist today but are created lazily (`ai_rate`, `ai_settings`) move to startup too.

`EmailAccount` gains:
- `historyId`
- `backfill {pageToken, total, fetched, done}`
- `counters {fetched, classified, finance, extracted, linked, failed, purged}`

API (`/v1/mail`, `ok()` / `ApiError` / `parse()`):

| Route | Purpose |
| --- | --- |
| `GET /stats?accountId=` | Funnel per mailbox and in total: in Gmail, fetched, classified, finance, extracted, linked, failed, purged; bytes in Mongo and R2 |
| `GET /messages?type=&isFinance=&stage=&status=&accountId=&q=&from=&to=` | List with cursor paging |
| `GET /messages/:id` | Summary, fields, text (from Mongo or R2), attachments |
| `GET /messages/:id/attachments/:attId` | Stream from R2 |
| `POST /messages/:id/reprocess {stage}` | Re-run from a stage |
| `PATCH /messages/:id {isFinance, type}` | User correction; feeds the rules and the evaluation set |
| `POST /purge`, `GET /jobs/:id` | Delete non-financial mail |

The existing `/v1/emails` stays until the web moves over, then it becomes a view on `mail_messages`.

---

## 4. Workers and limits

- Separate queues: `fetch`, `classify`, `extract`, `link`, `purge`. Claims are round-robin per user, so one user's 30k backfill can't starve others. They share one Brainer RPM bucket with the finance and ITR workers.
- Per-user caps: emails a day in backfill, AI spend a month (Brainer budget plus `ai_calls` sums), R2 bytes. The Mails tab shows them.
- **MongoDB size.** Atlas Flex has 5 GB for the whole cluster, shared with other apps (~0.7 GB used today). Mongo holds headers, ≤ 8 KB bodies and summaries, about 3–5 KB per email, so roughly 100–150 MB for a 30k-email mailbox. Add a cluster-size check to `/health` and a warning at 80%.
- **R2:** big bodies plus every attachment, likely 1–5 GB per user. R2 bills storage only, with no egress fees.
- **AI cost:** measure in Phase 2 on the owner's mailbox before switching it on for other users. Classification runs on every email, so batching and a cheap model matter.

---

## 5. Phases

| Phase | Work | Done when |
| --- | --- | --- |
| **1 Fetch & store** | Backfill plus `history.list` live sync; `mail_messages` / `mail_attachments`; the 8 KB Mongo/R2 split; attachments to R2; collections created at startup; `GET /v1/mail/stats`; Mails tab shows fetched X of Y and bytes. No AI | Owner's mailbox fully stored; the count matches Gmail; a restart resumes |
| **2 Summarize & classify** | Rules plus batched small-model classification; user corrections; ~300-email labelled evaluation set from the owner's mailbox | Finance recall ≥ 98%; cost per 1,000 emails known |
| **3 Extract & link** | Extraction with attachments; transactions and ITR bills from one pipeline; ITR Gmail discovery retired | Bills and transactions from mail match or beat today's |
| **4 Statement search** | Indexes plus candidate search by date, amount and text, fed into `match-rules.ts`; replaces live Gmail invoice search | ≥ 90% of statement rows that have a bill in the mailbox find it |
| **5 Purge & UI** | Purge job with tombstones; Mails tab funnel, type filters, view original, attachments, delete non-financial | UAT |

Each phase ships behind `MAIL_PIPELINE_ENABLED` with tests in `apps/server/test`. Today's narrow sync keeps running until Phase 3 replaces it.
