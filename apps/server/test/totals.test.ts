import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import { parseSms } from '@finobix/parsers';
import { AccountsService, type AccountInput } from '../src/accounts/service.js';
import { CryptoService } from '../src/email/services/crypto.service.js';
import { z } from 'zod';
import { confirmWaitingPayments } from '../src/finance/auto-confirm.js';
import { CapturesService } from '../src/finance/captures.service.js';
import { requeueUnreadable } from '../src/finance/requeue-unreadable.js';
import { CategoryRulesService } from '../src/finance/category-rules.service.js';
import { financeCollections, type FinanceCollections } from '../src/finance/models.js';
import { TransactionsService, fromParsed, type NewTransaction } from '../src/finance/transactions.service.js';
import { mailCollections, type MailCollections, type MailMessage } from '../src/mail/models.js';
import { MailPoster } from '../src/mail/post.service.js';
import { freshExtraction, statementCollections, type StatementCollections, type StatementDoc, type StoredRow } from '../src/statements/extractor.js';
import { StatementReconciler } from '../src/statements/reconcile.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;
const skip = !uri && 'set FINOBIX_TEST_MONGODB_URI to run';
let client: MongoClient;
let db: Db;
let c: FinanceCollections;
let s: StatementCollections;
let mail: MailCollections;
let accounts: AccountsService;
let service: TransactionsService;
let reconciler: StatementReconciler;
let poster: MailPoster;
before(async () => {
  if (!uri) return;
  client = await new MongoClient(uri).connect();
  db = client.db(`finobix_totals_${process.pid}_${Date.now()}`);
  [c, s, mail] = await Promise.all([financeCollections(db), statementCollections(db), mailCollections(db)]);
  accounts = await AccountsService.create(db, new CryptoService('0123456789abcdef0123456789abcdef'));
  service = new TransactionsService(c, new CategoryRulesService(c), accounts);
  accounts.onAttached = (userId) => service.relateAll(userId);
  reconciler = new StatementReconciler(s, c.transactions, service, accounts);
  poster = new MailPoster(mail, { transactions: service, transactionDocs: c.transactions });
});
after(async () => { if (client) { await db.dropDatabase(); await client.close(); } });

const input = (over: Partial<AccountInput> = {}): AccountInput => ({ institution: 'HDFC', kind: 'bank', last4: '2222', name: null, parentAccountId: null, olderLast4: [], upiIds: [], ...over });
const card = { kind: 'credit_card' as const, last4: '3333' };
let n = 0;
const day = (d: string, time = '10:00') => new Date(`2026-10-${d}T${time}:00+05:30`);
const add = async (userId: string, over: Partial<NewTransaction>) => (await service.insert(userId, {
  source: 'sms', sourceRef: `r${++n}`, direction: 'debit', amountPaise: 10000, currency: 'INR', occurredAt: day('05'), institution: 'HDFC', accountKind: 'bank', accountLast4: '2222',
  channel: 'other', counterparty: null, reference: null, balancePaise: null, categoryId: 'shopping', categorySource: 'rule', status: 'confirmed', note: null, ...over,
}, { checkDuplicates: true }));
const onCard = { accountKind: 'card' as const, accountLast4: '3333', channel: 'card' as const };
const receipt = async (userId: string, id: string, extract: object, over: Partial<MailMessage> = {}) => {
  const doc = {
    _id: `${userId}-${id}`, userId, accountId: 'box', gmailId: id, from: 'x', fromEmail: 'x@x.in', subject: 'Receipt', date: day('05', '11:00'), mailType: 'receipt', stage: 'extracted', categoryId: 'shopping',
    extract: { title: 't', direction: 'debit', amountPaise: 49900, foreignAmount: null, amountGrounded: true, txnDate: '2026-10-05', merchant: null, reference: null, accountLast4: null, upiVpa: null, ...extract }, extractedAt: new Date(), ...over,
  } as unknown as MailMessage;
  await mail.messages.insertOne(doc);
  return (await poster.post(doc))!;
};
type R = Partial<StoredRow> & Pick<StoredRow, 'date' | 'amountPaise'>;
const statement = async (userId: string, id: string, rows: R[], meta: object = {}, status: 'verified' | 'needs_review' = 'verified') => {
  const doc: StatementDoc = {
    _id: `${userId}-${id}`, userId, filename: `${id}.pdf`, sizeBytes: 1, saved: true, createdAt: new Date(),
    extraction: {
      ...freshExtraction(), status, totals: { debitPaise: 0, creditPaise: 0, reconciled: true, differencePaise: 0 },
      meta: { institution: 'HDFC Bank Ltd', accountLast4: '2222', kind: 'bank', periodFrom: '2026-10-01', periodTo: '2026-10-31', openingPaise: 0, closingPaise: 0, ...meta },
    },
  };
  await s.documents.replaceOne({ _id: doc._id }, doc, { upsert: true });
  await s.rows.deleteMany({ statementId: doc._id });
  await s.rows.insertMany(rows.map((r, index) => ({ _id: `${doc._id}:${index}`, userId, statementId: doc._id, index, page: 1, narration: 'SHOP', ref: null, direction: 'debit', balancePaise: null, flags: [], ...r })));
  return doc;
};
const live = (userId: string) => c.transactions.find({ userId, deletedAt: null }).sort({ occurredAt: 1 }).toArray();

