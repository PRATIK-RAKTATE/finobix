import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { EmailInput } from '@finobix/parsers';
import { MongoClient, type Collection } from 'mongodb';
import type { EmailAccount } from '../src/email/models.js';
import { repairImpossibleMailDates } from '../src/email/repair-mail-dates.js';
import { GmailApiError, isReadOnlyGmailGrant, parseGmailMessage, type GmailService, type ParsedGmailMessage } from '../src/email/services/gmail.service.js';
import { EMAIL_SYNC_FLOOR, EmailSyncService } from '../src/email/services/sync.service.js';

/** Run: FINOBIX_TEST_MONGODB_URI=mongodb://127.0.0.1:27027 pnpm --filter @finobix/server test */
const uri = process.env.FINOBIX_TEST_MONGODB_URI;
const DAY = 86_400_000;

test('only a read-only Gmail grant is accepted', () => {
  const read = 'openid https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/userinfo.email';
  assert.equal(isReadOnlyGmailGrant(read), true);
  assert.equal(isReadOnlyGmailGrant('openid email'), false);
  assert.equal(isReadOnlyGmailGrant(`${read} https://www.googleapis.com/auth/gmail.send`), false);
  assert.equal(isReadOnlyGmailGrant(`${read} https://mail.google.com/`), false);
  assert.equal(isReadOnlyGmailGrant(`${read} https://www.googleapis.com/auth/gmail.modify`), false);
});

test('a message Gmail dates 0 takes its date from the Date header, not 1 January 1970', () => {
  const headers = [{ name: 'Date', value: 'Tue, 08 Dec 2026 10:00:00 +0530' }];
  const m = parseGmailMessage({ id: 'x', threadId: 'x', internalDate: '0', payload: { mimeType: 'text/plain', headers } });
  assert.equal(new Date(m.date).toISOString(), '2026-12-08T04:30:00.000Z');
  assert.equal(parseGmailMessage({ id: 'y', threadId: 'y', internalDate: '1765000000000' }).date, 1765000000000);
});

test('impossible Gmail dates (1970, year 2626) fall back to the Date header, then to the fetch time', () => {
  const header = (value: string) => ({ mimeType: 'text/plain', headers: [{ name: 'Date', value }] });
  const tinyInternal = parseGmailMessage({ id: 'a', threadId: 'a', internalDate: '1000', payload: header('Tue, 08 Dec 2026 10:00:00 +0530') });
  assert.equal(new Date(tinyInternal.date).toISOString(), '2026-12-08T04:30:00.000Z');
  const before = Date.now();
  const future = parseGmailMessage({ id: 'b', threadId: 'b', internalDate: String(Date.UTC(2626, 9, 5)), payload: header('Mon, 05 Oct 2626 10:00:00 +0000') });
  assert.ok(future.date >= before && future.date <= Date.now());
});

/** A mailbox of bank alerts that answers Gmail search the way the API does: newest first, 500 per page. */
class FakeGmail {
  listCalls = 0;
  gets = 0;
  failListAfter = Infinity;
  flaky = new Set<string>();
  constructor(readonly mail: { id: string; date: number }[]) {}

  async listMessagePage(_account: EmailAccount, query: string | undefined, batch: number, pageToken?: string) {
    if (++this.listCalls > this.failListAfter) throw new Error('simulated crash');
    const after = Number(/after:(\d+)/.exec(query ?? '')![1]) * 1000;
    const before = Number(/before:(\d+)/.exec(query ?? '')![1]) * 1000;
    const hits = this.mail.filter((m) => m.date > after && m.date < before).sort((a, b) => b.date - a.date);
    const offset = Number(pageToken ?? 0);
    const page = hits.slice(offset, offset + batch);
    return { messages: page.map((m) => ({ id: m.id })), nextPageToken: offset + batch < hits.length ? String(offset + batch) : undefined };
  }

