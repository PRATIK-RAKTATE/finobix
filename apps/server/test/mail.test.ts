import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import { MongoClient, type Db } from 'mongodb';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { createApp, type FinobixApp } from '../src/app.js';
import { BrainerError, createBrainer } from '../src/brainer/index.js';
import { mailboxId } from '../src/email/index.js';
import type { EmailAccount } from '../src/email/models.js';
import { GmailApiError, GmailAuthError, type GmailHistoryPage, type ParsedGmailMessage } from '../src/email/services/gmail.service.js';
import { EMAIL_SYNC_FLOOR } from '../src/email/services/sync.service.js';
import { Extracted, type ClassifyInput, type MailAi } from '../src/mail/ai.service.js';
import { MailFetchService } from '../src/mail/fetch.service.js';
import { attachmentWaitMs, INLINE_BODY_BYTES, mailCollections, type MailCollections, type MailSyncState } from '../src/mail/models.js';
import { grounded, MAX_ATTEMPTS, MailPipeline, toMailExtract } from '../src/mail/pipeline.service.js';
import { ruleType } from '../src/mail/rules.js';
import { MailSearch, narrationTerms } from '../src/mail/search.service.js';
import { MailStore } from '../src/mail/store.service.js';
import { createBlobStore, type BlobStore } from '../src/shared/blob-store.js';
import { financeCollections, type TransactionDoc } from '../src/finance/models.js';
import { TransactionsService, type NewTransaction } from '../src/finance/transactions.service.js';
import { MailMatchIndexer } from '../src/mail/match-index.js';
import { MailPoster, toNewTransaction, transactionSkipReason } from '../src/mail/post.service.js';
import { buildPdf } from './itr/pdf.js';
import { loadConfig } from '../src/shared/config.js';
import { connectDatabase, type Database } from '../src/shared/db.js';

/** Run: FINOBIX_TEST_MONGODB_URI=mongodb://127.0.0.1:27027 pnpm --filter @finobix/server test */
const uri = process.env.FINOBIX_TEST_MONGODB_URI;
const DAY = 86_400_000;

test('a reconnected mailbox gets the same UUID', () => {
  const a = mailboxId('user-1', 'Me@Gmail.com');
  assert.equal(a, mailboxId('user-1', 'me@gmail.com'));
  assert.notEqual(a, mailboxId('user-2', 'me@gmail.com'));
  assert.ok(z.string().uuid().safeParse(a).success, a);
});

test('an amount is grounded only when it is written in the mail', () => {
  assert.equal(grounded('2,550.19', 2550.19, 'Total: ₹ 2,550.19 paid'), true);
  assert.equal(grounded('1,23,456.00', 123456, 'Amount Rs.1,23,456.00'), true);
  assert.equal(grounded('2550.1', 2550.1, 'Total 2,550.10'), true);
  assert.equal(grounded('999.00', 999, 'Total 2,550.10'), false);
  assert.equal(grounded('', 0, 'nothing'), false);
});

test('plain OTP, sign-in and social mail is sorted without AI; anything about money still goes to the AI', () => {
  const m = (subject: string, textHead = '', labelIds = ['INBOX'], attachments: unknown[] = []) => ({ subject, textHead, labelIds, attachments }) as Parameters<typeof ruleType>[0];
  assert.equal(ruleType(m('Your OTP for login', 'Use 123456')), 'otp_security');
  assert.equal(ruleType(m('Alert', 'Your OTP is 482913 for HDFC NetBanking')), 'otp_security');
  assert.equal(ruleType(m('New sign-in to your account')), 'otp_security');
  assert.equal(ruleType(m('Asha commented on your post', '', ['CATEGORY_SOCIAL'])), 'social');
  assert.equal(ruleType(m('Your OTP and invoice INV-9')), null, 'money words win');
  assert.equal(ruleType(m('Verification code', 'Code 1234', ['INBOX'], [{}])), null, 'attachments go to the AI');
  assert.equal(ruleType(m('Rs 499 renewal', '', ['CATEGORY_SOCIAL'])), null, 'social mail with an amount goes to the AI');
  assert.equal(ruleType(m('Weekly news', 'Stories this week')), null);
});

test('over-long or oddly written fields from the model are clipped, not rejected', () => {
  const e = Extracted.parse({
    title: 'Vendor bills', direction: 'none', amount: 155396, currency: 'Rs', amountText: '155,396', txnDate: null,
    merchant: 'Acron Plast (C5) - multiple vendors: Kiran Patil, Harsh Enterprises, Micro Moulds, Hi-Tech Pest Solutions, Mandagini Agencies, Arihant Steel Point Pvt. Ltd.',
    invoiceNo: null, reference: null, accountLast4: 'XX4821', upiVpa: null, gstAmount: null, summary: 'x'.repeat(900), itrSectionHint: null, moneyMoved: false,
  });
  assert.equal(e.merchant?.length, 120);
  assert.equal(e.summary.length, 600);
  assert.equal(e.accountLast4, '4821');
  assert.equal(e.currency, 'INR');
  assert.equal(Extracted.parse({ ...e, accountLast4: 'not shown' }).accountLast4, null);
  assert.equal(Extracted.parse({ ...e, txnDate: '23-12-2026' }).txnDate, '2026-12-23');
});

test('bank narrations become search words without UPI noise', () => {
  assert.deepEqual(narrationTerms('UPI/412345678901/RAILWAY CORP/railway@okaxis/Payment'), ['railway', 'corp', 'okaxis']);
  assert.deepEqual(narrationTerms('POS 4321 OPENROUTER INC USD'), ['openrouter', 'inc', 'usd']);
});

test('an extraction keeps rupees in paise and foreign money in its own currency', () => {
  const base: Extracted = {
    title: 'Invoice', direction: 'debit', amount: 30, currency: 'USD', amountText: '30.00', txnDate: '2026-12-04', merchant: 'OpenRouter',
    invoiceNo: 'INV-1', reference: null, accountLast4: null, upiVpa: null, gstAmount: null, summary: 'Credits', itrSectionHint: null, moneyMoved: true,
  };
  const usd = toMailExtract(base, new Date(), 'Total $30.00', []);
  assert.equal(usd.amountPaise, null);
  assert.deepEqual(usd.foreignAmount, { currency: 'USD', amountMinor: 3000, decimals: 2 });
  const inr = toMailExtract({ ...base, currency: 'INR', amount: 2550.19, amountText: '2,550.19', gstAmount: 389.01 }, new Date(), 'Rs 2,550.19', []);
  assert.equal(inr.amountPaise, 255019);
  assert.equal(inr.gstPaise, 38901);
  assert.equal(inr.amountGrounded, true);
  assert.equal(toMailExtract({ ...base, currency: 'XX1' }, new Date(), '', []).foreignAmount, null);
});

type FakeMail = {
  id: string;
  date: number;
  labels?: string[];
  subject?: string;
  text?: string;
  html?: string;
  attachments?: { name: string; mime: string; bytes: Buffer; size?: number }[];
};

/** A Gmail mailbox answering list (newest first, `after:` only), get, attachments and history. */
class FakeGmail {
  listCalls = 0;
  gets = 0;
  failListAfter = Infinity;
  flaky = new Set<string>();
  /** Page tokens Gmail no longer accepts (400). */
  expired = new Set<string>();
  /** Attachment downloads, and what each does instead of answering (by file name). */
  attachmentGets = 0;
  onAttachment = new Map<string, () => Promise<Buffer>>();
  /** Milliseconds each message download takes. */
  getDelayMs = 0;
  history: GmailHistoryPage['history'] = [];
  historyGone = false;
  historyId = '100';
  constructor(public mail: FakeMail[]) {}

  async getProfile() {
    return { emailAddress: 'me@gmail.com', historyId: this.historyId, messagesTotal: this.mail.length };
  }

  async listMessagePage(_a: EmailAccount, query: string | undefined, batch: number, pageToken?: string) {
    if (++this.listCalls > this.failListAfter) throw new Error('simulated crash');
    if (pageToken && this.expired.delete(pageToken)) throw new GmailApiError(400, 'Invalid pageToken');
    const afterMs = Number(/after:(\d+)/.exec(query ?? '')?.[1] ?? 0) * 1000;
    const beforeMs = Number(/before:(\d+)/.exec(query ?? '')?.[1] ?? Infinity) * 1000;
    const hits = this.mail.filter((m) => m.date > afterMs && m.date < beforeMs && !(m.labels ?? []).some((l) => l === 'SPAM' || l === 'TRASH')).sort((a, b) => b.date - a.date);
    const offset = Number(pageToken ?? 0);
    return {
      messages: hits.slice(offset, offset + batch).map((m) => ({ id: m.id })),
      nextPageToken: offset + batch < hits.length ? String(offset + batch) : undefined,
      resultSizeEstimate: hits.length,
    };
  }

