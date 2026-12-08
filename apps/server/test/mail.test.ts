import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import { z } from 'zod';
import { createApp, type FinobixApp } from '../src/app.js';
import { BrainerError, createBrainer } from '../src/brainer/index.js';
import { mailboxId } from '../src/email/index.js';
import type { EmailAccount } from '../src/email/models.js';
import { GmailApiError, type GmailHistoryPage, type ParsedGmailMessage } from '../src/email/services/gmail.service.js';
import { EMAIL_SYNC_FLOOR } from '../src/email/services/sync.service.js';
import type { ClassifyInput, Extracted, MailAi } from '../src/mail/ai.service.js';
import { MailFetchService } from '../src/mail/fetch.service.js';
import { INLINE_BODY_BYTES, mailCollections, type MailCollections } from '../src/mail/models.js';
import { grounded, MailPipeline, toMailExtract } from '../src/mail/pipeline.service.js';
import { MailSearch, narrationTerms } from '../src/mail/search.service.js';
import { MailStore } from '../src/mail/store.service.js';
import { createBlobStore, type BlobStore } from '../src/shared/blob-store.js';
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

test('bank narrations become search words without UPI noise', () => {
  assert.deepEqual(narrationTerms('UPI/412345678901/RAILWAY CORP/railway@okaxis/Payment'), ['railway', 'corp', 'okaxis']);
  assert.deepEqual(narrationTerms('POS 4321 OPENROUTER INC USD'), ['openrouter', 'inc', 'usd']);
});

