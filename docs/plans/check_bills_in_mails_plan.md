# Bill proofs for statement rows (check bills in mails)

Status: **plan only**, 10 Dec 2026. Owner request: on the statement detail page (`/statements/:id`), add a **Bill** column after Debit/Credit. Clicking it shows the bill PDF (download) or the bill link found in the user's mail for that transaction, so the user can collect ITR proofs.

## Where things are today

| Piece | Where | What it gives us |
| --- | --- | --- |
| Statement rows | `apps/server/src/statements/` → collection `statement_rows` | `date`, `narration`, `ref`, `direction`, `amountPaise`, `page`, `flags`, plus statement meta (bank, card last 4, period) on `statement_uploads.extraction` |
| Stored mail | `apps/server/src/mail/` → collection `mail_messages` | every Gmail message since 1 Dec 2026: subject, from, `textHead` (first 2,000 chars), body in Mongo/R2, `attachments[]` in R2 (`status: stored`), `labelIds` |
| AI read of finance mail | `mail_messages.extract` | one amount (`amountPaise`, `foreignAmount`), `txnDate`, `merchant`, `invoiceNo`, `reference`, `accountLast4`, `attachmentsRead` — only for mail sorted as finance (~3,400 of 58,000 for the test user) |
| Bill search | `apps/server/src/mail/search.service.ts` `findBills()`, `GET /v1/mail/search` | amount ±0.5 %, date −7/+3 days, text score over merchant/invoice/subject/textHead. Ignores mail without `extract`, drops all-digit words |
| Attachment download | `GET /v1/mail/messages/:id/attachments/:attId` | already streams a stored attachment, user-scoped |
| Statement page UI | `apps/web/src/pages/StatementDetailPage.tsx`, `apps/web/src/lib/statements.ts` | row table: #, Date, Description, Debit, Credit, check icon |

## What to build

### 1. Proof links on statement rows (server, `apps/server/src/statements/`)

New collection `statement_row_bills` (one doc per row ↔ mail candidate), owned by the statements module:

```
_id: `${statementId}:${rowIndex}:${mailId}:${attachmentId ?? 'body'}`
userId, statementId, rowIndex
mailId                     // mail_messages._id
attachmentId: string|null  // R2 attachment to download; null = the mail body / a link is the proof
url: string|null           // invoice link found in the mail (see §3)
kind: 'invoice_pdf' | 'receipt_mail' | 'payment_alert' | 'link_only'
score: number, reasons: string[]   // "same reference 628709907888", "amount ₹942.82 exact", "sender airtel.in ≈ WWW AIRTEL IN", "2 days after"
tier: 'reference' | 'amount_merchant' | 'amount_date' | 'foreign' | 'ai'
status: 'suggested' | 'confirmed' | 'rejected'      // user decision; auto-confirm only for tier 'reference'
createdAt, decidedAt
```

Index `{ userId, statementId, rowIndex, score: -1 }`. Rejected candidates are kept so matching never re-suggests them. Included in account export and deletion (`userData` in `statements/index.ts`).

### 2. Matcher `apps/server/src/statements/bill-matcher.ts`