test('two equal payments to different merchants keep the correct receipts; an unclear one is not counted (D3)', { skip }, async () => {
  const music = await add('d3', { amountPaise: 49900, counterparty: 'TUNEBOX', occurredAt: day('05', '09:00') });
  const books = await add('d3', { amountPaise: 49900, counterparty: 'BOOKBARN', occurredAt: day('05', '10:59') });
  assert.equal((await receipt('d3', 'a', { merchant: 'Tunebox' })).transactionId, music.doc._id, 'not the nearest one');
  assert.equal((await receipt('d3', 'b', { merchant: 'Bookbarn' })).transactionId, books.doc._id);
  // A third merchant paid the same amount some other way: it does not take over a payment to someone else.
  assert.equal((await receipt('d3', 'c', { merchant: 'Teahouse' })).transaction, 'created');

  await add('d3b', { amountPaise: 49900, occurredAt: day('05', '09:00') });
  await add('d3b', { amountPaise: 49900, occurredAt: day('05', '13:00') });
  const unclear = await receipt('d3b', 'a', { merchant: 'Tunebox' });
  assert.equal(unclear.transaction, 'created');
  assert.match(unclear.note!, /not counted until you confirm/);
  assert.equal((await service.get('d3b', unclear.transactionId!)).status, 'needs_review');
});

test('a refund lowers spending; partial refunds add up and never exceed the purchase (D5)', { skip }, async () => {
  const buy = await add('d5', { amountPaise: 100000, counterparty: 'GOODSTORE' });
  const back = await add('d5', { amountPaise: 30000, direction: 'credit', counterparty: 'GOODSTORE ONLINE', refund: true, categoryId: 'income', occurredAt: day('09') });
  assert.equal(back.doc.refundOf, buy.doc._id);
  const sum = await service.summary('d5');
  assert.deepEqual([sum.spentPaise, sum.receivedPaise, sum.refundedPaise], [70000, 0, 30000]);
  assert.deepEqual(sum.byCategory, [{ categoryId: 'shopping', spentPaise: 70000, count: 1 }]);
  // More than what is left, or a credit that is no refund, is not linked.
  const more = await add('d5', { amountPaise: 80000, direction: 'credit', counterparty: 'GOODSTORE', refund: true, occurredAt: day('10') });
  assert.equal(more.doc.refundOf ?? null, null);
  await assert.rejects(service.chooseRefund('d5', more.doc._id, buy.doc._id), /more than the purchase/);
  assert.equal((await add('d5', { amountPaise: 500, direction: 'credit', counterparty: 'GOODSTORE', occurredAt: day('11') })).doc.refundOf ?? null, null);
  await service.chooseRefund('d5', back.doc._id, null);
  assert.equal((await service.summary('d5')).spentPaise, 100000);
  // The parser tells a refund from other credits.
  const parsed = parseSms({ id: 'x', address: 'VM-HDFCBK', body: 'Refund of Rs.300.00 credited to A/c XX2222 from GOODSTORE', date: Date.now() })!.transaction!;
  assert.equal(fromParsed(parsed, 'x').refund, true);
});

test('paying the card bill is a transfer: 10,000 of purchases count once (E2)', { skip }, async () => {
  await accounts.create('e2', input());
  await add('e2', { ...onCard, amountPaise: 1000000, occurredAt: day('02') });
  const paid = await add('e2', { amountPaise: 1000000, counterparty: 'CARD PAYMENT', occurredAt: day('20') });
  const got = await add('e2', { ...onCard, amountPaise: 1000000, direction: 'credit', occurredAt: day('21') });
  assert.equal((await service.summary('e2')).spentPaise, 2000000, 'the card is not saved yet');
  // Saving the card is enough: existing records are looked at again.
  await accounts.create('e2', input(card));
  assert.equal((await service.get('e2', paid.doc._id)).link?.transactionId, got.doc._id);
  const sum = await service.summary('e2');
  assert.deepEqual([sum.spentPaise, sum.receivedPaise, sum.transferredPaise], [1000000, 0, 1000000]);
  // Deleting one side frees the other.
  await service.softDelete('e2', got.doc._id);
  assert.equal((await service.get('e2', paid.doc._id)).link, null);
});