test('an extraction keeps rupees in paise and foreign money in its own currency', () => {
  const base: Extracted = {
    title: 'Invoice', direction: 'debit', amount: 30, currency: 'USD', amountText: '30.00', txnDate: '2026-12-04', merchant: 'OpenRouter',
    invoiceNo: 'INV-1', reference: null, accountLast4: null, upiVpa: null, gstAmount: null, summary: 'Credits', itrSectionHint: null,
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
  history: GmailHistoryPage['history'] = [];
  historyGone = false;
  historyId = '100';
  constructor(public mail: FakeMail[]) {}

  async getProfile() {
    return { emailAddress: 'me@gmail.com', historyId: this.historyId, messagesTotal: this.mail.length };
  }

  async listMessagePage(_a: EmailAccount, query: string | undefined, batch: number, pageToken?: string) {
    if (++this.listCalls > this.failListAfter) throw new Error('simulated crash');
    const afterMs = Number(/after:(\d+)/.exec(query ?? '')?.[1] ?? 0) * 1000;
    const hits = this.mail.filter((m) => m.date > afterMs && !(m.labels ?? []).some((l) => l === 'SPAM' || l === 'TRASH')).sort((a, b) => b.date - a.date);
    const offset = Number(pageToken ?? 0);
    return {
      messages: hits.slice(offset, offset + batch).map((m) => ({ id: m.id })),
      nextPageToken: offset + batch < hits.length ? String(offset + batch) : undefined,
      resultSizeEstimate: hits.length,
    };
  }

  async getMessage(_a: EmailAccount, id: string): Promise<ParsedGmailMessage> {
    this.gets++;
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
    return this.mail.find((m) => m.id === messageId)!.attachments![index].bytes;
  }

  async listHistory(_a: EmailAccount, startHistoryId: string): Promise<GmailHistoryPage> {
    if (this.historyGone) throw new GmailApiError(404, 'history gone');
    return { history: Number(startHistoryId) < Number(this.historyId) ? this.history : [], historyId: this.historyId };
  }
}

class FakeAi implements MailAi {
  classifyCalls: ClassifyInput[][] = [];
  extractCalls = 0;
  failNext: Error | null = null;
  async classify(_u: string, items: ClassifyInput[]) {
    this.classifyCalls.push(items);
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      throw e;
    }
    return items.map((it) => {
      const finance = /invoice|receipt|debited/i.test(it.subject + it.text);
      const unsure = /maybe/i.test(it.subject);
      return { i: it.i, summary: `About ${it.subject}`, isFinance: finance, type: finance ? 'invoice' as const : 'newsletter' as const, categoryId: finance ? 'shopping' : 'nope', confidence: unsure ? 0.3 : 0.9 };
    });
  }
  async extract(_u: string, input: { subject: string; text: string }): Promise<Extracted> {
    this.extractCalls++;
    const amount = Number(/Total ₹([\d,.]+)/.exec(input.text)?.[1].replace(/,/g, '') ?? 0);
    return {
      title: input.subject, direction: 'debit', amount, currency: 'INR', amountText: amount ? amount.toFixed(2) : '', txnDate: null,
      merchant: /from (\w+)/.exec(input.text)?.[1] ?? null, invoiceNo: /INV-\d+/.exec(input.text)?.[0] ?? null, reference: null,
      accountLast4: null, upiVpa: null, gstAmount: null, summary: `Paid ${amount}`, itrSectionHint: null,
    };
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
    const mail: FakeMail[] = Array.from({ length: 1200 }, (_, i) => ({ id: `m${i}`, date: EMAIL_SYNC_FLOOR + 3600_000 + i * 3600_000 }));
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
    const state = await c.sync.findOne({ _id: acc._id });
    assert.equal(state?.listing.done, false, 'the gap is listed again');
    gmail.historyGone = false;
    await fetch.syncAccount(acc._id);
    assert.ok(await c.messages.findOne({ userId: 'u2', gmailId: 'e' }));
  });

  test('every mail is summarized and classified; finance mail is extracted with its attachments', async () => {
    const acc = await account('u3');
    const at = Date.parse('2026-12-04T10:00:00+05:30');
    const gmail = new FakeGmail([
      { id: 'inv', date: at, subject: 'Your invoice INV-77', text: 'Receipt from Railway. See attachment.', attachments: [{ name: 'bill.txt', mime: 'text/plain', bytes: Buffer.from('Invoice INV-77 Total ₹2,550.19') }] },
      { id: 'news', date: at - DAY, subject: 'Weekly news', text: 'Stories this week' },
      { id: 'unsure', date: at - 2 * DAY, subject: 'Maybe something', text: 'Hello' },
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
    assert.equal(ai.classifyCalls.at(-1)!.length, 3, 'one batch');
    const news = (await c.messages.findOne({ userId: 'u3', gmailId: 'news' }))!;
    assert.equal(news.stage, 'done');
    assert.equal(news.summary, 'About Weekly news');
    assert.equal(news.categoryId, 'uncategorized', 'unknown category ids are not stored');
    assert.equal((await c.messages.findOne({ userId: 'u3', gmailId: 'unsure' }))?.stage, 'classified', 'low confidence is still extracted');

    while (await c.messages.countDocuments({ userId: 'u3', stage: 'classified' })) await pipeline.extractOnce();
    const inv = (await c.messages.findOne({ userId: 'u3', gmailId: 'inv' }))!;
    assert.equal(inv.stage, 'extracted');
    assert.equal(inv.extract?.amountPaise, 255019);
    assert.equal(inv.extract?.amountGrounded, true);
    assert.equal(inv.extract?.txnDate, '2026-12-04');
    assert.deepEqual(inv.extract?.attachmentsRead, ['bill.txt']);

    // Statement row → bill, by amount, date and text.
    const search = new MailSearch(c);
    const [hit] = await search.findBills('u3', { amountPaise: 255019, date: '2026-12-05', text: 'UPI/RAILWAY/railway@okaxis' });
    assert.equal(hit.message.gmailId, 'inv');
    assert.equal(hit.amountMatch, 'exact');
    assert.equal(hit.dayOffset, 1);
    assert.equal((await search.findBills('u3', { amountPaise: 255019, date: '2026-11-01' })).length, 0, 'outside the date window');
    assert.equal((await search.findBills('u1', { amountPaise: 255019, date: '2026-12-05' })).length, 0, "another user's bills are never found");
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
});

describe('Mail API', { skip: !uri && 'set FINOBIX_TEST_MONGODB_URI to run' }, () => {
  let database: Database;
  let finobix: FinobixApp;
  let base: string;
  let close: () => Promise<void>;
  let dir: string;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'finobix-mail-api-'));
    const env = { MONGODB_URI: uri, MONGODB_DATABASE: `finobix_mail_api_${Date.now()}`, LOCAL_STORAGE_DIR: dir, MAIL_PIPELINE_ENABLED: 'true' };
    const config = loadConfig(env);
    database = await connectDatabase(config.mongoUri, config.mongoDatabase);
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

  test('collections the app writes lazily exist from the start', async () => {
    const names = (await database.db.listCollections({}, { nameOnly: true }).toArray()).map((x) => x.name);
    for (const n of ['ai_rate', 'ai_settings', 'mail_messages', 'mail_sync', 'mail_tombstones']) assert.ok(names.includes(n), n);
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