  async getMessage(_account: EmailAccount, id: string): Promise<ParsedGmailMessage> {
    this.gets++;
    if (this.flaky.has(id)) throw new GmailApiError(500, 'backend error');
    const m = this.mail.find((x) => x.id === id);
    if (!m) throw new GmailApiError(404, 'not found');
    return {
      gmailMessageId: id, threadId: id, labelIds: [], folders: ['inbox'], isRead: true, isStarred: false, isArchived: false, isTrash: false,
      from: 'HDFC Bank <alerts@hdfcbank.net>', fromEmail: 'alerts@hdfcbank.net', to: [], cc: [], bcc: [],
      subject: 'You have done a UPI txn', snippet: '', textBody: 'Rs.100.00 has been debited from account **1234', date: m.date, attachments: [],
    };
  }
}

describe('Gmail sync', { skip: !uri && 'set FINOBIX_TEST_MONGODB_URI to run' }, () => {
  let client: MongoClient;
  let accounts: Collection<EmailAccount>;
  before(async () => {
    client = await MongoClient.connect(uri!);
    accounts = client.db(`finobix_email_sync_${Date.now()}`).collection<EmailAccount>('email_accounts');
  });
  after(async () => {
    await accounts.db.dropDatabase();
    await client.close();
  });

  const account = async (id: string, extra: Partial<EmailAccount> = {}) => {
    await accounts.insertOne({
      _id: id, userId: 'u-' + id, email: id + '@gmail.com', status: 'connected', syncStatus: 'idle',
      credentials: { iv: '', tag: '', ciphertext: '' }, createdAt: 0, updatedAt: 0, ...extra,
    });
  };

  test('reads every message since the floor (1 March 2026), resumes after a crash, and keeps nothing older', async () => {
    const now = Date.now();
    const span = now - EMAIL_SYNC_FLOOR;
    const mail = Array.from({ length: 3000 }, (_, i) => ({ id: 'm' + i, date: EMAIL_SYNC_FLOOR + 60_000 + Math.floor((i / 3000) * (span - 120_000)) }));
    // Ten weeks of mail in one week: a slice with several pages.
    for (let i = 0; i < 1500; i++) mail.push({ id: 'dense' + i, date: EMAIL_SYNC_FLOOR + 30 * DAY + i * 60_000 });
    mail.push({ id: 'old', date: EMAIL_SYNC_FLOOR - DAY });
    const gmail = new FakeGmail(mail);
    gmail.flaky.add('m10');
    const received = new Map<string, number>();
    const sink = async (_u: string, emails: EmailInput[]) => {
      for (const e of emails) received.set(e.id, (received.get(e.id) ?? 0) + 1);
      return { received: emails.length, transactions: emails.length, alreadyReceived: 0, duplicates: 0, ignored: 0, queuedForAi: 0 };
    };
    // A mailbox synced under the old 90-day window starts again from the floor.
    await account('a', { syncCursor: now - DAY });

    // Crash in the middle of the dense week, after two of its pages.
    gmail.failListAfter = 6;
    const first = new EmailSyncService(accounts, gmail as unknown as GmailService, sink);
    await assert.rejects(first.syncAccount('a'), /simulated crash/);
    const midway = await accounts.findOne({ _id: 'a' });
    assert.equal(midway?.syncFloor, EMAIL_SYNC_FLOOR);
    assert.ok(midway!.syncCursor! > EMAIL_SYNC_FLOOR && midway!.syncCursor! < now, 'progress was saved');
    assert.equal(midway?.syncSlice?.pageToken, '1000', 'the Gmail page was saved');
    assert.equal(midway?.syncLease, undefined, 'the lease is released on error');

    gmail.failListAfter = Infinity;
    const second = new EmailSyncService(accounts, gmail as unknown as GmailService, sink);
    const summary = await second.syncAccount('a');
    assert.ok(summary);

    const expected = mail.filter((m) => m.id !== 'old' && m.id !== 'm10').map((m) => m.id);
    assert.deepEqual(expected.filter((id) => !received.has(id)), [], 'no message missed');
    assert.equal(received.has('old'), false);
    let state = await accounts.findOne({ _id: 'a' });
    assert.equal(state?.syncStatus, 'error');
    assert.deepEqual(state?.syncFailedIds, ['m10']);
    assert.ok(state!.syncCursor! >= now);
    assert.equal(state?.syncSlice, undefined);

    // The failing message is retried on the next run.
    gmail.flaky.clear();
    await second.syncAccount('a');
    assert.equal(received.get('m10'), 1);
    state = await accounts.findOne({ _id: 'a' });
    assert.equal(state?.syncStatus, 'idle');
    assert.deepEqual(state?.syncFailedIds, []);
  });

  test('a mailbox the full download is reading is skipped, then resumes', async () => {
    const gmail = new FakeGmail([{ id: 'y', date: Date.now() - DAY }]);
    const seen: string[] = [];
    const sink = async (_u: string, emails: EmailInput[]) => {
      seen.push(...emails.map((e) => e.id));
      return { received: emails.length, transactions: 0, alreadyReceived: 0, duplicates: 0, ignored: 0, queuedForAi: 0 };
    };
    await account('c');
    const sync = new EmailSyncService(accounts, gmail as unknown as GmailService, sink);
    let paused = ['c'];
    sync.pauseWhile(async () => paused);
    assert.equal(await sync.syncAccount('c'), undefined, 'stops before reading');
    assert.deepEqual(seen, []);
    const state = await accounts.findOne({ _id: 'c' });
    assert.equal(state?.syncLease, undefined);
    assert.equal(state?.syncStatus, 'idle');
    paused = [];
    assert.ok(await sync.syncAccount('c'));
    assert.deepEqual(seen, ['y']);
  });

  test('a live lease from another server is respected, an expired one is taken over', async () => {
    const gmail = new FakeGmail([{ id: 'x', date: Date.now() - DAY }]);
    const seen: string[] = [];
    const sink = async (_u: string, emails: EmailInput[]) => {
      seen.push(...emails.map((e) => e.id));
      return { received: emails.length, transactions: 0, alreadyReceived: 0, duplicates: 0, ignored: 0, queuedForAi: 0 };
    };
    await account('b', { syncLease: { owner: 'other', until: Date.now() + 60_000 } });
    const sync = new EmailSyncService(accounts, gmail as unknown as GmailService, sink);
    assert.equal(await sync.syncAccount('b'), undefined);
    assert.deepEqual(seen, []);

    await accounts.updateOne({ _id: 'b' }, { $set: { syncLease: { owner: 'other', until: Date.now() - 1 } } });
    await sync.tick();
    while (sync.isSyncing('b')) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(seen, ['x']);
    await sync.stop();
  });
});