  async getMessage(_a: EmailAccount, id: string): Promise<ParsedGmailMessage> {
    this.gets++;
    if (this.getDelayMs) await new Promise((r) => setTimeout(r, this.getDelayMs));
    if (this.flaky.has(id)) throw new GmailApiError(500, 'backend error');
    const m = this.mail.find((x) => x.id === id);
    if (!m) throw new GmailApiError(404, 'not found');
    return {
      gmailMessageId: id, threadId: id, labelIds: m.labels ?? ['INBOX'], folders: ['inbox'], isRead: true, isStarred: false, isArchived: false, isTrash: false,
      from: 'Shop <billing@shop.example>', fromEmail: 'billing@shop.example', to: ['me@gmail.com'], cc: [], bcc: [],
      subject: m.subject ?? `Mail ${id}`, snippet: (m.text ?? '').slice(0, 100), textBody: m.text ?? `Hello ${id}`, htmlBody: m.html,
      date: m.date, sizeEstimate: 1000,
      attachments: (m.attachments ?? []).map((a, i) => ({ gmailAttachmentId: `att-${id}-${i}-${Math.random()}`, filename: a.name, mimeType: a.mime, size: a.size ?? a.bytes.length })),
    };
  }

  async getAttachmentBytes(_a: EmailAccount, messageId: string, attachmentId: string) {
    const index = Number(attachmentId.split('-').at(-2));
    const a = this.mail.find((m) => m.id === messageId)!.attachments![index];
    this.attachmentGets++;
    return this.onAttachment.get(a.name)?.() ?? a.bytes;
  }

  async listHistory(_a: EmailAccount, startHistoryId: string): Promise<GmailHistoryPage> {
    if (this.historyGone) throw new GmailApiError(404, 'history gone');
    return { history: Number(startHistoryId) < Number(this.historyId) ? this.history : [], historyId: this.historyId };
  }
}

class FakeAi implements MailAi {
  classifyCalls: ClassifyInput[][] = [];
  extractCalls = 0;
  imageCalls: string[][] = [];
  texts: string[] = [];
  failNext: Error | null = null;
  async classify(_u: string, items: ClassifyInput[]) {
    this.classifyCalls.push(items);
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      throw e;
    }
    return items.map((it) => {
      const finance = /invoice|receipt|debited|bill/i.test(it.subject + it.text);
      const unsure = /maybe/i.test(it.subject);
      const type = /debited/i.test(it.subject) ? 'bank_alert' as const : /statement/i.test(it.subject) ? 'statement' as const : finance ? 'invoice' as const : 'newsletter' as const;
      return { i: it.i, isFinance: finance, type, categoryId: finance ? 'shopping' : 'nope', confidence: unsure ? 0.3 : 0.9 };
    });
  }
  async extract(_u: string, input: { subject: string; text: string }): Promise<Extracted> {
    this.extractCalls++;
    this.texts.push(input.text);
    const amount = Number(/Total (?:₹|Rs )([\d,.]+)/.exec(input.text)?.[1].replace(/,/g, '') ?? 0);
    return {
      title: input.subject, direction: 'debit', amount, currency: 'INR', amountText: amount ? amount.toFixed(2) : '', txnDate: null,
      merchant: /from (\w+)/.exec(input.text)?.[1] ?? null, invoiceNo: /INV-\d+/.exec(input.text)?.[0] ?? null,
      reference: /UTR (\w+)/.exec(input.text)?.[1] ?? null,
      accountLast4: null, upiVpa: null, gstAmount: null, summary: `Paid ${amount}`, itrSectionHint: null, moneyMoved: !/due/i.test(input.subject),
    };
  }
  async extractImages(u: string, input: { from: string; subject: string; date: string; text: string }, images: string[]): Promise<Extracted> {
    this.imageCalls.push(images);
    return { ...(await this.extract(u, { ...input, text: 'Total ₹499.00' })), amountText: '' };
  }
}