Runs per statement after it reaches `verified` or `needs_review` (hook at the end of `StatementExtractor.read()`), and again for open rows when new finance mail is extracted (call from `mail/index.ts` after posting; cheap: only rows ±10 days of that mail's date). Debit rows only; credits (refunds, payments) are skipped.

The matcher works in three passes. Passes A and B use **no AI** and decide which mails are even possible and how confident we are; pass C (§8) is the AI's final word on what B shows.

#### Pass A — narrow the mailbox (filters, all from indexes)

Applied in this order, each one cutting the set before the next:

1. **User** — only this user's `mail_messages` (never other users).
2. **Date window from the transaction date.** A payment receipt / invoice for a charge cannot arrive before the charge, so the window starts at the row date, not 7 days before it:

   | Mail kind (`mailType` / subject words) | Window around row date `d` | Why |
   | --- | --- | --- |
   | receipt, invoice, payment confirmation, order, subscription charged, bank/card alert (default) | **`d − 1 day` … `d + 10 days`** | −1 day: card statements print the *posting* date, which can be 1–2 days after the swipe (and IST vs UTC at midnight); +10 days: invoices that are emailed late (GST invoices, monthly SaaS invoices) |
   | utility bill, insurance premium notice, EMI/loan due, rent, school fee, credit-card-like "amount due" (bill comes **before** payment) | `d − 35 days` … `d + 2 days` | the bill is sent first and paid later (BSNL, electricity, LIC) |
   | foreign-currency row (forex fee row next to it, or USD in narration) | `d − 2 days` … `d + 5 days` | the merchant's US date can be a day ahead/behind |

   With 58,000 stored mails over ~9 months, an 11-day window leaves ≈ 2,000 mails per row; the next filter takes it to a handful.
3. **Amount.** Mail whose `amounts[]` (§3, body + attachments) or `extract.amountPaise` equals the row amount exactly. Also accepted, each with a reason recorded: amount ± ₹1 (rounded totals), amount within ±5 % for foreign rows (`extract.foreignAmount` or a USD figure in the mail), and *sum-of-lines* when the statement split one payment into base + GST/fee rows on the same day (e.g. Hashlabs ₹3,000 + ₹540 GST → a ₹3,540 invoice).
4. **Reference shortcut.** Any mail in the user's mailbox (no date or amount filter) whose `refs[]` contains the row `ref` or an 8–22 digit token from the narration. Always included.
5. **Exclusions.** Mail already confirmed for another row (one bill ↔ one charge; subscriptions with different invoice numbers excepted), mail the user rejected for this row, purged mail, OTP/security mail.

Expected result per row: **0–5 candidates**. Count of candidates after each step is stored on the row (`funnel: { window, amount, ref, final }`) so we can see in admin how well the narrowing works.

#### Pass B — score every candidate (no AI) and show them all

Each surviving mail gets points; the total (capped at 100) is its **confidence**:

| Signal | Points |
| --- | --- |
| Row reference / UPI ref / RRN found in the mail | +60 |
| Exact amount in a PDF/image attachment | +35 |
| Exact amount in the mail body or `extract` | +30 |
| Amount ±₹1, ±5 % foreign, or sum-of-lines | +15 |
| Card/account last 4 of the statement found in the mail (`extract.accountLast4` or "ending 5270") | +20 |
| A **different** card/account last 4 in the mail | −40, but never below 30 when the shop, amount and date fit |
| Merchant match: narration token vs sender domain / `extract.merchant` / alias table (gateways `RAZ*`, `PAYU*`, `EBZ*`, `CYBS`, `WWW`, city names stripped) | +20 |
| Date: mail on the row date or the day after +10, each further day −1 (min 0) | 0…+10 |
| Proof type: tax invoice/invoice PDF +10, receipt mail +6, order confirmation +3, bank/card alert +1 | +1…+10 |
| Mail type is finance per the mail AI | +5 |

Bands shown to the user: **High ≥ 80**, **Medium 50–79**, **Low 30–49**; below 30 is dropped (kept only in `funnel`). The panel lists **all** candidates ≥ 30, sorted by confidence, each with its reasons ("₹3,540.00 in invoice.pdf", "sender hashlabs.in ≈ RAZ*Hashlabs", "same day", "card ··5270").

Merchant aliases: seed table `merchant-aliases.ts` (`AIRTEL→airtel.in`, `NAS.COM→namecheap`, `ANTHROPIC→anthropic.com`, `GOOGLE WORKSPACE→google.com` …), grown automatically from rows the user or the AI confirms.

#### Pass C — AI final decision (§8)

Only rows with at least one candidate ≥ 30 go to the AI, with all of their candidates (max 5) and their Pass B scores and reasons. No candidate → row shows "No bill in mail", no AI call.

Candidate source = existing `MailSearch.findBills()` extended, not a second search:
- query order: date window → amount (index `{ userId, amounts, date }`) → reference (index `{ userId, refs }`);
- include mail **without** `extract` through `amounts[]` (§3), so mail the AI sorted wrong is still found;
- keep all-digit tokens ≥ 8 chars in `narrationTerms()` as reference terms.

Proof choice per candidate: first stored PDF/image attachment whose text contains the amount (`attachmentsRead` or §3 `attachmentAmounts`) → `invoice_pdf`; else the mail itself (`receipt_mail` / `payment_alert`); else a §3 link → `link_only`.

### 3. Store what matching needs (mail module, `apps/server/src/mail/`)

At store time (`store.service.ts`) and once as a background backfill for existing mail (same pattern as `email/repair-mail-dates.ts`), no AI:
- `amounts: number[]` — every ₹/Rs/INR/plain `1,234.56` amount in subject + text + attachment text, in paise. Index `{ userId, amounts: 1, date: -1 }`.
- `refs: string[]` — 8–22 digit tokens and order/invoice-looking ids. Index `{ userId, refs: 1 }`.
- `senderDomain`.
- `billLinks: { url, label }[]` — `<a>` links in the HTML whose text or URL says invoice / receipt / bill / download / tax invoice (Amazon, Uber, Swiggy, Airtel, Google Payments). Only `https:`, stored as-is; never fetched by the server (read-only principle, no credentials).
- keep attachment text already pulled for AI (`pipeline.service.ts`) as `attachments[].amounts` so the matcher knows which attachment holds the amount.

### 4. API (statements module, user-scoped, `ok()`/`ApiError`)

- `GET /v1/statements/:id/rows` — add per row `bill: { count, best: { kind, status, fileName, mailSubject, mailDate, url } | null }` so the table renders without extra calls.
- `GET /v1/statements/:id/rows/:index/bills` — all candidates for one row with reasons.
- `POST /v1/statements/:id/rows/:index/bills/:billId/confirm` and `/reject`.
- `POST /v1/statements/:id/match` — re-run matching (button "Find bills again").
- Download reuses `GET /v1/mail/messages/:mailId/attachments/:attId` (already exists, owner-checked).
- Document all in `docs/api/finobix.openapi.yaml`; contracts in `packages/contracts/src/statement-upload.ts` (`StatementRowBill`).

### 5. UI (`apps/web/src/pages/StatementDetailPage.tsx`, `lib/statements.ts`, new `components/statements/RowBills.tsx`)

- New **Bill** column after Credit (before the check icon):
  - confirmed PDF → paperclip + "PDF" button, one click downloads;
  - link only → external-link icon "Open invoice" (`target=_blank rel=noopener noreferrer`);
  - suggestions → "2 possible" chip;
  - none → "—" (credit rows: empty).
- Clicking opens a side panel listing **every** candidate ≥ 30 sorted by confidence: a High/Medium/Low badge with the score, the Pass B reasons, and the AI verdict + reason once §8 has run. Each candidate shows mail subject, sender, date, amount, reasons, attachment name/size, buttons **Download**, **Open mail** (`/mails?message=…`), **Open link**, **This is the bill**, **Not this**.
- Filters above the table: All · Has bill · Missing bill. Summary line: "38 of 51 charges have a bill (31 PDFs, 7 links)".
- Later: "Download all bills" zip for the statement (server streams from R2) — ITR pack.
- Fix stale header text on the Statements tab ("Once processing is available, our agent will review them overnight using free AI models.") — processing exists now.

### 6. Tests

- `test/statements/bill-matcher.test.ts`: a receipt mail dated the day *before* the row (beyond −1 day) is excluded, a utility bill 20 days before is kept; scoring bands for ref / amount-in-PDF / card last 4 / wrong card last 4; base + GST rows summed to one invoice; reference match auto-confirms; amount+merchant with gateway prefix (`RAZ*Hashlabs` ↔ `billing@hashlabs.in`); amount-only stays suggested; foreign row (`NAS.COM` USD) within ±5 %; rejected never comes back; credit rows skipped; other users' mail never matched.
- `test/mail.test.ts`: `amounts`/`refs`/`billLinks` extracted at store; backfill idempotent.
- API test: rows carry `bill`, confirm/reject, attachment download owner-scoped.

### 7. Start now — don't wait for the mail AI to finish (decided 10 Dec 2026)

Production on 10 Dec: both mailboxes fully downloaded (13,469 and 45,063); AI sorting 59 % and 91 %; payment details read for only 918 of 3,762 and 3,692 of 20,014 finance mails. Matching starts anyway and gets better by itself:

1. **No-AI fields first.** §3 `amounts`, `refs`, `senderDomain`, `billLinks` cover every downloaded mail, sorted or not. Tiers 1–3 work on them immediately.
2. **Pull the needed mail to the front of the AI queue.** When a row's candidate mails are still waiting for the mail AI (`stage: 'stored' | 'classified'`, no `extract`), the matcher raises their `aiPriority` (field already on `mail_messages`, used by `pipeline.service.ts`). So the ~hundreds of mails that matter for uploaded statements are read in minutes, not after the other 20,000.
3. **Re-match on new information.** Hook in `mail/index.ts` after a mail's `extract` is saved: re-run the matcher for that user's open (no confirmed bill) debit rows within ±10 days of the mail date. Hook in `StatementExtractor` when a statement finishes. Plus a nightly sweep of all open rows (catches purges, alias-table growth, new mail).
4. Each row shows its state: **Bill found** · **Possible bill (n)** · **Checking mail…** (candidates still queued for AI) · **No bill in mail**.

### 8. AI final confirmation (`apps/server/src/statements/bill-verify.ts`)

Passes A and B (§2) find and score candidates without AI; the AI makes the final call on what they show. It sees **all** candidates of a row with confidence ≥ 30 (max 5) in one call, never the whole mailbox, and rows with no candidate get no call.

**Input** (one Brainer call per row, `decisions.medium`, logged as AI call kind `itr_tiebreak` → rename label "Check a bill"):
- the statement row: date, narration, ref, amount, card/bank, card last 4;
- per candidate: its Pass B confidence and reasons, sender, subject, mail date (and days after the row date), `extract` (if any), the first 3,000 chars of the mail text, and the text of the attachment that holds the amount (already extracted for the mail AI; scanned PDFs → the vision text saved by the mail pipeline, no new vision call).

**Output** (JSON schema, validated with zod):
```
{ candidates: [{ id, verdict: 'same_payment' | 'related_not_proof' | 'different', proof: 'tax_invoice' | 'invoice' | 'receipt' | 'payment_alert' | 'order_confirmation' | 'none',
   invoiceNo, invoiceDate, amountOnBill, gstin, seller, itrSectionHint, reason }], best: id | null }
```

**Checks after the AI (no trust without proof):**
- `amountOnBill` must be printed in that candidate's text/attachment (same `amountsInText` check as statements), and equal the row amount — or within ±5 % for a foreign-currency row, or explain a known gap (convenience fee, GST line) the row narration shows.
- `invoiceDate` inside the Pass A window for that mail kind (receipts `d − 1 … d + 10`, pre-bills `d − 35 … d + 2`).
- A candidate already confirmed for a different row cannot be confirmed again (one bill ↔ one charge), except subscriptions with distinct invoice numbers.

**Status rules:**
| Evidence | Status |
| --- | --- |
| Reference match (Pass B +60) **and** AI `same_payment` | `confirmed` (auto) |
| AI `same_payment` + Pass B confidence ≥ 80 + amount printed + date in window + proof is invoice/receipt | `confirmed` (auto), badge "Checked by AI" |
| AI `same_payment` with Pass B confidence 50–79 | `suggested`, marked "AI: likely the bill" |
| AI picks a candidate Pass B scored < 50 | `suggested` only; never auto-confirmed (AI and rules disagree) |
| AI `same_payment` but a check fails, or proof is only `payment_alert` / `order_confirmation` | `suggested` (user decides) |
| AI `different` | `rejected_by_ai` (hidden, shown under "Other mails checked") |
| AI unavailable / rate-limited | stays `suggested`, retried later (same wait/backoff as statement reading) |

The user can always override: **This is the bill** / **Not this** wins over the AI and is never changed by a later re-match. AI verdict, reason and checks are stored on the `statement_row_bills` doc (`ai: { verdict, proof, reason, checkedAt, model }`) and shown in the panel.

**Second opinion when it matters:** if two candidates both get `same_payment`, or the AI picks a candidate whose amount check fails, a second call with the variant order (same as statement double-reading) decides; disagreement → `suggested` with both shown.

**Cost bound:** ≤ 1 call per open debit row with candidates, per new candidate set (cache key = row id + sorted candidate ids). Example: 6 statements ≈ 130 debit rows ≈ 130–200 calls once; re-runs only for rows whose candidates changed.

## Order of work

1. §3 fields + backfill (unblocks everything, no AI cost).
2. §2 tiers 1–3 + §1 collection + §7 priority bump and re-match hooks + §4 rows/bills endpoints.
3. §8 AI confirmation + status rules.
4. §5 Bill column + panel (states from §7, AI badge/reason from §8).
5. Tiers 4–5 (foreign, tie-break merged into §8), links, nightly sweep, "Download all bills".

## Known limits

- Mail before 1 Dec 2026 (sync floor) or purged mail cannot be matched; fallback later: read-only Gmail search `from:<merchant> after:… before:…` for unmatched rows.
- Offline / cash / POS spends with no email stay "Missing bill"; user uploads a photo via receipt capture.
- Links that need a login (Amazon, Uber) are shown as links; the server does not download them.