test('an AI-read payment counts at once and better evidence still confirms it', { skip }, async () => {
  const auto = { source: 'email' as const, confirmedBy: 'auto' as const, categorySource: 'ai' as const };
  const read = await add('a1', auto);
  assert.deepEqual(await service.summary('a1').then((x) => [x.spentPaise, x.waitingCount]), [10000, 0]);
  await add('a1', { occurredAt: day('05', '10:02') });
  assert.equal((await service.get('a1', read.doc._id)).confirmedBy, 'sources');
  assert.equal((await service.summary('a1')).spentPaise, 10000, 'counted once');
  // AI reading an email does not vouch for a bank message from a plain mobile number.
  const held = await add('a2', { status: 'needs_review' });
  await add('a2', auto);
  assert.equal((await service.get('a2', held.doc._id)).status, 'needs_review');
  await accounts.create('a3', input());
  const proven = await add('a3', auto);
  await reconciler.run(await statement('a3', 'a3', [{ date: '2026-10-05', amountPaise: 10000 }]));
  assert.equal((await service.get('a3', proven.doc._id)).confirmedBy, 'statement');
});

test('messages whose AI answer was rejected are read again, once, up to five times', { skip }, async () => {
  const rejected = '[\n  {\n    "code": "invalid_format",\n    "path": [ "occurredOn" ]\n  }\n]';
  const raw = (id: string, over: object) => ({
    _id: id, userId: 'rq', source: 'email', sourceRef: id, deviceId: null, sender: 'bank', subject: 's', body: 'paid', receivedAt: new Date(), status: 'failed',
    transactionId: null, attempts: 1, claimUntil: null, error: rejected, createdAt: new Date(), updatedAt: new Date(), ...over,
  }) as never;
  const purged = raw('rq3', {});
  delete (purged as { body?: string }).body;
  await c.rawMessages.insertMany([raw('rq1', {}), raw('rq2', { error: 'error 500' }), purged]);
  const letter = (id: string, over: object) => ({ _id: id, userId: 'rq', accountId: 'rq', gmailId: id, stage: 'classified', attempts: 5, failedRetries: 3, error: rejected, ...over }) as unknown as MailMessage;
  await mail.messages.insertMany([letter('rqm1', {}), letter('rqm2', { error: 'timeout' })]);
  await requeueUnreadable(db, c);
  const status = async (id: string) => (await c.rawMessages.findOne({ _id: id }))!;
  assert.deepEqual([(await status('rq1')).status, (await status('rq1')).attempts], ['pending_ai', 0]);
  assert.equal((await status('rq2')).status, 'failed', 'failed for another reason');
  assert.equal((await status('rq3')).status, 'failed', 'its text is gone');
  const read = (await mail.messages.findOne({ _id: 'rqm1' }))!;
  assert.deepEqual([read.attempts, read.failedRetries, read.error], [0, 0, null]);
  assert.equal((await mail.messages.findOne({ _id: 'rqm2' }))!.attempts, 5);

  const worker = new CapturesService(c, service, {} as never, {
    fromText: async () => z.object({ amount: z.number() }).parse({}) as never, fromImage: async () => { throw new Error(); }, categorize: async () => 'uncategorized',
  } as never);
  for (let n = 1; n <= 5; n++) {
    await c.rawMessages.updateOne({ _id: 'rq1' }, { $set: { claimUntil: null } });
    await worker.processNextRawMessage();
    assert.deepEqual([(await status('rq1')).attempts, (await status('rq1')).status], [n, n < 5 ? 'pending_ai' : 'failed']);
  }
  await requeueUnreadable(db, c);
  assert.equal((await status('rq1')).status, 'failed', 'runs once');
  await mail.messages.deleteMany({ userId: 'rq' });
});