describe('Full-mailbox store', { skip: !uri && 'set FINOBIX_TEST_MONGODB_URI to run' }, () => {
  let client: MongoClient;
  let db: Db;
  let c: MailCollections;
  let blobs: BlobStore;
  let dir: string;

  before(async () => {
    client = await MongoClient.connect(uri!);
    db = client.db(`finobix_mail_${Date.now()}`);
    c = await mailCollections(db);
    dir = await mkdtemp(join(tmpdir(), 'finobix-mail-'));
    blobs = createBlobStore({}, { production: false, localDir: dir });
  });
  after(async () => {
    await db.dropDatabase();
    await client.close();
    await rm(dir, { recursive: true, force: true });
  });

  const accounts = () => db.collection<EmailAccount>('email_accounts');
  const account = async (userId: string): Promise<EmailAccount> => {
    const a: EmailAccount = {
      _id: mailboxId(userId, `${userId}@gmail.com`), userId, email: `${userId}@gmail.com`, status: 'connected', syncStatus: 'idle',
      credentials: { iv: '', tag: '', ciphertext: '' }, createdAt: 0, updatedAt: 0,
    };
    await accounts().insertOne(a);
    return a;
  };

  test('downloads every message since the floor, resumes after a crash, and keeps bodies and attachments', async () => {
    const acc = await account('u1');
    const now = Date.now();
    const big = 'x'.repeat(INLINE_BODY_BYTES + 500);
    const pdf = Buffer.from('%PDF-1.4 fake invoice');
    const mail: FakeMail[] = Array.from({ length: 1200 }, (_, i) => ({ id: `m${i}`, date: EMAIL_SYNC_FLOOR + 3600_000 + i * 60_000 }));
    mail[5] = { ...mail[5], text: big, html: `<p>${big}</p>` };
    mail[6] = { ...mail[6], attachments: [{ name: 'invoice.pdf', mime: 'application/pdf', bytes: pdf }, { name: 'huge.zip', mime: 'application/zip', bytes: Buffer.alloc(1), size: 30 * 1024 * 1024 }] };
    mail[7] = { ...mail[7], attachments: [{ name: 'same.pdf', mime: 'application/pdf', bytes: pdf }] };
    mail.push({ id: 'old', date: EMAIL_SYNC_FLOOR - DAY }, { id: 'spam', date: now - DAY, labels: ['SPAM'] }, { id: 'draft', date: now - DAY, labels: ['DRAFT'] });
    const gmail = new FakeGmail(mail);
    gmail.flaky.add('m10');
    const store = new MailStore(c, blobs, gmail);

    gmail.failListAfter = 2;
    await assert.rejects(new MailFetchService(accounts(), c, gmail, store).syncAccount(acc._id), /simulated crash/);
    let state = await c.sync.findOne({ _id: acc._id });
    assert.equal(state?.listing.pageToken, '1000', 'progress saved page by page');
    assert.equal(state?.lease, null);

    gmail.failListAfter = Infinity;
    const summary = await new MailFetchService(accounts(), c, gmail, store).syncAccount(acc._id);
    assert.ok(summary);
    state = await c.sync.findOne({ _id: acc._id });
    assert.equal(state?.listing.done, true);
    assert.equal(state?.historyId, '100', 'live sync starts from the history id taken before listing');
    assert.deepEqual(state?.failedIds, ['m10']);
    assert.equal(await c.messages.countDocuments({ userId: 'u1' }), 1199, 'all but the failing one; nothing older than the floor, no draft, no spam');
    assert.equal(await c.messages.countDocuments({ gmailId: { $in: ['old', 'spam', 'draft'] } }), 0);

    const bigDoc = (await c.messages.findOne({ gmailId: 'm5' }))!;
    assert.equal(bigDoc.text, null);
    assert.ok(bigDoc.textRef && bigDoc.htmlRef);
    assert.equal(bigDoc.textHead.length, 2000);
    assert.equal(await store.text(bigDoc), big);
    assert.match((await store.html(bigDoc))!, /<p>x+<\/p>/);
    const small = (await c.messages.findOne({ gmailId: 'm1' }))!;
    assert.equal(small.text, 'Hello m1');
    assert.equal(small.textRef, null);

    const withAtt = (await c.messages.findOne({ gmailId: 'm6' }))!;
    assert.equal(withAtt.attachments[0].status, 'stored');
    assert.equal(withAtt.attachments[1].status, 'too_large');
    assert.deepEqual(await store.attachmentBytes('u1', withAtt.attachments[0].storageKey!), pdf);
    const sameFile = (await c.messages.findOne({ gmailId: 'm7' }))!;
    assert.equal(sameFile.attachments[0].storageKey, withAtt.attachments[0].storageKey, 'one copy per user for identical files');

    // Next run: the failed message is retried, nothing is downloaded twice.
    gmail.flaky.clear();
    const gets = gmail.gets;
    await new MailFetchService(accounts(), c, gmail, store).syncAccount(acc._id);
    assert.equal(gmail.gets - gets, 1);
    assert.ok(await c.messages.findOne({ gmailId: 'm10' }));
  });

  test('live changes come from Gmail history; a forgotten history point is re-listed', async () => {
    const acc = await account('u2');
    const gmail = new FakeGmail([{ id: 'a', date: Date.now() - 3 * DAY }, { id: 'b', date: Date.now() - 2 * DAY }]);
    const store = new MailStore(c, blobs, gmail);
    const fetch = new MailFetchService(accounts(), c, gmail, store);
    await fetch.syncAccount(acc._id);
    assert.equal(await c.messages.countDocuments({ userId: 'u2' }), 2);

    gmail.mail.push({ id: 'c', date: Date.now() }, { id: 'd', date: Date.now(), labels: ['DRAFT'] });
    gmail.historyId = '150';
    gmail.history = [
      { messagesAdded: [{ message: { id: 'c', labelIds: ['INBOX'] } }, { message: { id: 'd', labelIds: ['DRAFT'] } }] },
      { messagesDeleted: [{ message: { id: 'a' } }] },
      { labelsAdded: [{ message: { id: 'b' }, labelIds: ['STARRED'] }] },
    ];
    await fetch.syncAccount(acc._id);
    assert.ok(await c.messages.findOne({ userId: 'u2', gmailId: 'c' }));
    assert.equal(await c.messages.findOne({ userId: 'u2', gmailId: 'd' }), null);
    assert.equal((await c.messages.findOne({ userId: 'u2', gmailId: 'a' }))?.deletedInGmail, true, 'kept, marked deleted in Gmail');
    assert.ok((await c.messages.findOne({ userId: 'u2', gmailId: 'b' }))?.labelIds.includes('STARRED'));
    assert.equal((await c.sync.findOne({ _id: acc._id }))?.historyId, '150');

    gmail.historyGone = true;
    gmail.mail.push({ id: 'e', date: Date.now() });
    await fetch.syncAccount(acc._id);
    assert.ok(await c.messages.findOne({ userId: 'u2', gmailId: 'e' }), 'the gap is listed again in the same run');
    const state = await c.sync.findOne({ _id: acc._id });
    assert.equal(state?.listing.done, true, 'the full listing is not started over');
    assert.equal(state?.historyId, '150', 'live sync goes on from the current history id');
    assert.ok(state?.liveAt);
  });

  test('new mail arrives while the history is still downloading', async () => {
    const acc = await account('u2b');
    const now = Date.now();
    const gmail = new FakeGmail(Array.from({ length: 600 }, (_, i) => ({ id: `h${i}`, date: now - (i + 1) * 60_000 })));
    gmail.getDelayMs = 2;
    const fetch = new MailFetchService(accounts(), c, gmail, new MailStore(c, blobs, gmail), { concurrency: 2, liveEveryMs: 50 });
    const run = fetch.syncAccount(acc._id);
    await new Promise((r) => setTimeout(r, 20));
    gmail.mail.push({ id: 'fresh', date: Date.now() });
    gmail.historyId = '200';
    gmail.history = [{ messagesAdded: [{ message: { id: 'fresh', labelIds: ['INBOX'] } }] }];
    await run;
    const fresh = (await c.messages.findOne({ userId: 'u2b', gmailId: 'fresh' }))!;
    const state = (await c.sync.findOne({ _id: acc._id }))!;
    assert.ok(fresh.createdAt < state.listing.finishedAt!, 'fetched before the history download finished');
    assert.ok(await c.messages.countDocuments({ userId: 'u2b', createdAt: { $gt: fresh.createdAt } }) > 0);
    assert.equal(await c.messages.countDocuments({ userId: 'u2b' }), 601);
    assert.equal(state.historyId, '200');
  });

  test('a page token Gmail no longer accepts lists again from the newest mail, downloading only what is missing', async () => {
    const acc = await account('u2c');
    const now = Date.now();
    const gmail = new FakeGmail(Array.from({ length: 1300 }, (_, i) => ({ id: `t${i}`, date: now - (i + 1) * 60_000 })));
    const store = new MailStore(c, blobs, gmail);
    gmail.failListAfter = 2;
    await assert.rejects(new MailFetchService(accounts(), c, gmail, store).syncAccount(acc._id), /simulated crash/);
    assert.equal((await c.sync.findOne({ _id: acc._id }))?.listing.pageToken, '1000');
    gmail.failListAfter = Infinity;
    gmail.expired.add('1000');
    const gets = gmail.gets;
    await new MailFetchService(accounts(), c, gmail, store).syncAccount(acc._id);
    const state = (await c.sync.findOne({ _id: acc._id }))!;
    assert.equal(state.listing.done, true);
    assert.equal(state.listing.listed, 1300);
    assert.equal(await c.messages.countDocuments({ userId: 'u2c' }), 1300);
    assert.equal(gmail.gets - gets, 300, 'only the mail not yet stored is downloaded');
  });

  test('a listing begun under an older floor starts again at the floor and skips what is stored', async () => {
    const acc = await account('u2h');
    const now = Date.now();
    const gmail = new FakeGmail([
      { id: 'new', date: now - DAY }, { id: 'kept', date: now - 2 * DAY }, { id: 'before-floor', date: EMAIL_SYNC_FLOOR - 30 * DAY },
    ]);
    const store = new MailStore(c, blobs, gmail);
    const oldFloor = `after:${Math.floor((EMAIL_SYNC_FLOOR - 365 * DAY) / 1000)}`;
    await c.sync.insertOne({
      _id: acc._id, userId: 'u2h', historyId: '100', startHistoryId: '100',
      listing: { query: oldFloor, pageToken: 'stale-from-old-query', done: false, listed: 5, estimatedTotal: 10, startedAt: new Date(), finishedAt: null },
      failedIds: [], lease: null, lastRunAt: null, lastError: null, createdAt: new Date(), updatedAt: new Date(),
    });
    await new MailFetchService(accounts(), c, gmail, store).syncAccount(acc._id);
    const state = (await c.sync.findOne({ _id: acc._id }))!;
    assert.equal(state.listing.query, `after:${Math.floor(EMAIL_SYNC_FLOOR / 1000) - 1}`);
    assert.equal(state.listing.done, true);
    assert.deepEqual((await c.messages.find({ userId: 'u2h' }).toArray()).map((m) => m.gmailId).sort(), ['kept', 'new']);
  });

  test('a scheduler pass keeps every mailbox current but downloads only a few histories at once', async () => {
    const users = ['u2d', 'u2e', 'u2f'];
    for (const u of users) await account(u);
    const done = await account('u2g');
    await c.sync.insertOne({
      _id: done._id, userId: 'u2g', historyId: '100', startHistoryId: '100',
      listing: { query: 'after:0', pageToken: null, done: true, listed: 0, estimatedTotal: 0, startedAt: new Date(), finishedAt: new Date(), version: 1 },
      failedIds: [], lease: null, lastRunAt: new Date(), lastError: null, createdAt: new Date(), updatedAt: new Date(),
    });
    const gmail = new FakeGmail([{ id: 'one', date: Date.now() - DAY }]);
    gmail.getDelayMs = 30;
    const fetch = new MailFetchService(accounts(), c, gmail, new MailStore(c, blobs, gmail), { backfills: 1 });
    // Only mailboxes of this test: the others in this database are already listed or leased by earlier tests.
    await accounts().updateMany({ userId: { $nin: [...users, 'u2g'] } }, { $set: { status: 'disconnected' } });
    await fetch.tick();
    const running = [...users, 'u2g'].map((u) => fetch.isRunning(mailboxId(u, `${u}@gmail.com`)));
    assert.equal(running.filter(Boolean).length, 2, 'one history download and the up-to-date mailbox');
    assert.equal(fetch.isRunning(done._id), true);
    const downloading = users.map((u) => mailboxId(u, `${u}@gmail.com`)).find((id) => fetch.isRunning(id))!;
    for (let i = 0; i < 50 && !(await fetch.backfilling()).includes(downloading); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok((await fetch.backfilling()).includes(downloading), 'reported as downloading, so the finance-only sync waits');
    await fetch.stop();
    await accounts().updateMany({}, { $set: { status: 'connected' } });
  });

  test('every mail is summarized and classified; finance mail is extracted with its attachments', async () => {
    const acc = await account('u3');
    const at = Date.parse('2026-12-04T10:00:00+05:30');
    const gmail = new FakeGmail([
      { id: 'inv', date: at, subject: 'Your invoice INV-77', text: 'Receipt from Railway. See attachment.', attachments: [{ name: 'bill.txt', mime: 'text/plain', bytes: Buffer.from('Invoice INV-77 Total ₹2,550.19') }] },
      { id: 'news', date: at - DAY, subject: 'Weekly news', text: 'Stories this week' },
      { id: 'unsure', date: at - 2 * DAY, subject: 'Maybe something', text: 'Hello' },
      { id: 'otp', date: at - 3 * DAY, subject: 'Your login code', text: 'Your OTP is 482913. Do not share it.' },
      { id: 'friend', date: at - 3 * DAY - 3600_000, subject: 'Riya tagged you', text: 'See the photo', labels: ['CATEGORY_SOCIAL'] },
    ]);
    await new MailFetchService(accounts(), c, gmail, new MailStore(c, blobs, gmail)).syncAccount(acc._id);
    const ai = new FakeAi();
    const store = new MailStore(c, blobs, gmail);
    const pipeline = new MailPipeline(c, store, ai, async () => [{ id: 'shopping', label: 'Shopping' }, { id: 'uncategorized', label: 'Other' }], 1000);

    // A temporary AI failure doesn't use up attempts.
    ai.failNext = new BrainerError('RATE_LIMIT', true);
    assert.equal(await pipeline.classifyOnce(), true);
    const waiting = await c.messages.findOne({ userId: 'u3', gmailId: 'inv' });
    assert.equal(waiting?.stage, 'stored');
    assert.equal(waiting?.attempts, 0);
    await c.messages.updateMany({ userId: 'u3' }, { $set: { claimUntil: null } });

    while (await c.messages.countDocuments({ userId: 'u3', stage: 'stored' })) await pipeline.classifyOnce();
    assert.equal(ai.classifyCalls.at(-1)!.length, 3, 'one batch; the OTP and social mail never reach the AI');
    const otp = (await c.messages.findOne({ userId: 'u3', gmailId: 'otp' }))!;
    assert.deepEqual([otp.stage, otp.mailType, otp.isFinance, otp.claimToken], ['done', 'otp_security', false, null]);
    assert.equal((await c.messages.findOne({ userId: 'u3', gmailId: 'friend' }))?.mailType, 'social');
    const news = (await c.messages.findOne({ userId: 'u3', gmailId: 'news' }))!;
    assert.equal(news.stage, 'done');
    assert.equal(news.summary, null, 'only finance mail gets an AI summary');
    assert.equal(news.categoryId, 'uncategorized', 'unknown category ids are not stored');
    assert.equal((await c.messages.findOne({ userId: 'u3', gmailId: 'unsure' }))?.stage, 'classified', 'low confidence is still extracted');

    while (await c.messages.countDocuments({ userId: 'u3', stage: 'classified' })) await pipeline.extractOnce();
    const inv = (await c.messages.findOne({ userId: 'u3', gmailId: 'inv' }))!;
    assert.equal(inv.stage, 'extracted');
    assert.equal(inv.extract?.amountPaise, 255019);
    assert.equal(inv.extract?.amountGrounded, true);
    assert.equal(inv.extract?.txnDate, '2026-12-04');
    assert.deepEqual(inv.extract?.attachmentsRead, ['bill.txt']);
    assert.equal(inv.summary, inv.extract?.summary, 'the extraction writes the summary');

    // Statement row → bill, by amount, date and text.
    const search = new MailSearch(c);
    const [hit] = await search.findBills('u3', { amountPaise: 255019, date: '2026-12-05', text: 'UPI/RAILWAY/railway@okaxis' });
    assert.equal(hit.message.gmailId, 'inv');
    assert.equal(hit.amountMatch, 'exact');
    assert.equal(hit.dayOffset, 1);
    assert.equal((await search.findBills('u3', { amountPaise: 255019, date: '2026-11-01' })).length, 0, 'outside the date window');
    assert.equal((await search.findBills('u1', { amountPaise: 255019, date: '2026-12-05' })).length, 0, "another user's bills are never found");
  });

  test('finance mail becomes a transaction or links to the one already there, including locked PDFs and scans', async () => {
    const acc = await account('u5');
    const transactions = new TransactionsService(await financeCollections(db));
    const txns = db.collection<TransactionDoc>('transactions');
    const at = Date.parse('2026-12-04T10:00:00+05:30');
    const tx = (over: Partial<NewTransaction>): NewTransaction => ({
      source: 'sms', sourceRef: 'dev:1', direction: 'debit', amountPaise: 200000, currency: 'INR', occurredAt: new Date(at - DAY), institution: 'HDFC',
      accountKind: 'bank', accountLast4: '1234', channel: 'upi', counterparty: null, reference: null, balancePaise: null, categoryId: 'uncategorized',
      categorySource: 'rule', status: 'confirmed', note: null, ...over,
    });
    // An SMS reported the ₹2,000 debit a day before its receipt mail; the old Gmail sync already read the alert mail.
    const sms = await transactions.insert('u5', tx({}), { checkDuplicates: false });
    const old = await transactions.insert('u5', tx({ source: 'email', sourceRef: `${acc._id}:alert`, amountPaise: 75000, occurredAt: new Date(at) }), { checkDuplicates: false });
    const receiptPdf = buildPdf('BT /F1 10 Tf 10 250 Td (Receipt Total Rs 2,000.00 paid by UPI to Shop for household items) Tj ET');
    const lockedPdf = buildPdf('BT /F1 10 Tf 10 250 Td (Total Rs 3,100.00 health premium invoice INV-5 paid to Insurer) Tj ET', 'secret1');
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20_000, 7)]);
    const gmail = new FakeGmail([
      { id: 'rcpt', date: at, subject: 'Payment receipt', text: 'Receipt from Shop. Total ₹2,000.00', attachments: [{ name: 'receipt.pdf', mime: 'application/pdf', bytes: receiptPdf }] },
      { id: 'new', date: at, subject: 'Your invoice', text: 'Invoice from Cloud. Total ₹1,180.00' },
      { id: 'alert', date: at, subject: 'Account debited', text: 'Rs 750 debited. Total ₹750.00' },
      { id: 'due', date: at, subject: 'Your bill is due', text: 'Bill from Power. Total ₹900.00' },
      { id: 'locked', date: at, subject: 'Policy invoice', text: 'See the attached invoice.', attachments: [{ name: 'policy.pdf', mime: 'application/pdf', bytes: lockedPdf }] },
      { id: 'scan', date: at, subject: 'Receipt scan', text: 'Receipt attached', attachments: [{ name: 'scan.jpg', mime: 'image/jpeg', bytes: jpeg }, { name: 'logo.png', mime: 'image/png', bytes: Buffer.alloc(500) }] },
    ]);
    const store = new MailStore(c, blobs, gmail);
    await new MailFetchService(accounts(), c, gmail, store).syncAccount(acc._id);
    await c.messages.updateMany({ userId: { $ne: 'u5' }, stage: { $in: ['stored', 'classified'] } }, { $set: { stage: 'done' } });
    const poster = new MailPoster(c, { transactions, transactionDocs: txns });
    const ai = new FakeAi();
    const categories = async () => [{ id: 'shopping', label: 'Shopping' }, { id: 'uncategorized', label: 'Other' }];
    const pipeline = new MailPipeline(c, store, ai, categories, 1000, async () => ['secret1'], async (doc) => { await poster.post(doc); });
    while (await pipeline.classifyOnce()) { /* drain */ }
    while (await pipeline.extractOnce()) { /* drain */ }
    const get = async (id: string) => (await c.messages.findOne({ userId: 'u5', gmailId: id }))!;

    const rcpt = await get('rcpt');
    assert.equal(rcpt.posting?.transaction, 'linked', 'the receipt joins the SMS debit');
    assert.equal(rcpt.posting?.transactionId, sms.doc._id);
    assert.equal((await get('alert')).posting?.transactionId, old.doc._id, 'the alert the old sync read is not added twice');
    const created = await get('new');
    assert.equal(created.posting?.transaction, 'created');
    const newTxn = (await txns.findOne({ _id: created.posting!.transactionId! }))!;
    assert.equal(newTxn.amountPaise, 118000);
    assert.deepEqual([newTxn.status, newTxn.confirmedBy], ['confirmed', 'auto']);
    assert.equal(newTxn.source, 'email');
    assert.equal(newTxn.sourceRef, `${acc._id}:${created.gmailId}`);
    const due = await get('due');
    assert.equal(due.posting?.transaction, 'none');
    assert.match(due.posting!.note!, /No money moved/);

    const locked = await get('locked');
    assert.deepEqual(locked.extract?.attachmentsRead, ['policy.pdf'], 'opened with the saved password');
    assert.equal(locked.extract?.amountPaise, 310000);
    assert.equal(locked.posting?.transaction, 'created');
    const noPasswords = new MailPipeline(c, store, ai, categories, 1000);
    assert.deepEqual((await noPasswords.sourceText(locked)).locked, ['policy.pdf']);

    // The matching index opens it with the same password; without one the mail is marked and retried when a password is saved (B8).
    const shut = await new MailMatchIndexer(c, store).keys(locked);
    assert.equal(shut.locked, true);
    assert.ok(!shut.attachmentAmounts.length);
    const index = new MailMatchIndexer(c, store, async () => ['secret1']);
    await c.messages.updateOne({ _id: locked._id }, { $set: { match: shut } });
    assert.equal(await index.retryLocked('someone-else'), 0);
    assert.equal(await index.retryLocked('u5'), 1);
    assert.equal((await get('locked')).match?.v, 0, 'queued for indexing');
    const open = await index.keys(await get('locked'));
    assert.equal(open.locked, false);
    assert.deepEqual(open.attachmentAmounts.map((a) => a.amounts), [[310000]]);

    const scan = await get('scan');
    assert.equal(ai.imageCalls.length, 1, 'the scan went to the vision model');
    assert.equal(ai.imageCalls[0].length, 1, 'the logo did not');
    assert.match(ai.imageCalls[0][0], /^data:image\/jpeg;base64,/);
    assert.equal(scan.extract?.fromImages, true);
    assert.equal(scan.posting?.transaction, 'created');
    assert.equal(await txns.countDocuments({ userId: 'u5', deletedAt: null }), 5, 'sms + old alert + invoice + locked policy + scan');

    assert.deepEqual(rcpt.posting?.billIds, []);
    await poster.post(await get('rcpt'));
    assert.equal(await txns.countDocuments({ userId: 'u5', deletedAt: null }), 5);
    await poster.undo(await get('new'));
    assert.ok((await txns.findOne({ _id: newTxn._id }))?.deletedAt);
  });

  test('why a mail is not added as a transaction', () => {
    const e = toMailExtract({
      title: 'x', direction: 'debit', amount: 10, currency: 'INR', amountText: '10.00', txnDate: '2026-12-01', merchant: null, invoiceNo: null,
      reference: null, accountLast4: null, upiVpa: null, gstAmount: null, summary: '', itrSectionHint: null, moneyMoved: true,
    }, new Date(), 'Total 10.00', []);
    assert.equal(transactionSkipReason({ extract: e, mailType: 'receipt' }), null);
    assert.match(transactionSkipReason({ extract: e, mailType: 'statement' })!, /statement lists multiple payments/);
    assert.match(transactionSkipReason({ extract: { ...e, amountGrounded: false }, mailType: 'receipt' })!, /not written/);
    assert.equal(transactionSkipReason({ extract: { ...e, amountGrounded: false, fromImages: true }, mailType: 'receipt' }), null);
    assert.match(transactionSkipReason({ extract: e, mailType: 'newsletter' })!, /Not a payment/);
  });

  test('the daily AI limit pauses classification for that user only', async () => {
    const acc = await account('u4');
    const gmail = new FakeGmail([{ id: 'x1', date: Date.now() - DAY }, { id: 'x2', date: Date.now() - DAY }]);
    await new MailFetchService(accounts(), c, gmail, new MailStore(c, blobs, gmail)).syncAccount(acc._id);
    await c.messages.updateOne({ userId: 'u4', gmailId: 'x1' }, { $set: { stage: 'done', classifiedAt: new Date() } });
    await c.messages.updateMany({ userId: { $ne: 'u4' }, stage: 'stored' }, { $set: { stage: 'done' } });
    const ai = new FakeAi();
    const pipeline = new MailPipeline(c, new MailStore(c, blobs, gmail), ai, async () => [{ id: 'uncategorized', label: 'Other' }], 1);
    assert.equal(await pipeline.classifyOnce(), false);
    assert.equal(ai.classifyCalls.length, 0);
  });

  test('a daily AI limit of 0 means no limit', async () => {
    const acc = await account('unlimited');
    const gmail = new FakeGmail([{ id: 'y1', date: Date.now() - DAY }, { id: 'y2', date: Date.now() - DAY }]);
    await new MailFetchService(accounts(), c, gmail, new MailStore(c, blobs, gmail)).syncAccount(acc._id);
    await c.messages.updateOne({ userId: 'unlimited', gmailId: 'y1' }, { $set: { stage: 'done', classifiedAt: new Date() } });
    await c.messages.updateMany({ userId: { $ne: 'unlimited' }, stage: 'stored' }, { $set: { stage: 'done' } });
    const ai = new FakeAi();
    const pipeline = new MailPipeline(c, new MailStore(c, blobs, gmail), ai, async () => [{ id: 'uncategorized', label: 'Other' }], 0);
    assert.equal(await pipeline.classifyOnce(), true);
    assert.equal(ai.classifyCalls.length, 1);
  });

  test('failed mail gets three more rounds of attempts, at least 30 minutes after it failed', async () => {
    const acc = await account('retry');
    const gmail = new FakeGmail([{ id: 'old' }, { id: 'fresh' }, { id: 'spent' }].map((m, k) => ({ ...m, date: Date.now() - (k + 1) * DAY })));
    await new MailFetchService(accounts(), c, gmail, new MailStore(c, blobs, gmail)).syncAccount(acc._id);
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    const failed = { stage: 'classified' as const, attempts: MAX_ATTEMPTS, error: 'INVALID_OUTPUT' };
    await c.messages.updateOne({ userId: 'retry', gmailId: 'old' }, { $set: { ...failed, updatedAt: hourAgo } });
    await c.messages.updateOne({ userId: 'retry', gmailId: 'fresh' }, { $set: { ...failed, updatedAt: new Date() } });
    await c.messages.updateOne({ userId: 'retry', gmailId: 'spent' }, { $set: { ...failed, updatedAt: hourAgo, failedRetries: 3 } });
    const pipeline = new MailPipeline(c, new MailStore(c, blobs, gmail), new FakeAi(), async () => [], 0);

    assert.equal(await pipeline.retryFailed(), 1);
    const get = async (gmailId: string) => (await c.messages.findOne({ userId: 'retry', gmailId }))!;
    const old = await get('old');
    assert.deepEqual([old.attempts, old.error, old.failedRetries, old.stage], [0, null, 1, 'classified']);
    assert.equal((await get('fresh')).attempts, MAX_ATTEMPTS, 'failed just now: waits');
    assert.equal((await get('spent')).attempts, MAX_ATTEMPTS, 'after three rounds it stays failed');

    // Fails again: the next round waits another 30 minutes, then the counter goes on.
    await c.messages.updateOne({ _id: old._id }, { $set: { ...failed, updatedAt: hourAgo } });
    assert.equal(await pipeline.retryFailed(), 1);
    assert.equal((await get('old')).failedRetries, 2);
  });

  test('the AI retry also picks up mail whose last attempt ended with a server stop, not mail being read now', async () => {
    const acc = await account('stuck');
    const gmail = new FakeGmail(['a', 'b'].map((id) => ({ id, date: Date.now() - DAY })));
    const store = new MailStore(c, blobs, gmail);
    await new MailFetchService(accounts(), c, gmail, store).syncAccount(acc._id);
    const old = { stage: 'classified' as const, attempts: MAX_ATTEMPTS, error: null, claimToken: 't', updatedAt: new Date(Date.now() - 3_600_000) };
    await c.messages.updateOne({ userId: 'stuck', gmailId: 'a' }, { $set: { ...old, claimUntil: new Date(Date.now() - 1000) } });
    await c.messages.updateOne({ userId: 'stuck', gmailId: 'b' }, { $set: { ...old, claimUntil: new Date(Date.now() + 60_000) } });
    assert.equal(await new MailPipeline(c, store, new FakeAi(), async () => [], 0).retryFailed(), 1);
    assert.equal((await c.messages.findOne({ userId: 'stuck', gmailId: 'a' }))?.attempts, 0);
    assert.equal((await c.messages.findOne({ userId: 'stuck', gmailId: 'b' }))?.attempts, MAX_ATTEMPTS);
  });

  /** One mailbox with one mail, its first download done. */
  const retrySetup = async (userId: string, mail: Partial<FakeMail>, failing: Record<string, () => Promise<Buffer>>, blobStore = blobs) => {
    const acc = await account(userId);
    const gmail = new FakeGmail([{ id: 'x', date: Date.now() - DAY, ...mail }]);
    for (const [name, answer] of Object.entries(failing)) gmail.onAttachment.set(name, answer);
    const store = new MailStore(c, blobStore, gmail);
    const fetch = new MailFetchService(accounts(), c, gmail, store);
    const get = async () => (await c.messages.findOne({ userId, gmailId: 'x' }))!;
    const due = () => c.messages.updateOne({ userId, gmailId: 'x' }, { $set: { attachmentRetryAt: new Date(0) } });
    return { acc, gmail, store, fetch, get, due, sync: () => fetch.syncAccount(acc._id) };
  };
  const down = async (): Promise<Buffer> => { throw new GmailApiError(500, 'backend error'); };
  const txt = (name: string, text: string) => ({ name, mime: 'text/plain', bytes: Buffer.from(text) });

  test('a failed attachment is downloaded again, the AI reads the mail again, and its one transaction is corrected', async () => {
    const s = await retrySetup('att1', { subject: 'Your invoice INV-9', text: 'Receipt from Railway. Total Rs 10.00', attachments: [txt('bill.txt', 'Invoice INV-9 Total ₹2,550.19')] }, { 'bill.txt': down });
    await s.sync();
    let m = await s.get();
    assert.equal(m.attachments[0].status, 'failed');
    assert.equal(m.attachmentTries, 1, 'tried again in the same run');
    const fin = await financeCollections(db);
    const poster = new MailPoster(c, { transactions: new TransactionsService(fin), transactionDocs: fin.transactions });
    const ai = new FakeAi();
    const pipeline = new MailPipeline(c, s.store, ai, async () => [{ id: 'shopping', label: 'Shopping' }], 0);
    const read = async () => { await pipeline.classifyOnce('att1'); await pipeline.extractOnce('att1'); await c.messages.updateOne({ userId: 'att1' }, { $set: { postClaimUntil: null } }); while (await poster.postOnce()); };
    await read();
    m = await s.get();
    assert.equal(m.stage, 'extracted');
    await new MailMatchIndexer(c, s.store).indexOnce();
    const before = await fin.transactions.find({ userId: 'att1' }).toArray();
    assert.deepEqual(before.map((t) => t.amountPaise), [1000]);

    s.gmail.onAttachment.clear();
    await s.due();
    await s.sync();
    m = await s.get();
    assert.equal(m.attachments[0].status, 'stored');
    assert.equal(m.stage, 'classified', 'read again, not sorted again');
    assert.deepEqual([m.attachmentTries, m.attachmentRetryAt, m.match], [undefined, undefined, undefined]);
    await read();
    assert.match(ai.texts.at(-1)!, /2,550\.19/, 'the file reached the AI');
    assert.equal(ai.classifyCalls.length, 1);
    assert.equal(await fin.transactions.countDocuments({ userId: 'att1' }), 1, 'no second transaction');
  });

  test('attachments that failed before the retry existed are picked up; tries slow down to once a day and never stop', async () => {
    const s = await retrySetup('att2', { attachments: [txt('a.txt', 'hello')] }, { 'a.txt': down });
    await s.sync();
    await c.messages.updateOne({ userId: 'att2' }, { $unset: { attachmentTries: '', attachmentRetryAt: '' } });
    const updatedAt = (await s.get()).updatedAt;
    for (let n = 1; n <= 6; n++) {
      const at = Date.now();
      await s.sync();
      const m = await s.get();
      assert.equal(m.attachmentTries, n);
      assert.ok(Math.abs(m.attachmentRetryAt!.getTime() - at - attachmentWaitMs(n)) < 10_000);
      assert.deepEqual(m.updatedAt, updatedAt, 'the AI retry clock is not touched');
      const gets = s.gmail.gets;
      await s.sync();
      assert.equal(s.gmail.gets, gets, 'not due: no Gmail call');
      await s.due();
    }
    assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => attachmentWaitMs(n) / 60_000), [5, 20, 80, 320, 1440, 1440]);
    s.gmail.onAttachment.clear();
    await s.sync();
    assert.equal((await s.get()).attachments[0].status, 'stored');
  });

  test('an attachment that can never arrive ends cleanly; an empty download is a failure', async () => {
    const s = await retrySetup('att3', { attachments: [txt('a.txt', 'one'), txt('b.txt', 'two')] }, { 'a.txt': down, 'b.txt': async () => Buffer.alloc(0) });
    await s.sync();
    assert.deepEqual((await s.get()).attachments.map((a) => a.status), ['failed', 'failed']);
    s.gmail.mail[0].attachments = [{ ...txt('a.txt', 'one'), size: 30 * 1024 * 1024 }];
    await s.due();
    await s.sync();
    assert.deepEqual((await s.get()).attachments.map((a) => a.status), ['too_large', 'gone']);

    const gone = await retrySetup('att3b', { attachments: [txt('a.txt', 'one')] }, { 'a.txt': down });
    await gone.sync();
    gone.gmail.mail = [];
    await gone.due();
    await gone.sync();
    assert.equal((await gone.get()).attachments[0].status, 'gone');
    const gets = gone.gmail.gets;
    await gone.sync();
    assert.equal(gone.gmail.gets, gets);
  });

  test('rate limits, storage trouble and revoked access use up no try', async () => {
    const limited = await retrySetup('att4', { attachments: [txt('a.txt', 'one')] }, { 'a.txt': async () => { throw new GmailApiError(429, 'slow down'); } });
    await limited.sync();
    assert.equal((await limited.get()).attachmentTries, 0);
    assert.ok((await limited.get()).attachmentRetryAt! > new Date());

    let broken = true;
    const flakyBlobs: BlobStore = { kind: 'local', get: (u, k) => blobs.get(u, k), delete: (u, k) => blobs.delete(u, k), put: async (...a) => { if (broken) throw new Error('R2 down'); return blobs.put(...a); } };
    const storage = await retrySetup('att4b', { attachments: [txt('a.txt', 'storage case')] }, {}, flakyBlobs);
    await storage.sync();
    assert.equal((await storage.get()).attachmentTries, 0);
    broken = false;
    await storage.due();
    await storage.sync();
    assert.equal((await storage.get()).attachments[0].status, 'stored');

    const revoked = async (): Promise<Buffer> => { throw new GmailAuthError('revoked'); };
    const auth = await retrySetup('att4c', { attachments: [txt('a.txt', 'one')] }, { 'a.txt': revoked });
    await assert.rejects(auth.sync(), GmailAuthError);
    assert.equal(await c.messages.countDocuments({ userId: 'att4c' }), 0, 'not saved without its file');
    auth.gmail.onAttachment.clear();
    await auth.sync();
    assert.equal((await auth.get()).attachments[0].status, 'stored');
  });

  test('a recovered file the AI would not read, or a mail it is reading now, causes no extra AI work', async () => {
    const files = [1, 2, 3].map((n) => txt(`${n}.txt`, `file ${n}`));
    const s = await retrySetup('att5', { attachments: [...files, txt('4.txt', 'fourth'), { name: 'x.zip', mime: 'application/zip', bytes: Buffer.from('zip') }] }, { '4.txt': down, 'x.zip': down });
    await s.sync();
    await c.messages.updateOne({ userId: 'att5' }, { $set: { stage: 'extracted', claimToken: 't', claimUntil: new Date(Date.now() + 60_000) } });
    s.gmail.onAttachment.clear();
    await s.due();
    const gets = s.gmail.gets;
    await s.sync();
    assert.equal(s.gmail.gets, gets, 'being read: left alone');
    await c.messages.updateOne({ userId: 'att5' }, { $set: { claimToken: null, claimUntil: null } });
    await s.sync();
    assert.ok((await s.get()).attachments.every((a) => a.status === 'stored'));
    assert.equal((await s.get()).stage, 'extracted');

    const no = await retrySetup('att5b', { attachments: [txt('a.txt', 'Total ₹5')] }, { 'a.txt': down });
    await no.sync();
    await c.messages.updateOne({ userId: 'att5b' }, { $set: { stage: 'extracted', userCorrected: true, isFinance: false } });
    no.gmail.onAttachment.clear();
    await no.due();
    await no.sync();
    assert.equal((await no.get()).attachments[0].status, 'stored');
    assert.equal((await no.get()).stage, 'extracted', 'the user said it is not financial');
    assert.match(transactionSkipReason(await no.get())!, /not financial/);
  });

  test('a mail deleted while its attachment downloads stays deleted and leaves no file, except one another mail uses', async () => {
    for (const shared of [false, true]) {
      const userId = shared ? 'att6s' : 'att6';
      const s = await retrySetup(userId, { attachments: [txt('a.txt', 'secret bill')] }, { 'a.txt': down });
      if (shared) s.gmail.mail.push({ id: 'y', date: Date.now() - DAY, attachments: [txt('copy.txt', 'secret bill')] });
      await s.sync();
      await s.due();
      s.gmail.onAttachment.set('a.txt', async () => {
        await s.store.purge(userId, [await s.get()], { tombstone: true });
        return Buffer.from('secret bill');
      });
      await s.sync();
      assert.equal(await c.messages.countDocuments({ userId, gmailId: 'x' }), 0);
      const key = `mail/att/${createHash('sha256').update('secret bill').digest('hex')}`;
      if (shared) assert.equal((await blobs.get(userId, key)).toString(), 'secret bill');
      else await assert.rejects(blobs.get(userId, key));
    }
  });

  test('bill keys computed before an attachment arrived do not replace the reset', async () => {
    const s = await retrySetup('att7', { text: 'hello' }, {});
    await s.sync();
    await c.messages.updateMany({ userId: { $ne: 'att7' }, match: { $exists: false } }, { $set: { match: { v: 999 } as never } });
    const slow = { text: async () => { await c.messages.updateOne({ userId: 'att7' }, { $set: { updatedAt: new Date(Date.now() + 1000) } }); return 'hello'; }, html: async () => null } as unknown as MailStore;
    await new MailMatchIndexer(c, slow).indexOnce();
    assert.equal((await s.get()).match, undefined);
    await new MailMatchIndexer(c, s.store).indexOnce();
    assert.ok((await s.get()).match);
  });

  test('no failed id is ever dropped; a long list is retried a page at a time behind new mail', async () => {
    const acc = await account('ids');
    const gmail = new FakeGmail([{ id: 'n0', date: Date.now() - DAY }]);
    const fetch = new MailFetchService(accounts(), c, gmail, new MailStore(c, blobs, gmail));
    await fetch.syncAccount(acc._id);
    await c.sync.updateOne({ _id: acc._id }, { $set: { failedIds: Array.from({ length: 5600 }, (_, i) => `gone${i}`) } });
    gmail.mail.push({ id: 'n1', date: Date.now() });
    gmail.historyId = '101';
    gmail.history = [{ messagesAdded: [{ message: { id: 'n1', labelIds: ['INBOX'] } }] }];
    await fetch.syncAccount(acc._id);
    const ids = (await c.sync.findOne({ _id: acc._id }))!.failedIds;
    assert.equal(ids.length, 5100, 'one page done, none of the rest lost');
    assert.ok(await c.messages.findOne({ userId: 'ids', gmailId: 'n1' }));
  });

  test('mail moved out of Spam is downloaded, and an old finished listing is done once more', async () => {
    const acc = await account('spam');
    const gmail = new FakeGmail([{ id: 's', date: Date.now() - DAY, labels: ['SPAM'] }, { id: 'k', date: Date.now() - DAY }]);
    const fetch = new MailFetchService(accounts(), c, gmail, new MailStore(c, blobs, gmail));
    await fetch.syncAccount(acc._id);
    assert.equal(await c.messages.countDocuments({ userId: 'spam' }), 1);
    gmail.mail[0].labels = ['INBOX'];
    gmail.historyId = '101';
    gmail.history = [{ labelsRemoved: [{ message: { id: 's' }, labelIds: ['SPAM'] }] }];
    await fetch.syncAccount(acc._id);
    assert.ok(await c.messages.findOne({ userId: 'spam', gmailId: 's' }));

    gmail.mail.push({ id: 'missed', date: Date.now() - DAY });
    await c.sync.updateOne({ _id: acc._id }, { $unset: { 'listing.version': '' } });
    const gets = gmail.gets;
    await fetch.syncAccount(acc._id);
    assert.ok(await c.messages.findOne({ userId: 'spam', gmailId: 'missed' }));
    assert.equal(gmail.gets - gets, 1, 'only the missing mail is downloaded');
    const lists = gmail.listCalls;
    await fetch.syncAccount(acc._id);
    assert.equal(gmail.listCalls, lists, 'not repeated');
    const state = (await c.sync.findOne({ _id: acc._id })) as MailSyncState;
    assert.deepEqual([state.listing.done, state.listing.version], [true, 1]);
  });
});