test('stored email copies with impossible dates get the time they were stored', { skip: !uri && 'set FINOBIX_TEST_MONGODB_URI to run' }, async () => {
  const client = await MongoClient.connect(uri!);
  const db = client.db(`finobix_mail_dates_${Date.now()}`);
  try {
    const stored = new Date('2026-12-09T05:00:00.000Z');
    const good = new Date('2026-11-01T00:00:00.000Z');
    await db.collection('mail_messages').insertMany([
      { _id: 'epoch' as never, date: new Date(0), createdAt: stored },
      { _id: 'future' as never, date: new Date(Date.UTC(2626, 9, 5)), createdAt: stored },
      { _id: 'good' as never, date: good, createdAt: stored },
    ]);
    await db.collection('raw_messages').insertMany([
      { _id: 'email' as never, source: 'email', receivedAt: new Date(Date.UTC(2626, 9, 5)), createdAt: stored },
      { _id: 'sms' as never, source: 'sms', receivedAt: new Date(0), createdAt: stored },
    ]);
    assert.deepEqual(await repairImpossibleMailDates(db), { mailCopies: 2, financialEmails: 1 });
    const dates = Object.fromEntries((await db.collection('mail_messages').find().toArray()).map((d) => [d._id, d.date.toISOString()]));
    assert.deepEqual(dates, { epoch: stored.toISOString(), future: stored.toISOString(), good: good.toISOString() });
    assert.equal((await db.collection('raw_messages').findOne({ _id: 'email' as never }))?.receivedAt.toISOString(), stored.toISOString());
    assert.equal((await db.collection('raw_messages').findOne({ _id: 'sms' as never }))?.receivedAt.getTime(), 0);
    assert.deepEqual(await repairImpossibleMailDates(db), { mailCopies: 0, financialEmails: 0 });
  } finally {
    await db.dropDatabase();
    await client.close();
  }
});