test('payments that waited for review are confirmed once, except the doubtful ones', { skip }, async () => {
  const waiting = { status: 'needs_review' as const, source: 'email' as const };
  const plain = await add('m1', { ...waiting, amountPaise: 100 });
  const sms = await add('m1', { ...waiting, source: 'sms', amountPaise: 200 });
  const back = await add('m1', { ...waiting, amountPaise: 300, keepInReview: true });
  const unclear = await add('m1', { ...waiting, amountPaise: 400 });
  await mail.messages.insertOne({ _id: 'm1-unclear', userId: 'm1', accountId: 'm1', gmailId: 'm1', posting: { transaction: 'created', transactionId: unclear.doc._id, billIds: [], note: 'Several payments of this amount fit this receipt, so it waits for review.', postedAt: new Date() } } as unknown as MailMessage);
  await confirmWaitingPayments(db, c);
  const status = async (t: typeof plain) => { const x = await service.get('m1', t.doc._id); return [x.status, x.confirmedBy ?? null]; };
  assert.deepEqual(await status(plain), ['confirmed', 'auto']);
  for (const t of [sms, back, unclear]) assert.deepEqual(await status(t), ['needs_review', null]);
  const later = await add('m1', { ...waiting, amountPaise: 500 });
  await confirmWaitingPayments(db, c);
  assert.deepEqual(await status(later), ['needs_review', null], 'runs once');
});

test('an AI-read payment is confirmed when a bank message agrees, and can be taken back for good (E3)', { skip }, async () => {
  const ai = { source: 'email' as const, status: 'needs_review' as const, categorySource: 'ai' as const };
  const read = await add('e3', ai);
  assert.deepEqual(await service.summary('e3').then((x) => [x.spentPaise, x.waitingPaise, x.waitingCount]), [0, 10000, 1]);
  await add('e3', { ...ai, occurredAt: day('05', '10:01') });
  assert.equal((await service.get('e3', read.doc._id)).status, 'needs_review', 'two emails are not independent');
  await add('e3', { occurredAt: day('05', '10:02') });
  const confirmed = await service.get('e3', read.doc._id);
  assert.deepEqual([confirmed.status, confirmed.confirmedBy], ['confirmed', 'sources']);
  await service.update('e3', read.doc._id, { status: 'needs_review', confirmedBy: null, keepInReview: true });
  await add('e3', { occurredAt: day('05', '10:03') });
  assert.equal((await service.get('e3', read.doc._id)).status, 'needs_review');
});

test('a verified statement confirms, completes and offers what is missing; reading it again adds nothing (E1)', { skip }, async () => {
  const account = await accounts.create('e1', input());
  const seen = await add('e1', { amountPaise: 10000, occurredAt: day('05') });
  const review = await add('e1', { source: 'email', status: 'needs_review', amountPaise: 20000, occurredAt: day('06') });
  const extra = await add('e1', { amountPaise: 77700, occurredAt: day('10') });
  const late = await add('e1', { amountPaise: 88800, occurredAt: day('30') });
  const rows: R[] = [
    { date: '2026-10-05', amountPaise: 10000 }, { date: '2026-10-07', amountPaise: 20000, ref: '628709907888' },
    { date: '2026-10-12', amountPaise: 30000 }, { date: '2026-10-12', amountPaise: 30000 },
  ];
  assert.equal(await reconciler.run(await statement('e1', 'bad', rows, {}, 'needs_review')), null, 'only a verified statement counts');
  const doc = await statement('e1', 'oct', rows);
  assert.deepEqual(await reconciler.run(doc), { rows: 4, matched: 2, missing: [2, 3], notOnStatement: [extra.doc._id] });
  assert.equal((await live('e1')).length, 4, 'nothing is added without asking');
  assert.equal((await service.get('e1', seen.doc._id)).statement?.statementId, doc._id);
  const now = await service.get('e1', review.doc._id);
  assert.deepEqual([now.status, now.confirmedBy, now.reference], ['confirmed', 'statement', '628709907888']);
  assert.equal((await service.get('e1', late.doc._id)).notOnStatement ?? null, null, 'may be posted next month');

  const done = { rows: 4, matched: 4, missing: [], notOnStatement: [extra.doc._id] };
  assert.deepEqual(await reconciler.addMissing(doc), done);
  assert.deepEqual(await reconciler.addMissing(await statement('e1', 'oct', rows)), done, 'read again');
  const all = await live('e1');
  assert.equal(all.length, 6, 'two real equal payments on one day are both kept');
  assert.ok(all.every((t) => t.financeAccountId === account._id));
  // The SMS of an added payment arrives late: it joins it.
  assert.equal((await add('e1', { amountPaise: 30000, occurredAt: day('12', '18:00') })).created, false);
  assert.equal((await add('e1', { amountPaise: 30000, occurredAt: day('12', '19:00') })).created, false);
  assert.equal((await add('e1', { amountPaise: 30000, occurredAt: day('12', '21:00') })).created, true, 'a third one is new');
});

