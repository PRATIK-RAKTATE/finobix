import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import { mailboxId } from '../src/email/index.js';
import type { EmailAccount } from '../src/email/models.js';
import type { ParsedGmailMessage } from '../src/email/services/gmail.service.js';
import { sanitizeEmailHtml } from '../src/email/services/sanitize.service.js';
import { financeCollections, type TransactionDoc } from '../src/finance/models.js';
import { TransactionsService } from '../src/finance/transactions.service.js';
import type { Extracted, MailAi } from '../src/mail/ai.service.js';
import { MailMatchIndexer } from '../src/mail/match-index.js';
import { mailCollections, type MailCollections } from '../src/mail/models.js';
import { MailPipeline } from '../src/mail/pipeline.service.js';
import { MailPoster } from '../src/mail/post.service.js';
import { MailStore, TEXT_VERSION } from '../src/mail/store.service.js';
import { scanCollection } from '../src/scan/models.js';
import { AdvancedScan } from '../src/scan/service.js';
import { BillMatcher, billCollections } from '../src/statements/bill-matcher.js';
import { freshExtraction, statementCollections, type StatementDoc } from '../src/statements/extractor.js';
import { createBlobStore, type BlobStore } from '../src/shared/blob-store.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;

const reader = (amountFor: () => string): MailAi => ({
  classify: async (_u, items) => items.map((it) => ({ i: it.i, isFinance: true, type: 'receipt' as const, categoryId: 'shopping', confidence: 0.9 })),
  extract: async (_u, input): Promise<Extracted> => {
    const amountText = amountFor() || (/Total paid ₹([\d,.]+)/.exec(input.text)?.[1] ?? '');
    const amount = Number(amountText.replace(/,/g, '')) || 0;
    return {
      title: input.subject, direction: 'debit', amount, currency: 'INR', amountText, txnDate: '2026-12-05', merchant: 'Swiggy',
      invoiceNo: null, reference: null, accountLast4: null, upiVpa: null, gstAmount: null, summary: `Paid ${amount}`, itrSectionHint: null,
      moneyMoved: true, type: 'receipt',
    };
  },
  extractImages: async () => { throw new Error('not used'); },
});

const receiptHtml = `<html><body><div style="display:none">Order delivered ${'&zwnj;&nbsp;'.repeat(60)}</div>
<table><tr><td>Hi, your Swiggy order is delivered</td></tr><tr><td>Item: Paneer Tikka x1 &#8377;349.00</td></tr>
<tr><td>Total paid &#8377;366.45 via UPI</td></tr></table></body></html>`;

const parsed = (id: string, subject: string, text: string, html?: string): ParsedGmailMessage => ({
  gmailMessageId: id, threadId: id, labelIds: ['INBOX'], folders: ['inbox'], isRead: true, isStarred: false, isArchived: false, isTrash: false,
  from: 'Swiggy <noreply@swiggy.in>', fromEmail: 'noreply@swiggy.in', to: [], cc: [], bcc: [], subject, snippet: '',
  textBody: text, htmlBody: html, date: Date.parse('2026-12-05T12:00:00+05:30'), sizeEstimate: 1000, attachments: [],
} as ParsedGmailMessage);

