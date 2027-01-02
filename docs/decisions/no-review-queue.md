# No review queue

**Date:** 2 January 2027
**Decided by:** the owner

Payments AI reads from emails, receipts and pasted text are counted at once. The Review page (web) and Review tab (Android) are gone.

- These records have `status: 'confirmed'` and `confirmedBy: 'auto'`. Their amount, date and direction stay editable, and a bank message or a verified statement can still confirm them (`sources`, `statement`).
- Payments that were already waiting are confirmed once, when the server starts (`apps/server/src/finance/auto-confirm.ts`).

Three kinds keep `status: 'needs_review'`. They are listed in Transactions with a "needs review" mark, are not in totals, and are confirmed from the transaction itself:

- Bank messages from a plain mobile number: anyone can send a fake one.
- Receipts that fit several recorded payments of the same amount: counting them could count one payment twice.
- Automatic confirmations the user took back.