describe('Mail API', { skip: !uri && 'set FINOBIX_TEST_MONGODB_URI to run' }, () => {
  let database: Database;
  let finobix: FinobixApp;
  let base: string;
  let close: () => Promise<void>;
  let dir: string;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'finobix-mail-api-'));
    const env = { MONGODB_URI: uri, MONGODB_DATABASE: `finobix_mail_api_${Date.now()}`, LOCAL_STORAGE_DIR: dir, MAIL_PIPELINE_ENABLED: 'true', ITR_ENABLED: 'true' };
    const config = loadConfig(env);
    database = await connectDatabase(config.mongoUri, config.mongoDatabase);
    await database.db.createCollection('itr_bills');
    const { brainer, close: closeBrainer } = await createBrainer({ BRAINER_MODE: 'memory' });
    finobix = await createApp({ config, env, database, brainer, blobs: createBlobStore(env, { production: false, localDir: dir }), mailAi: new FakeAi() });
    const server = finobix.app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = async () => {
      server.close();
      await finobix.close();
      await closeBrainer();
      await database.db.dropDatabase();
      await database.close();
      await rm(dir, { recursive: true, force: true });
    };
  });
  after(async () => close?.());

  async function call(method: string, path: string, token?: string, body?: unknown) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, json: type.includes('json') ? await res.json() : undefined, bytes: type.includes('json') ? undefined : Buffer.from(await res.arrayBuffer()) };
  }
  async function register(email: string) {
    const res = await call('POST', '/v1/auth/register', undefined, { email, password: 'correct horse battery' });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    return { token: res.json.data.accessToken as string, userId: res.json.data.user.id as string };
  }

  test('retired ITR routes stay closed with the old deployment flag set', async () => {
    const { token, userId } = await register('retired-itr@example.com');
    const queued = { _id: 'old-upload', userId, status: 'queued', createdAt: 0, updatedAt: 0 };
    const documents = database.db.collection<typeof queued>('itr_documents');
    await documents.insertOne(queued);

    assert.equal((await call('POST', '/v1/itr/documents', token)).status, 404);
    assert.equal((await call('GET', '/v1/itr/scan/status', token)).status, 404);
    const exported = await call('GET', '/v1/me/export', token);
    assert.equal(exported.json.data.itrDocuments[0].id, queued._id);
    assert.equal((await call('DELETE', '/v1/me', token, { password: 'correct horse battery' })).status, 204);
    assert.equal(await documents.countDocuments({ userId }), 0);
  });

  test('collections the app writes lazily exist from the start', async () => {
    const names = (await database.db.listCollections({}, { nameOnly: true }).toArray()).map((x) => x.name);
    for (const n of ['ai_rate', 'ai_settings', 'mail_messages', 'mail_sync', 'mail_tombstones']) assert.ok(names.includes(n), n);
  });

  test('password-protected PDFs: listed with their mail and hint, one password opens all it fits, per user', async () => {
    const me = await register('locked-pdfs@example.com');
    const other = await register('locked-pdfs-other@example.com');
    const mail = finobix.mail!;
    const acc: EmailAccount = {
      _id: mailboxId(me.userId, 'locked@gmail.com'), userId: me.userId, email: 'locked@gmail.com', status: 'connected', syncStatus: 'idle',
      credentials: { iv: '', tag: '', ciphertext: '' }, createdAt: 0, updatedAt: 0,
    };
    await finobix.email.accounts.insertOne(acc);
    const at = Date.parse('2026-12-04T10:00:00+05:30');
    const pdf = (password?: string) => buildPdf(`BT /F1 10 Tf 10 250 Td (Total Rs 3,100.00 health premium invoice paid to Insurer ${password ?? 'open'}) Tj ET`, password);
    const file = (name: string, password?: string) => [{ name, mime: 'application/pdf', bytes: pdf(password) }];
    const gmail = new FakeGmail([
      { id: 'p1', date: at, subject: 'Statement Nov', text: 'Hello.\n\nThe PDF password is your PAN in capitals. Example: ABCDE1234F.\n\nThanks.', attachments: file('nov.pdf', 'PAN1') },
      { id: 'p2', date: at - DAY, subject: 'Statement Oct', text: 'Never share your password.', attachments: file('oct.pdf', 'PAN1') },
      { id: 'p3', date: at - 2 * DAY, subject: 'Policy', text: 'Attached.', attachments: file('policy.pdf', 'DOB1') },
      { id: 'p4', date: at - 3 * DAY, subject: 'Open bill', text: 'Attached.', attachments: file('bill.pdf') },
    ]);
    await new MailFetchService(finobix.email.accounts, mail.collections, gmail, new MailStore(mail.collections, createBlobStore({}, { production: false, localDir: dir }), gmail)).syncAccount(acc._id);
    const list = async (token = me.token) => (await call('GET', '/v1/mail/protected-pdfs', token)).json.data;
    assert.equal((await list()).checking, 4);
    while (await mail.matchIndex.indexOnce()) { /* drain */ }
    const before = await list();
    assert.equal(before.checking, 0);
    assert.deepEqual(before.items.map((i: { filename: string; locked: boolean }) => [i.filename, i.locked]), [['nov.pdf', true], ['oct.pdf', true], ['policy.pdf', true]]);
    assert.equal(before.items[0].passwordHint, 'The PDF password is your PAN in capitals. Example: ABCDE1234F.');
    assert.equal(before.items[1].passwordHint, null, 'a security warning is not a hint');
    assert.deepEqual((await list(other.token)).items, []);

    const path = `/v1/mail/messages/${before.items[0].messageId}/attachments/${before.items[0].attachmentId}/unlock`;
    assert.equal((await call('POST', path, other.token, { password: 'PAN1' })).status, 404);
    assert.equal((await call('POST', path, me.token, { password: 'wrong' })).status, 422);
    const saved = database.db.collection('mail_pdf_passwords');
    assert.equal(await saved.countDocuments({ userId: me.userId }), 0, 'a wrong password is not saved');
    const done = await call('POST', path, me.token, { password: 'PAN1' });
    assert.equal(done.json.data.opened, 2);
    assert.ok(!JSON.stringify(await saved.findOne({ userId: me.userId })).includes('PAN1'), 'encrypted');
    const states = async () => (await list()).items.map((i: { filename: string; locked: boolean }) => [i.filename, i.locked]);
    const expected = [['policy.pdf', true], ['nov.pdf', false], ['oct.pdf', false]];
    assert.deepEqual(await states(), expected);
    while (await mail.matchIndex.indexOnce()) { /* drain */ }
    assert.deepEqual(await states(), expected, 'the saved password opens them again when indexed');
    assert.equal((await call('POST', path, me.token, { password: 'PAN1' })).status, 409);

    assert.equal((await call('DELETE', '/v1/me', me.token, { password: 'correct horse battery' })).status, 204);
    assert.equal(await saved.countDocuments({ userId: me.userId }), 0);
  });

  test('stats, list, detail, attachment, search and deleting non-financial mail, per user', async () => {
    const me = await register('mail-me@example.com');
    const other = await register('mail-other@example.com');
    const acc: EmailAccount = {
      _id: mailboxId(me.userId, 'me@gmail.com'), userId: me.userId, email: 'me@gmail.com', status: 'connected', syncStatus: 'idle',
      credentials: { iv: '', tag: '', ciphertext: '' }, createdAt: 0, updatedAt: 0,
    };
    await finobix.email.accounts.insertOne(acc);
    const at = Date.parse('2026-12-04T10:00:00+05:30');
    const gmail = new FakeGmail([
      { id: 'inv', date: at, subject: 'Your invoice INV-9', text: 'Receipt from Anthropic. Total ₹1,000.00', attachments: [{ name: 'inv.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF fake') }] },
      { id: 'n1', date: at - DAY, subject: 'Newsletter one', text: 'news' },
      { id: 'n2', date: at - 2 * DAY, subject: 'Newsletter two', text: 'news', attachments: [{ name: 'inv.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF fake') }] },
    ]);
    const mail = finobix.mail!;
    await new MailFetchService(finobix.email.accounts, mail.collections, gmail, new MailStore(mail.collections, createBlobStore({}, { production: false, localDir: dir }), gmail)).syncAccount(acc._id);
    while (await mail.pipeline.classifyOnce()) { /* drain */ }
    while (await mail.pipeline.extractOnce()) { /* drain */ }

    const stats = await call('GET', '/v1/mail/stats', me.token);
    assert.equal(stats.status, 200);
    const box = stats.json.data.mailboxes[0];
    assert.equal(box.email, 'me@gmail.com');
    assert.equal(box.listing.done, true);
    assert.equal(box.stored, 3);
    assert.equal(box.finance, 1);
    assert.equal(box.extracted, 1);
    assert.equal(box.waitingForAi, 0);
    assert.equal((await call('GET', '/v1/mail/stats', other.token)).json.data.totals.stored, 0);

    const list = await call('GET', '/v1/mail/messages?finance=false', me.token);
    assert.deepEqual(list.json.data.map((m: { gmailId: string }) => m.gmailId), ['n1', 'n2']);
    const inv = (await call('GET', '/v1/mail/messages?finance=true', me.token)).json.data[0];
    assert.equal(inv.extract.amountPaise, 100000);
    const detail = await call('GET', `/v1/mail/messages/${inv.id}`, me.token);
    assert.match(detail.json.data.text, /Total ₹1,000.00/);
    assert.equal((await call('GET', `/v1/mail/messages/${inv.id}`, other.token)).status, 404);
    const file = await call('GET', `/v1/mail/messages/${inv.id}/attachments/${inv.attachments[0].id}`, me.token);
    assert.equal(file.status, 200);
    assert.equal(file.bytes?.toString(), '%PDF fake');

    const found = await call('GET', '/v1/mail/search?amount=1000&date=2026-12-04&q=ANTHROPIC', me.token);
    assert.equal(found.json.data[0].message.id, inv.id);
    assert.equal((await call('GET', '/v1/mail/search?amount=1000&date=2026-12-04', other.token)).json.data.length, 0);

    // Responses match the OpenAPI contract.
    const spec = parseYaml(await readFile(new URL('../../../docs/api/finobix.openapi.yaml', import.meta.url), 'utf8'));
    const ajv = new Ajv2020({ strict: false, validateFormats: false });
    const contract = (path: string, json: unknown) => {
      const schema = spec.paths[path].get.responses['200'].content['application/json'].schema;
      const validate = ajv.compile({ ...schema, components: { schemas: spec.components.schemas } });
      assert.ok(validate(json), `${path}: ${ajv.errorsText(validate.errors)}`);
    };
    contract('/mail/stats', (await call('GET', '/v1/mail/stats', me.token)).json);
    contract('/mail/messages', (await call('GET', '/v1/mail/messages', me.token)).json);
    contract('/mail/messages/{id}', detail.json);
    contract('/mail/search', found.json);
    contract('/mail/protected-pdfs', (await call('GET', '/v1/mail/protected-pdfs', me.token)).json);

    // The invoice was added as a transaction, and shows in the stats and the mail.
    assert.equal(inv.posting.transaction, 'created');
    const txns = await call('GET', '/v1/transactions?status=confirmed', me.token);
    assert.equal(txns.status, 200, JSON.stringify(txns.json));
    assert.ok(txns.json.data.some((t: { id: string; amountPaise: number }) => t.id === inv.posting.transactionId && t.amountPaise === 100000));
    assert.equal((await call('GET', '/v1/mail/stats', me.token)).json.data.totals.transactionsCreated, 1);
    // The transaction page opens the mail behind a transaction, for its owner only.
    const source = await call('GET', `/v1/mail/messages?transactionId=${inv.posting.transactionId}`, me.token);
    assert.deepEqual(source.json.data.map((m: { id: string }) => m.id), [inv.id]);
    assert.deepEqual((await call('GET', `/v1/mail/messages?transactionId=${inv.posting.transactionId}`, other.token)).json.data, []);
    // "Not financial" removes the transaction it added.
    const n1 = list.json.data[0];
    assert.equal((await call('PATCH', `/v1/mail/messages/${n1.id}`, me.token, { isFinance: false })).status, 200);
    assert.equal((await call('GET', `/v1/mail/messages/${inv.id}`, me.token)).json.data.posting.transaction, 'created');

    const preview = await call('GET', '/v1/mail/purge/preview', me.token);
    assert.equal(preview.json.data.total, 2);
    assert.equal((await call('POST', '/v1/mail/purge', me.token, { types: ['invoice'], confirm: true })).status, 422, 'finance types cannot be bulk deleted');
    const purged = await call('POST', '/v1/mail/purge', me.token, { confirm: true });
    assert.deepEqual(purged.json.data, { purged: 2, remaining: 0 });
    // The shared attachment stays for the kept invoice.
    assert.equal((await call('GET', `/v1/mail/messages/${inv.id}/attachments/${inv.attachments[0].id}`, me.token)).status, 200);
    // Purged mail is never downloaded again.
    await mail.collections.sync.updateOne({ _id: acc._id }, { $set: { 'listing.done': false, 'listing.pageToken': null } });
    await new MailFetchService(finobix.email.accounts, mail.collections, gmail, new MailStore(mail.collections, createBlobStore({}, { production: false, localDir: dir }), gmail)).syncAccount(acc._id);
    assert.equal(await mail.collections.messages.countDocuments({ userId: me.userId }), 1);

    // Deleting the Finobix account removes the stored mail.
    const deleted = await call('DELETE', '/v1/me', me.token, { password: 'correct horse battery' });
    assert.equal(deleted.status, 204, JSON.stringify(deleted.json));
    assert.equal(await mail.collections.messages.countDocuments({ userId: me.userId }), 0);
  });
});

test('an AI-read bank alert keeps its bank from the sender; a receipt names no bank (B7)', () => {
  const doc = (mailType: string, fromEmail: string) => ({
    accountId: 'a', gmailId: 'g', mailType, fromEmail, subject: 'x', date: new Date('2026-12-01T10:00:00Z'), categoryId: null,
    extract: { title: 't', direction: 'debit', amountPaise: 10000, foreignAmount: null, txnDate: '2026-12-01', merchant: null, reference: null, accountLast4: '1234', upiVpa: null },
  }) as unknown as Parameters<typeof toNewTransaction>[0];
  assert.equal(toNewTransaction(doc('bank_alert', 'alerts@hdfcbank.net')).institution, 'HDFC');
  assert.equal(toNewTransaction(doc('receipt', 'orders@shop.in')).institution, null);
});