describe('Advanced scanning', { skip: !uri && 'set FINOBIX_TEST_MONGODB_URI to run' }, () => {
  let client: MongoClient;
  let db: Db;
  let c: MailCollections;
  let blobs: BlobStore;
  let dir: string;

  before(async () => {
    client = await MongoClient.connect(uri!);
    db = client.db(`finobix_scan_${process.pid}_${Date.now()}`);
    c = await mailCollections(db);
    dir = await mkdtemp(join(tmpdir(), 'finobix-scan-'));
    blobs = createBlobStore({}, { production: false, localDir: dir });
  });
  after(async () => {
    await db.dropDatabase();
    await client.close();
    await rm(dir, { recursive: true, force: true });
  });

  const account = (userId: string): EmailAccount => ({
    _id: mailboxId(userId, `${userId}@gmail.com`), userId, email: `${userId}@gmail.com`, status: 'connected', syncStatus: 'idle',
    credentials: { iv: '', tag: '', ciphertext: '' }, createdAt: 0, updatedAt: 0,
  } as EmailAccount);

  test('rebuilds stored text without Gmail, re-reads the hidden receipt, and the statement charge finds its bill', async () => {
    const userId = 'u1';
    const acc = account(userId);
    const store = new MailStore(c, blobs, { getAttachmentBytes: async () => { throw new Error('Gmail must not be called'); } });
    // Stored by the old code: the "view in browser" stub won over the HTML receipt, and the sorter called it a promotion.
    await store.save(acc, parsed('hidden', 'Your Swiggy order', 'View this email in your browser: https://x.example', sanitizeEmailHtml(receiptHtml)));
    // A mail the user marked as not financial: never re-read, even though it shows an amount.
    await store.save(acc, parsed('promo', 'Sale', 'Amount paid back as cashback ₹50.00 on your next order'));
    await c.messages.updateMany({ userId }, {
      $set: { stage: 'done', isFinance: false, mailType: 'promotion', confidence: 0.9, classifiedAt: new Date() }, $unset: { textVersion: '' },
    });
    await c.messages.updateOne({ gmailId: 'promo' }, { $set: { userCorrected: true } });
    const indexer = new MailMatchIndexer(c, store);
    while (await indexer.indexOnce()) { /* keys from the old stub text */ }

    const txns = db.collection<TransactionDoc>('transactions');
    const poster = new MailPoster(c, { transactions: new TransactionsService(await financeCollections(db)), transactionDocs: txns });
    const ai = reader(() => '');
    const extracted: string[] = [];
    const pipeline = new MailPipeline(c, store, { ...ai, extract: async (u, input, s) => { extracted.push(input.subject); return ai.extract(u, input, s); } },
      async () => [{ id: 'shopping', label: 'Shopping' }], 0, async () => [], async (doc) => { await poster.post(doc); });

    const sc = { ...await statementCollections(db), ...await billCollections(db) };
    const statement: StatementDoc = {
      _id: 'st-1'.padEnd(64, '0'), userId, filename: 'hdfc-dec.pdf', sizeBytes: 1, saved: true, createdAt: new Date(),
      extraction: { ...freshExtraction(), status: 'needs_review', meta: { institution: 'HDFC', accountLast4: '1234', kind: 'bank', periodFrom: '2026-12-01', periodTo: '2026-12-31', openingPaise: null, closingPaise: null } },
    } as StatementDoc;
    await sc.documents.insertOne(statement);
    await sc.rows.insertOne({ _id: `${statement._id}:0`, userId, statementId: statement._id, index: 0, page: 1, balancePaise: null, flags: [],
      date: '2026-12-05', narration: 'UPI/SWIGGY/swiggy@icici', ref: null, direction: 'debit', amountPaise: 36645 } as never);

    const scan = new AdvancedScan({ scans: await scanCollection(db), mail: { c, store }, statements: { c: sc, matcher: new BillMatcher(db, sc, null) } });
    const plan = await scan.plan(userId);
    assert.equal(plan.toRebuild, 2);
    assert.equal(plan.debitRows, 1);
    await scan.start(userId);
    await assert.rejects(scan.start(userId), /already running/);

    assert.equal(await scan.tickOnce(), true); // baseline
    let doc = (await scan.view(userId)).scan!;
    assert.equal(doc.step, 'rebuild_text');
    assert.deepEqual([doc.baseline[0].debitRows, doc.baseline[0].withBill, doc.baseline[0].withCandidates], [1, 0, 0]);

    assert.equal(await scan.tickOnce(), true); // rebuild, then on to the AI step
    const hidden = await c.messages.findOne({ gmailId: 'hidden' });
    assert.equal(hidden?.textVersion, TEXT_VERSION);
    assert.match(hidden!.textHead, /Total paid ₹366\.45/, 'the text now comes from the HTML');
    assert.doesNotMatch(hidden!.textHead, /&zwnj;|Order delivered/);
    assert.equal(hidden?.match, undefined, 'match keys are rebuilt from the new text');
    assert.equal(hidden?.stage, 'classified', 'sent back to the AI reader');
    assert.equal((await c.messages.findOne({ gmailId: 'promo' }))?.stage, 'done', "the user's correction stands");
    doc = (await scan.view(userId)).scan!;
    assert.equal(doc.step, 'ai');
    assert.deepEqual(doc.counts.reread, { payment_in_non_finance: 1 });

    assert.equal(await scan.tickOnce(), false, 'waits while the AI has queued mail');
    while (await pipeline.extractOnce()) { /* the normal mail worker */ }
    assert.deepEqual(extracted, ['Your Swiggy order']);
    const read = await c.messages.findOne({ gmailId: 'hidden' });
    assert.equal(read?.mailType, 'receipt', "the reader's type replaces the wrong sort");
    assert.equal(read?.extract?.amountPaise, 36645);
    assert.equal(await scan.tickOnce(), false, 'waits for the mail to be indexed');
    while (await indexer.indexOnce()) { /* the normal index worker */ }

    assert.equal(await scan.tickOnce(), true); // AI step done
    assert.equal(await scan.tickOnce(), true); // search queue
    assert.equal(await scan.tickOnce(), true); // matches the statement
    assert.equal(await scan.tickOnce(), true); // search done
    assert.equal(await scan.tickOnce(), true); // report
    doc = (await scan.view(userId)).scan!;
    assert.equal(doc.status, 'done', doc.error ?? '');
    assert.equal(doc.counts.statementsMatched, 1);
    assert.equal(doc.after[0].withCandidates + doc.after[0].withBill, 1, 'the charge found the receipt');
    const bill = await sc.bills.findOne({ statementId: statement._id });
    assert.equal(bill?.mailId, read!._id);
    assert.ok(Object.values(doc.steps).every((s) => s.status === 'done'));

    // Running it again reads nothing new.
    await scan.start(userId);
    while (await scan.tickOnce()) { /* until it waits or finishes */ }
    assert.deepEqual(extracted, ['Your Swiggy order']);
    assert.equal((await scan.view(userId)).scan?.status, 'done');
  });

  test('a hold longer than a tick is stale, except while statements are matched', async () => {
    const userId = 'u3';
    const scans = await scanCollection(db);
    const sc = { ...await statementCollections(db), ...await billCollections(db) };
    const scan = new AdvancedScan({ scans, mail: { c, store: new MailStore(c, blobs, { getAttachmentBytes: async () => Buffer.alloc(0) }) }, statements: { c: sc, matcher: new BillMatcher(db, sc, null) } });
    await scan.start(userId);
    const hold = async (step: string, minutes: number) => {
      await scans.updateOne({ _id: userId }, { $set: { step, leaseUntil: new Date(Date.now() + minutes * 60_000), leaseToken: 'dead-server' } } as never);
    };

    await hold('baseline', 1);
    assert.equal(await scan.tickOnce(), false, 'a live tick is left alone');
    await hold('search', 25);
    assert.equal(await scan.tickOnce(), false, 'statement matching may hold the scan for 30 minutes');
    await hold('rebuild_text', 25);
    assert.equal(await scan.tickOnce(), true, 'a 30-minute hold left by an older server is taken over');
  });

  test('a re-read mail corrects the transaction it added, unless the user confirmed it', async () => {
    const userId = 'u2';
    const store = new MailStore(c, blobs, { getAttachmentBytes: async () => Buffer.alloc(0) });
    const txns = db.collection<TransactionDoc>('transactions');
    const poster = new MailPoster(c, { transactions: new TransactionsService(await financeCollections(db)), transactionDocs: txns });
    let total = '349.00';
    const pipeline = new MailPipeline(c, store, reader(() => total), async () => [{ id: 'shopping', label: 'Shopping' }], 0, async () => [],
      async (doc) => { await poster.post(doc); });
    await store.save(account(userId), parsed('r1', 'Order receipt', 'Item ₹349.00\nTaxes ₹17.45\nTotal paid ₹366.45'));
    while (await pipeline.classifyOnce()) { /* sort */ }
    while (await pipeline.extractOnce()) { /* read: the old reader took the item price */ }
    const mail = (await c.messages.findOne({ userId, gmailId: 'r1' }))!;
    const txnId = mail.posting!.transactionId!;
    assert.equal((await txns.findOne({ _id: txnId }))?.amountPaise, 34900);

    total = '366.45';
    await c.messages.updateOne({ _id: mail._id }, { $set: { stage: 'classified', attempts: 0 } });
    while (await pipeline.extractOnce()) { /* read again */ }
    assert.equal((await txns.findOne({ _id: txnId }))?.amountPaise, 36645, 'the transaction is corrected');
    assert.equal(await txns.countDocuments({ userId, deletedAt: null }), 1, 'no second transaction');

    await txns.updateOne({ _id: txnId }, { $set: { status: 'confirmed', confirmedBy: null } });
    total = '1.00';
    await c.messages.updateOne({ _id: mail._id }, { $set: { stage: 'classified', attempts: 0 } });
    while (await pipeline.extractOnce()) { /* read again */ }
    assert.equal((await txns.findOne({ _id: txnId }))?.amountPaise, 36645, 'a confirmed transaction is left alone');
  });
});