test('overlapping statements count each payment once (E5)', { skip }, async () => {
  await accounts.create('e5', input());
  const oct: R[] = [{ date: '2026-10-05', amountPaise: 10000 }, { date: '2026-10-05', amountPaise: 10000 }, { date: '2026-10-09', amountPaise: 5000 }];
  await reconciler.addMissing(await statement('e5', 'month', oct));
  const total = (await service.summary('e5')).spentPaise;
  assert.equal(total, 25000);
  const year = await reconciler.addMissing(await statement('e5', 'year', [{ date: '2026-09-01', amountPaise: 700 }, ...oct], { periodFrom: '2026-04-01' }));
  assert.deepEqual([year!.matched, year!.missing], [4, []]);
  assert.equal((await service.summary('e5')).spentPaise, total + 700);
});

test('a statement with two cards puts each charge on its own card (E4)', { skip }, async () => {
  const main = await accounts.create('e4', input(card));
  const addOn = await accounts.create('e4', input({ ...card, last4: '4444' }));
  await reconciler.addMissing(await statement('e4', 'cc', [
    { date: '2026-10-05', amountPaise: 100, cardLast4: '3333' }, { date: '2026-10-06', amountPaise: 200, cardLast4: '4444' }, { date: '2026-10-07', amountPaise: 300 },
  ], { kind: 'credit_card', accountLast4: '3333' }));
  assert.deepEqual((await live('e4')).map((t) => [t.amountPaise, t.financeAccountId]), [[100, main._id], [200, addOn._id], [300, main._id]]);
});

test('a missing SMS shows as a balance gap, and nothing is created from it (E7)', { skip }, async () => {
  const account = await accounts.create('e7', input());
  const sms = async (amountPaise: number, balancePaise: number, time: string, skipped = false) => {
    if (skipped) return;
    await add('e7', { amountPaise, balancePaise, occurredAt: day('05', time) });
    await service.recordBalance('e7', { institution: 'HDFC', accountKind: 'bank', accountLast4: '2222', balancePaise, reportedAt: day('05', time).toISOString(), source: 'sms' }, `b${++n}`);
  };
  await sms(10000, 100000, '09:00');
  await sms(50000, 50000, '10:00');
  assert.deepEqual(await accounts.balanceGaps('e7'), []);
  await sms(20000, 30000, '11:00', true);
  await sms(5000, 25000, '12:00');
  assert.deepEqual(await accounts.balanceGaps('e7'), [{ financeAccountId: account._id, from: day('05', '10:00').toISOString(), to: day('05', '12:00').toISOString(), differencePaise: -20000 }]);
  assert.equal((await live('e7')).length, 3);
});

test('a transfer or refund link the user removed is not added again (user choices stay)', { skip }, async () => {
  await accounts.create('undo', input());
  await accounts.create('undo', input(card));
  const paid = await add('undo', { amountPaise: 70000, occurredAt: day('20') });
  const got = await add('undo', { ...onCard, amountPaise: 70000, direction: 'credit', occurredAt: day('21') });
  assert.equal((await service.get('undo', paid.doc._id)).link?.kind, 'self_transfer');
  await service.unlink('undo', paid.doc._id);
  const buy = await add('undo', { amountPaise: 100000, counterparty: 'GOODSTORE' });
  const back = await add('undo', { amountPaise: 30000, direction: 'credit', counterparty: 'GOODSTORE', refund: true, occurredAt: day('09') });
  assert.equal(back.doc.refundOf, buy.doc._id);
  await service.chooseRefund('undo', back.doc._id, null);
  await service.relateAll('undo');
  for (const id of [paid.doc._id, got.doc._id]) assert.equal((await service.get('undo', id)).link, null);
  assert.equal((await service.get('undo', back.doc._id)).refundOf, null);
  assert.equal((await service.summary('undo')).spentPaise, 170000);
});

test('payments are checked over the whole statement period, also far from any row (E1)', { skip }, async () => {
  await accounts.create('period', input());
  const early = await add('period', { amountPaise: 1100, occurredAt: day('02') });
  const late = await add('period', { amountPaise: 2200, occurredAt: day('25') });
  await add('period', { amountPaise: 3300, occurredAt: new Date('2026-09-20T10:00:00+05:30') });
  const result = await reconciler.run(await statement('period', 'oct', [{ date: '2026-10-14', amountPaise: 500 }]));
  assert.deepEqual(result!.notOnStatement, [early.doc._id, late.doc._id]);
});
