import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import { syncReport } from '../src/admin/sync-status.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;
const MIN = 60_000;

let client: MongoClient;
let db: Db;
before(async () => {
  if (!uri) return;
  client = await MongoClient.connect(uri);
  db = client.db(`finobix_admin_sync_${Date.now()}`);
});
after(async () => {
  if (!uri) return;
  await db.dropDatabase();
  await client.close();
});

test('each mailbox gets a plain-words sync verdict', { skip: !uri && 'set FINOBIX_TEST_MONGODB_URI to run' }, async () => {
  const now = Date.now();
  const listing = (done: boolean) => ({
    query: 'after:1740767399', pageToken: done ? null : 'p', done, listed: 1000, estimatedTotal: done ? 1000 : 4000,
    startedAt: new Date(now - 60 * MIN), finishedAt: done ? new Date(now - 5 * MIN) : null,
  });
  const base = { historyId: '1', startHistoryId: '1', failedIds: [], lastRunAt: null, lastError: null, createdAt: new Date(), updatedAt: new Date() };
  const lease = { owner: 'x', until: now + 5 * MIN };
  const boxes = ['downloading', 'stalled', 'error', 'waiting', 'up_to_date', 'reconnect', 'not_started'];
  await db.collection('users').insertOne({ _id: 'u' as never, email: 'u@example.com', name: 'U' });
  await db.collection('email_accounts').insertMany(boxes.map((id) => ({
    _id: id as never, userId: 'u', email: `${id}@gmail.com`, status: id === 'reconnect' ? 'error' : 'connected', syncStatus: 'idle', createdAt: now,
  })));
  await db.collection('mail_sync').insertMany([
    { _id: 'downloading' as never, userId: 'u', ...base, listing: listing(false), lease },
    { _id: 'stalled' as never, userId: 'u', ...base, listing: listing(false), lease },
    { _id: 'error' as never, userId: 'u', ...base, listing: listing(false), lease: null, lastError: 'Gmail API 500: backend error' },
    { _id: 'waiting' as never, userId: 'u', ...base, listing: listing(false), lease: null },
    { _id: 'up_to_date' as never, userId: 'u', ...base, listing: listing(true), lease: null, liveAt: new Date(now - 2 * MIN) },
    { _id: 'reconnect' as never, userId: 'u', ...base, listing: listing(false), lease: null, lastError: 'Gmail access was revoked or expired. Reconnect this mailbox.' },
  ]);
  const mail = (accountId: string, createdAt: number, extra = {}) => ({
    userId: 'u', accountId, date: new Date(now - 86_400_000), createdAt: new Date(createdAt), stage: 'stored', attempts: 0, error: null, ...extra,
  });
  await db.collection('mail_messages').insertMany([
    ...Array.from({ length: 50 }, () => mail('downloading', now - MIN)),
    mail('stalled', now - 30 * MIN),
    mail('up_to_date', now - 3 * MIN, { stage: 'done', classifiedAt: new Date(now - MIN), labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'] }),
    mail('up_to_date', now - 3 * MIN, { attempts: 5, error: 'model failed', labelIds: ['INBOX'] }),
    mail('up_to_date', now - 3 * MIN, { stage: 'extracted', classifiedAt: new Date(now - MIN), labelIds: ['SENT'] }),
  ]);
  const call = (kind: string, status: string, costUsd: number | null) => ({ userId: 'u', kind, status, costUsd, createdAt: new Date() });
  await db.collection('ai_calls').insertMany([
    call('mail_classify', 'success', 0.01), call('mail_classify', 'error', null), call('mail_extract', 'success', 0.02),
    call('itr_extract', 'success', 5), { ...call('mail_classify', 'success', 1), userId: 'other' },
  ]);

  const report = await syncReport(db, { mailEnabled: true, workersEnabled: true, settings: { fetchBackfills: 4, mailAiDailyLimit: 1 } });
  const by = new Map(report.mailboxes.map((b) => [b.accountId, b]));
  for (const id of boxes) assert.equal(by.get(id)?.verdict.state, id, `${id}: ${by.get(id)?.verdict.text}`);
  const downloading = by.get('downloading')!;
  assert.equal(downloading.copies.perMinute, 10);
  assert.equal(downloading.download?.percent, 25);
  assert.equal(downloading.download?.etaMinutes, 300);
  assert.match(by.get('stalled')!.verdict.text, /no new mail copy for 30 min/);
  const upToDate = by.get('up_to_date')!;
  assert.equal(upToDate.ai.failed, 1);
  assert.equal(upToDate.ai.dailyLimitReached, true);
  assert.equal(report.totals.downloading, 1);
  assert.equal(report.totals.needsAttention, 3);
  assert.equal(report.totals.copiesLast5m, 53);
  assert.equal(upToDate.ai.processed, 2);
  assert.deepEqual(upToDate.copies.tabs, { primary: 1, promotions: 1, social: 0, updates: 0, forums: 0, sent: 1, archived: 0 });
  assert.equal(downloading.copies.tabs.archived, 50);
  assert.equal(upToDate.ai.perMinute, 0.1);
  assert.equal(upToDate.ai.etaMinutes, 0);
  assert.equal(downloading.ai.perMinute, 0);
  assert.equal(downloading.ai.etaMinutes, null);
  assert.deepEqual(upToDate.ai.userCalls, { classify: 2, extract: 1, failed: 1, costUsd: 0.03 });
  assert.equal(report.totals.collected, 54);
  assert.equal(report.totals.processed, 2);
  assert.equal(report.totals.financeRead, 1);
  assert.deepEqual(report.totals.aiCalls, { days: 90, classify: 2, extract: 1, failed: 1, costUsd: 0.03 });
});
