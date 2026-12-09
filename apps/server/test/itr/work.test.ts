import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { itrCollections, type Bill, type Statement, type StatementRow } from '../../src/itr/models.js';
import type { EmailSource } from '../../src/email/services/attachment.service.js';
import { GmailApiError } from '../../src/email/services/gmail.service.js';
import { BillsService } from '../../src/itr/services/bills.service.js';
import { InvoiceSearchService } from '../../src/itr/services/invoice-search.service.js';
import { statementProgress } from '../../src/itr/services/statement-progress.js';
import { ItrWork } from '../../src/itr/work.js';
import { connectDatabase } from '../../src/shared/db.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;

async function setup(t: test.TestContext) {
  const database = await connectDatabase(uri!, 'finobix_itr_work_' + randomUUID().replaceAll('-', ''));
  t.after(async () => {
    await database.db.dropDatabase();
    await database.close();
  });
  return itrCollections(database.db);
}

test('ITR work: user requests, review and matching while a scan runs', { skip: !uri }, async t => {
  const c = await setup(t);
  const userId = randomUUID();
  const reconciled: string[] = [];
  const work = new ItrWork(c, null as never, null as never, null as never, async () => true, async (_user, fy) => {
    reconciled.push(fy);
  });

  await t.test('the worker yields to a waiting user request after its current document', async () => {
    const gate = () => { let open!: () => void; return { wait: new Promise<void>(r => { open = r; }), open: () => open() }; };
    const until = async (check: () => Promise<boolean>) => { while (!(await check())) await sleep(10); };
    const documentGate = gate();
    const requestGate = gate();
    let requestRan = false;
    const document = work.handle(userId, () => documentGate.wait, { worker: true });
    await until(async () => Boolean((await c.work.findOne({ userId }))?.lease));
    const request = work.handle(userId, async () => { requestRan = true; await requestGate.wait; }, { waitMs: 10_000 });
    await until(async () => Boolean((await c.work.findOne({ userId }))?.wantedUntil));
    documentGate.open();
    await document;
    // Without yielding, the worker could take the lease again before the waiting request polls.
    await assert.rejects(work.handle(userId, async () => undefined, { worker: true }), { status: 409 });
    await until(async () => requestRan);
    requestGate.open();
    await request;
    assert.equal((await c.work.findOne({ userId }))?.wantedUntil, undefined, 'the request clears its claim');
    await work.handle(userId, async () => undefined, { worker: true });
  });

  await t.test('a completed scan reconciles its financial year', async () => {
    const now = Date.now();
    await c.runs.insertOne({
      _id: randomUUID(), userId, fy: '2025-26', accountIds: [], active: true, state: 'running',
      discovered: true, emailsScanned: 0, startedAt: now, updatedAt: now,
    });
    await work.runOnce();
    assert.equal((await c.runs.findOne({ userId }))?.state, 'completed');
    assert.deepEqual(reconciled, ['2025-26']);
  });

  await t.test('account deletion waits for uploads and blocks new work', async () => {
    const user = randomUUID();
    let markStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const upload = work.upload(user, async () => {
      markStarted();
      await released;
    }, 0);
    let purge: Promise<void> | undefined;
    try {
      await Promise.race([started, upload]);
      await assert.rejects(work.upload(user, async () => assert.fail('second upload ran'), 0), { status: 409 });
      purge = work.purge(user, async () => {
        assert.equal((await c.work.findOne({ userId: user }))?.uploadLease, undefined);
      });
      const deadline = Date.now() + 5_000;
      while (!(await c.work.findOne({ userId: user, deleting: true }))) {
        assert.ok(Date.now() < deadline, 'account deletion marked work for deletion');
        await sleep(10);
      }
      assert.equal((await c.work.findOne({ userId: user }))?.lease, undefined, 'purge must wait for the upload');
      await assert.rejects(work.handle(user, async () => assert.fail('worker ran'), { worker: true }), { status: 409 });
    } finally {
      release();
      await Promise.all([upload, purge]);
    }
    assert.equal(await c.work.findOne({ userId: user }), null);
  });

  await t.test('bills found in email are matched once after the last is read, not once per bill', async () => {
    const user = randomUUID();
    const fy = '2026-27';
    const passes: string[] = [];
    const read: string[] = [];
    const fakeBills = {
      process: async (bill: Bill) => {
        read.push(bill._id);
        await c.bills.updateOne({ _id: bill._id }, { $set: { status: 'extracted' } });
      },
      dedupe: async () => undefined,
    };
    const worker = new ItrWork(c, null as never, fakeBills as never, null as never, async () => true, async (_user, year) => {
      passes.push(year);
    });
    const now = Date.now();
    await c.bills.insertMany([1, 2, 3].map(n => ({
      _id: randomUUID(), userId: user, fy, messageId: `mail:${n}`, documentSource: 'email_body' as const, filename: 'email.txt',
      mimeType: 'text/plain', emailDate: now, subject: 'Receipt', fromEmail: 'shop@example.com', reasons: [],
      status: 'candidate' as const, standalone: true, createdAt: now + n, updatedAt: now,
    })));
    await worker.wake(user);
    for (let i = 0; i < 3; i++) await worker.runOnce();
    assert.equal(read.length, 3);
    assert.deepEqual(passes, [], 'no matching pass while bills are still being read');
    assert.deepEqual((await c.work.findOne({ userId: user }))?.reconcileFys, [fy]);
    await worker.runOnce();
    assert.deepEqual(passes, [fy], 'one pass for the three bills');
    await worker.runOnce();
    assert.deepEqual(passes, [fy], 'nothing left to do');
  });

  await t.test('statement progress says which step runs and how far the search got', async () => {
    const user = randomUUID();
    const now = Date.now();
    const statement = {
      _id: randomUUID(), userId: user, fy: '2026-27', source: 'upload', filename: 's.pdf', mimeType: 'application/pdf', size: 1,
      sha256: randomUUID(), storageKey: 'k', status: 'parsed', verification: { status: 'verified' }, createdAt: now, updatedAt: now,
    } as unknown as Statement;
    await c.rows.insertMany([0, 1, 2, 3].map(i => ({
      _id: `${statement._id}:${i}`, userId: user, statementId: statement._id, fy: '2026-27', rowIndex: i, date: '2026-05-01',
      narration: 'x', direction: i === 3 ? 'credit' : 'debit', amountPaise: 100, grounded: true, dedupeKey: String(i), createdAt: now, updatedAt: now,
    }) as unknown as StatementRow));
    await c.matches.insertOne({ _id: randomUUID(), userId: user, source: 'statement', transactionId: `${statement._id}:0`, fy: '2026-27',
      billIds: ['b1'], rejectedBillIds: [], status: 'auto_matched', reasons: [], candidates: [], updatedAt: now });
    const at = (fields: Partial<Statement>) => statementProgress(c, { ...statement, ...fields });
    assert.equal((await at({ matchingPending: true }))?.phase, 'checking');
    assert.equal((await at({ matchingPending: true, matchingStage: 'matching' }))?.phase, 'matching');
    assert.deepEqual(await at({ emailSearchStatus: 'queued', savedSearchPending: true, savedSearchAfter: 1 }),
      { phase: 'saved_mail', rowsTotal: 3, rowsSearched: 2, rowsWithBills: 1, billsFound: 0, billsReading: 0, billsWithErrors: 0 });
    assert.equal((await at({ emailSearchStatus: 'searching', emailSearchAfter: 0 }))?.rowsSearched, 1);
    assert.equal((await at({ emailSearchStatus: 'failed', emailSearchAfter: 0 }))?.phase, 'failed');
    assert.deepEqual(await at({ emailSearchStatus: 'complete' }), { phase: 'done', rowsTotal: 3, rowsSearched: 3, rowsWithBills: 1, billsFound: 0, billsReading: 0, billsWithErrors: 0 });
    await c.bills.insertOne({ _id: randomUUID(), userId: user, fy: '2026-27', messageId: 'mail:9', documentSource: 'email_body', filename: 'email.txt',
      mimeType: 'text/plain', emailDate: now, subject: 'Receipt', fromEmail: 'a@b.c', reasons: [], status: 'candidate', standalone: true, statementSearchIds: [statement._id],
      createdAt: now, updatedAt: now });
    assert.deepEqual(await at({ emailSearchStatus: 'reading' }), { phase: 'reading_bills', rowsTotal: 3, rowsSearched: 3, rowsWithBills: 1, billsFound: 1, billsReading: 1, billsWithErrors: 0 });
    assert.equal(await statementProgress(c, { ...statement, status: 'parsing' }), undefined);
  });

  await t.test('automatic search stays local and a Gmail retry keeps completed pages and messages', async () => {
    const user = randomUUID();
    const fy = '2026-27';
    const now = Date.now();
    const id = randomUUID();
    const statement = {
      _id: id, userId: user, fy, status: 'parsed', matchingPending: true, verification: { status: 'verified' },
      sha256: randomUUID(), filename: 'statement.csv', createdAt: now, updatedAt: now,
    } as Statement;
    await c.statements.insertOne(statement);
    await c.rows.insertOne({
      _id: `${id}:0`, userId: user, statementId: id, fy, rowIndex: 0, date: '2026-12-05', amountPaise: 49900,
      direction: 'debit', narration: 'UPI/SHOP/PAYTM', dedupeKey: 'shop',
    } as StatementRow);
    await c.matches.insertOne({ _id: randomUUID(), userId: user, source: 'statement', transactionId: `${id}:0`, fy,
      billIds: ['weak-bill'], rejectedBillIds: [], status: 'suggested', reasons: [], candidates: [], updatedAt: now });

    const pages: (string | undefined)[] = [];
    const reads: string[] = [];
    let fail = true;
    let crosschecks = 0;
    let matches = 0;
    const email: Partial<EmailSource> = {
      searchMailboxes: async () => [{ accountId: 'mailbox', email: 'owner@example.com' }],
      searchPage: async (_user, _accountId, query, token) => {
        assert.match(query, /"shop"/i);
        assert.doesNotMatch(query, /paytm/i);
        pages.push(token);
        return token ? { ids: ['readable', 'retry'] } : {
          ids: Array.from({ length: 50 }, (_, i) => String(i)), nextPage: 'next',
        };
      },
      getMessage: async (_user, ref) => {
        reads.push(ref.gmailMessageId);
        if (ref.gmailMessageId !== 'retry') throw new GmailApiError(404, 'message deleted after listing');
        if (fail) throw new Error('temporary mailbox error');
        return {
          gmailMessageId: ref.gmailMessageId, date: Date.parse('2026-12-05T10:00:00Z'),
          folders: ['inbox'], attachments: [], fromEmail: 'shop@example.com', from: 'Shop <shop@example.com>',
          subject: 'Payment receipt', snippet: 'Payment successful. Total Rs.499', textBody: 'Payment successful. Total Rs.499',
          threadId: 'thread', labelIds: ['INBOX'], isRead: true, isStarred: false, isArchived: false, isTrash: false,
          to: [], cc: [], bcc: [],
        };
      },
      saveCandidate: async (_user, ref, message) => ({
        message: {
          _id: 'saved-gmail-receipt', userId: user, accountId: ref.accountId, gmailMessageId: ref.gmailMessageId,
          date: message.date, fromEmail: message.fromEmail, subject: message.subject, textBody: message.snippet,
        },
        attachments: [],
      }),
    };
    const bills = {
      settings: async () => ({ merchantAliases: {}, senderDomains: [] }),
      process: async (bill: Bill) => c.bills.updateOne({ _id: bill._id }, { $set: { status: 'extracted' } }),
      dedupe: async () => undefined,
    };
    const finance = { find: () => ({ batchSize: () => [] }) };
    const invoices = new InvoiceSearchService(c, email as EmailSource, bills as never, finance as never, null as never, null as never);
    const worker = new ItrWork(c, email as EmailSource, bills as never, null as never, async () => true, async () => { matches++; },
      undefined, { run: async () => { crosschecks++; } } as never, invoices);
    await worker.wake(user);
    const read = async () => (await c.statements.findOne({ _id: id }))!;
    for (let i = 0; i < 4; i++) await worker.runOnce();
    const automaticallySearched = await read();
    assert.equal(automaticallySearched.emailSearchStatus, 'complete');
    assert.equal(pages.length, 0);
    assert.equal(crosschecks, 1);
    assert.equal(matches, 1);

    await invoices.queue(automaticallySearched, { gmail: true });
    for (let i = 0; i < 5 && (await read()).emailSearchStatus !== 'failed'; i++) await worker.runOnce();
    const failed = await read();
    assert.equal(failed.emailSearchStatus, 'failed');
    assert.match(failed.emailSearchError!, /Gmail/);
    assert.deepEqual(pages, [undefined, 'next']);
    assert.equal(reads.length, 52, 'a weak suggestion did not prevent Gmail from searching both pages');
    assert.deepEqual(failed.gmailBatch?.mailboxes[0].pending, ['retry']);

    fail = false;
    await invoices.queue(failed, { gmail: true });
    await worker.runOnce();
    assert.equal((await read()).emailSearchStatus, 'reading');
    assert.deepEqual(pages, [undefined, 'next'], 'the search resumed without listing messages again');
    assert.equal(reads.length, 53);
    assert.equal(reads.at(-1), 'retry');
    assert.equal((await statementProgress(c, await read()))?.billsReading, 1);
    await worker.runOnce();
    assert.equal((await read()).emailSearchStatus, 'reading', 'bill reading finishes before the final matching pass');
    await worker.runOnce();
    assert.equal((await read()).emailSearchStatus, 'reading');
    await worker.runOnce();
    assert.equal((await read()).emailSearchStatus, 'complete');
    assert.equal(crosschecks, 1);
    assert.equal(matches, 2, 'one initial pass and one pass for bills found in email');
  });

  await t.test('review rejects a stale copy of a bill', async () => {
    const bills = new BillsService(c, {} as never, null as never, null as never, null as never);
    const now = Date.now();
    const bill: Bill = {
      _id: randomUUID(), userId, fy: '2025-26', runId: randomUUID(), accountId: randomUUID(), messageId: randomUUID(),
      documentSource: 'email_body', filename: 'email.txt', mimeType: 'text/plain', emailDate: now, subject: 'Invoice',
      fromEmail: 'billing@example.com', reasons: ['gmail_query'], status: 'needs_review', createdAt: now, updatedAt: now,
    };
    await c.bills.insertOne(bill);
    await bills.review(bill, 'edit', { title: 'Hosting' });
    await assert.rejects(bills.review(bill, 'reject'), { status: 409 });
    assert.equal((await bills.get(userId, bill._id)).status, 'needs_review');
    assert.equal((await bills.review(await bills.get(userId, bill._id), 'reject')).status, 'rejected');
  });
});
