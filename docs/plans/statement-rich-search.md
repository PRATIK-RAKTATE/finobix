# Statements: rich mail search and the actual mail

Status: **built**, 2 Jan 2027. Phase 4 is built but off (`BILL_TEXT_SUGGESTIONS=false`) until it is measured on real statements with `apps/server/scripts/measure-text-suggestions.ts`. Phase 1.6 needed no re-index: with dates, the words are looked up only in mail of those dates. Phase 3 is open to all users. The rest of this page is the plan as written. It builds on `check_bills_in_mails_plan.md` (bill matching, built) and the mail and transaction search.

## Goal

For any charge on a statement, the user can find the mail that proves it, read that mail, and save it as the bill, whether or not automatic matching is on.

## Today

| Piece | Now | Gap |
| --- | --- | --- |
| Mail search for a charge (`BillMatcher.candidates`, `GET /v1/statements/:id/rows/:index/search`) | Searches the older text index on `mail_messages` | Does not use `mail_search`, which holds the longer body text and the PDF text |
| Typed words | Mail with any one of the words; 50 taken before ranking | Unrelated mail; the right mail can be cut off |
| Words plus amount | Joined as "either" | "airtel" also lists every mail with that amount |
| Result in the panel (`RowBills.tsx`) | Sender, subject, date, reasons | The mail cannot be opened |
| Bill column and panel | Shown only when `BILL_MATCHING` is on for the user (default off) | No way to search when it is off |
| Automatic matching | Amount, reference, sender address, learned senders | A merchant named only in the mail text or PDF is missed |
| Statement rows | Filter by bill state or flag only | No search |

## Phase 1: rich search for a charge (server)

Files: `mail/search.service.ts`, `mail/index.ts`, `statements/index.ts`, `statements/bill-matcher.ts`, `app.ts`.

1. Give the statements module the existing `MailSearch`. It is created before the mail module, so connect it afterwards, as `transactions.mailSearch` already is.
2. When the user typed something, call `MailSearch.find()` with this base filter, then load and score those mails with the existing `scoreCandidate`:
   - this user only, without OTP, social and personal mail (as now)
   - the chosen date range
   - the charge's amount (±₹1, or the exact foreign amount), unless "Any amount" is ticked
3. All conditions must hold: every word **and** the dates **and** the amount. Mail found only by reference number is no longer added to a typed search.
4. An amount typed in the box is searched as an amount. If it differs from the charge, the user must tick "Any amount"; the empty result says so.
5. Order by score, with mail matched in a PDF first when scores are equal. Return `foundInPdf` and show "Found in PDF".
6. `MailSearch.withWords` keeps the best 2,000 word matches **before** the date filter. For a common word in a large mailbox this could drop the right mail. Test this case; if it fails, store the mail date in `mail_search` and filter there (needs a re-index).
7. An empty search box keeps today's behaviour. If the mail module is off, keep the current subject and sender fallback.

Update `packages/contracts` and `docs/api/finobix.openapi.yaml` for `foundInPdf`.

**Done when:** a word found only in a PDF finds its mail; two words return only mail with both; word plus amount returns only mail with both; another user's mail never appears.

## Phase 2: open the actual mail (web)

Files: `components/statements/RowBills.tsx`.

1. Add "Open mail" to every candidate and search result.
2. It opens inside the same side panel, with a Back button that keeps the search and its results. It loads `mailApi.get(id)` and shows the existing `MailContent` (text, original HTML, attachments).
3. "This is the bill" and "Not this" are available while reading.
4. Loading, error and "mail was deleted" states. Keyboard focus moves into the mail and returns to the result on Back.

No new API: `GET /v1/mail/messages/:id` already checks the owner.

**Done when:** the user can search, open, go back, open another and save, without leaving the statement.

## Phase 3: search without automatic matching

Files: `statements/index.ts`, `StatementDetailPage.tsx`, `RowBills.tsx`.

1. Always show the Bill column for charges. With automatic matching off, the button says "Find mail", or "Bill" once the user has saved one. It must not show "Checking", because nothing is running.
2. With automatic matching off, hide "Recheck now", split suggestions, the "x of y charges" line and the bill filters.
3. With matching off or `hidden`, the server returns only bills **the user decided**, in both the rows and the bills endpoints. Today the page hides automatic results but the API still sends them.
4. Reject `recheck` on the server too when matching is off for the user, since it calls the AI.
5. With no connected mailbox, say so and link to Settings.

This changes the earlier rule that bills reach users only as a prepared report: every user gets manual search. `BILL_MATCHING` still controls everything automatic.

**Done when:** with `BILL_MATCHING` unset, a user can search, open and save a bill, and no AI call is made.

## Phase 4: better automatic suggestions

Files: `statements/bill-matcher.ts`.

1. Only when a charge has no candidate scoring 30 or more, search `mail_search` for its merchant words (`merchantTokens`), from 1 day before to 10 days after the charge. Skip charges with no usable merchant word.
2. Keep the best 5, marked "Merchant named in the mail" or "Merchant named in a PDF".
3. They are suggestions only: kept out of AI checks, of automatic confirmation and of assigning bills across charges. So this adds no AI cost and cannot change a confirmed bill. The user's own choice still teaches the sender, as now.
4. Save them under a separate mark so they count as "possible", never "found".

**Measure before turning on:** run old and new matching on the same real statements, without saving, and compare charges with no suggestion, correct new suggestions (checked by hand) and time per statement. Ship only if most of the new suggestions are right; the owner decides from the numbers.

## Phase 5: search inside a statement

Files: `StatementDetailPage.tsx`; `shared/search-text.ts` moves to `packages/parsers`.

1. A search box above the rows: merchant, reference, amount, amount range or date, together with the existing filter.
2. The page already loads every row, so it filters in the browser; no new API.
3. Move `parseSearch` to `packages/parsers` and use it in both web and server, so "₹500", "500-1000" and "12 dec" mean the same everywhere. Web gains that package as a dependency; check the bundle size.
4. Show "12 of 54 rows", a clear button, and an empty state.

Searching across **all** statements at once is not included.

## Order and release

| Step | Phases | Depends on | Release |
| --- | --- | --- | --- |
| 1 | 1 + 2 | – | Together; visible to users with matching on |
| 2 | 3 | 1 | Opens it to everyone |
| 3 | 5 | – | Any time |
| 4 | 4 | 1 | After the measurement |

A push to `main` most likely deploys to production, so each step is its own commit and is pushed only when the owner says so. No step needs a data migration, unless the test in Phase 1.6 fails.

## Tests

- `test/statements/bill-match.test.ts`: all words, word plus amount, PDF-only word, date limits, foreign amount, other user's mail, mail module off, common word in a large mailbox.
- Same file: matching off or `hidden` returns only the user's own bills, and `recheck` is refused.
- Same file: text-only suggestions are never sent to the AI or confirmed, and do not appear when a better candidate exists.
- `test/search.test.ts`: still passes after `parseSearch` moves.
- Server and web typecheck, web build, then a browser check of the full flow on desktop and phone widths.

## Owner decisions

1. Phase 3: open manual mail search to **all** users? Recommended: yes.
2. Phase 4: which real statements may be used for the measurement?
