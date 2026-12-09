import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BSON } from 'mongodb';
import { createApp } from '../src/app.js';
import type { Session, User } from '../src/auth/index.js';
import { createBrainer } from '../src/brainer/index.js';
import type { EmailAccount } from '../src/email/models.js';
import { createBlobStore } from '../src/shared/blob-store.js';
import { loadConfig } from '../src/shared/config.js';
import { connectDatabase } from '../src/shared/db.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;

test('admin usage is protected and measures retained mail, sessions and tenant storage', {
  skip: !uri && 'set FINOBIX_TEST_MONGODB_URI to run API tests',
}, async (t) => {
  const localDir = await mkdtemp(join(tmpdir(), 'finobix-admin-'));
  t.after(() => rm(localDir, { recursive: true, force: true }));
  const env = { MONGODB_URI: uri, ADMIN_EMAILS: 'admin@example.com' };
  const config = loadConfig(env);
  const database = await connectDatabase(config.mongoUri, `finobix_admin_${process.pid}_${Date.now()}`);
  t.after(async () => {
    await database.db.dropDatabase();
    await database.close();
  });
  const brainer = await createBrainer({ BRAINER_MODE: 'memory' });
  t.after(brainer.close);
  const blobs = createBlobStore(env, { production: false, localDir });
  const finobix = await createApp({ config, env, database, brainer: brainer.brainer, blobs });
  const server = finobix.app.listen(0, '127.0.0.1');
  t.after(async () => {
    server.close();
    await finobix.close();
  });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, token?: string, body?: unknown) => fetch(base + path, {
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });

  const credentials = { email: 'admin@example.com', password: 'private test password' };
  const registered = await call('/v1/auth/register', undefined, credentials);
  assert.equal(registered.status, 201);
  const { user: admin } = (await registered.json()).data;
  const login = await call('/v1/auth/login', undefined, credentials);
  assert.equal(login.status, 200);
  const token: string = (await login.json()).data.accessToken;
  const normal = await call('/v1/auth/register', undefined, { ...credentials, email: 'viewer@example.com' });
  const { accessToken: normalToken, user: viewer } = (await normal.json()).data;

  const now = new Date();
  const offline = 'offline-user';
  await database.db.collection<User>('users').insertOne({
    _id: offline, email: 'offline@example.com', name: null, passwordHash: 'unused', createdAt: now, updatedAt: now,
  });
  await database.db.collection<Session>('sessions').insertOne({
    _id: 'expired', userId: offline, client: 'web', deviceName: null, createdAt: now, lastUsedAt: now, expiresAt: new Date(0),
  });

  const january = new Date('2026-01-01T00:00:00.000Z');
  const february = new Date('2026-02-01T00:00:00.000Z');
  const march = new Date('2026-03-01T00:00:00.000Z');
  const fullMail = [
    { userId: admin.id, accountId: 'mailbox-one', date: february, text: 'private message' },
    { userId: admin.id, accountId: 'mailbox-two', date: march },
    { userId: admin.id, accountId: 'mailbox-three', date: february },
  ];
  const rawMail = { userId: admin.id, source: 'email', sourceRef: 'mailbox-two:one', receivedAt: january };
  const legacyMail = { ...rawMail, sourceRef: 'legacy:two' };
  const mailboxCredentials = { iv: 'fixture', tag: 'fixture', ciphertext: 'private OAuth token' };
  await Promise.all([
    database.db.collection<Pick<EmailAccount, '_id' | 'userId' | 'email' | 'status' | 'credentials'>>('email_accounts').insertMany([
      { _id: 'mailbox-one', userId: admin.id, email: 'one@example.com', status: 'connected', credentials: mailboxCredentials },
      { _id: 'mailbox-two', userId: admin.id, email: 'two@example.com', status: 'error', credentials: mailboxCredentials },
      { _id: 'mailbox-three', userId: admin.id, email: 'three@example.com', status: 'disconnected', credentials: mailboxCredentials },
      { _id: 'mailbox-four', userId: viewer.id, email: 'four@example.com', status: 'connected' },
    ]),
    database.db.collection('mail_messages').insertMany(fullMail),
    database.db.collection('raw_messages').insertMany([
      rawMail, legacyMail, { ...rawMail, source: 'sms', sourceRef: 'not an email', receivedAt: new Date(0) },
    ]),
    blobs.put(admin.id, 'mail/att/body', Buffer.alloc(9), 'application/octet-stream'),
    blobs.put(admin.id, 'receipt', Buffer.alloc(5), 'application/octet-stream'),
    blobs.put(viewer.id, 'receipt', Buffer.alloc(123), 'application/octet-stream'),
  ]);

  const aiCall = (userId: string, kind: string, costUsd: number | null, at: Date, status = 'success') => ({
    _id: `${userId}-${kind}-${at.getTime()}-${costUsd}`, userId, requestId: 'r', kind, subjectType: 'mail_message', subjectId: 's',
    capability: 'decisions', tier: 'low', status, errorCode: null, errorMessage: null, model: 'small-model', provider: 'openrouter',
    inputTokens: 1000, outputTokens: 100, costUsd, latencyMs: 10, input: null, output: null, createdAt: at,
  });
  await database.db.collection('ai_calls').insertMany([
    aiCall(admin.id, 'mail_classify', 0.0015, now),
    aiCall(admin.id, 'mail_extract', 0.002, new Date(now.getTime() - 3 * 86_400_000)),
    aiCall(admin.id, 'mail_classify', 0.5, new Date(now.getTime() - 40 * 86_400_000)),
    aiCall(viewer.id, 'itr_extract', null, now),
  ] as never[]);

  const ui = await call('/admin');
  assert.equal(ui.status, 200);
  assert.match(ui.headers.get('Content-Security-Policy') ?? '', /frame-ancestors 'none'/);
  assert.match(await ui.text(), /Finobix Admin/);
  assert.equal((await call('/admin/assets/app.js')).status, 200);

  const endpoint = '/v1/admin/overview';
  const storage = `/v1/admin/users/${admin.id}/storage`;
  const mailboxes = `/v1/admin/users/${admin.id}/mailboxes`;
  for (const path of [endpoint, storage, mailboxes]) {
    assert.equal((await call(path)).status, 401);
    assert.equal((await call(path, normalToken)).status, 403);
  }
  assert.equal((await call(endpoint + '?limit=51', token)).status, 422);
  assert.equal((await call('/v1/admin/users/missing/storage', token)).status, 404);
  assert.equal((await call('/v1/admin/users/missing/mailboxes', token)).status, 404);

  const results = [];
  let cursor: string | null = null;
  do {
    const response = await call(endpoint + '?limit=1' + (cursor ? '&after=' + cursor : ''), token);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store, private');
    const { data } = await response.json();
    assert.equal(data.users.length, 1);
    assert.equal(data.summary.registeredUsers, 3);
    assert.equal(data.summary.signedInUsers, 2);
    assert.equal(data.summary.connectedAccounts, 2);
    assert.equal(data.summary.syncedMails, 3);
    assert.equal(data.summary.financialEmailRecords, 2);
    assert.equal(data.summary.oldestMailAt, january.toISOString());
    assert.equal(data.summary.newestMailAt, march.toISOString());
    results.push(data.users[0]);
    cursor = data.nextCursor;
  } while (cursor && results.length <= 3);
  assert.equal(cursor, null);
  assert.equal(new Set(results.map((user) => user.id)).size, 3);
  assert.deepEqual(results.find((user) => user.id === admin.id), {
    id: admin.id, email: admin.email, name: null, signedIn: true,
    connectedAccounts: 2, syncedMails: 3, financialEmailRecords: 2,
    oldestMailAt: january.toISOString(), newestMailAt: march.toISOString(),
    aiCalls30d: 2, aiCostUsd30d: 0.0035,
  });
  assert.equal(results.find((user) => user.id === offline).signedIn, false);

  const details = await call(mailboxes, token);
  assert.equal(details.status, 200);
  const range = (date?: Date) => ({
    count: date ? 1 : 0, oldestMailAt: date?.toISOString() ?? null, newestMailAt: date?.toISOString() ?? null,
  });
  assert.deepEqual((await details.json()).data, {
    mailboxes: [
      { id: 'mailbox-one', email: 'one@example.com', status: 'connected', mailCopies: range(february), financialEmails: range() },
      { id: 'mailbox-two', email: 'two@example.com', status: 'error', mailCopies: range(march), financialEmails: range(january) },
    ],
    unassigned: { mailCopies: range(february), financialEmails: range(january) },
  });
  const empty = await call(`/v1/admin/users/${viewer.id}/mailboxes`, token);
  assert.equal(empty.status, 200);
  assert.deepEqual((await empty.json()).data, {
    mailboxes: [], unassigned: { mailCopies: range(), financialEmails: range() },
  });

  const measured = await call(storage, token);
  assert.equal(measured.status, 200);
  assert.deepEqual((await measured.json()).data, {
    objectBytes: 14,
    mailDatabaseBytes: [...fullMail, rawMail, legacyMail].reduce((total, record) => total + BSON.calculateObjectSize(record), 0),
  });

  const costPath = '/v1/admin/ai-cost';
  assert.equal((await call(costPath)).status, 401);
  assert.equal((await call(costPath, normalToken)).status, 403);
  assert.equal((await call(costPath + '?days=91', token)).status, 422);
  const costResponse = await call(costPath + '?days=7', token);
  assert.equal(costResponse.status, 200);
  const cost = (await costResponse.json()).data;
  assert.equal(cost.days, 7);
  assert.equal(cost.dailyCost.length, 7);
  assert.equal(cost.period.calls, 3);
  assert.equal(cost.period.costUsd, 0.0035);
  assert.equal(cost.period.unpriced, 1, 'a call the provider did not price');
  assert.equal(cost.totals.today.calls >= 2, true);
  assert.equal(cost.byUser[0].email, admin.email);
  assert.equal(cost.byUser[0].costUsd, 0.0035);
  assert.deepEqual(cost.byKind.map((k: { kind: string }) => k.kind), ['mail_extract', 'mail_classify', 'itr_extract']);
  assert.equal(cost.byModel[0].model, 'small-model');
  assert.equal(cost.mail.classifyCostPer1000MailsUsd, 0.1);
  const wide = (await (await call(costPath + '?days=90', token)).json()).data;
  assert.equal(wide.period.costUsd, 0.5035, 'older calls inside 90 days count');

  const sync = '/v1/admin/sync';
  assert.equal((await call(sync)).status, 401);
  assert.equal((await call(sync, normalToken)).status, 403);
  const report = await call(sync, token);
  assert.equal(report.status, 200);
  const status = (await report.json()).data;
  assert.deepEqual(status.mailboxes.map((b: { accountId: string }) => b.accountId).sort(), ['mailbox-four', 'mailbox-one', 'mailbox-two']);
  const one = status.mailboxes.find((b: { accountId: string }) => b.accountId === 'mailbox-one');
  assert.equal(one.copies.total, 1);
  assert.equal(one.verdict.state, 'off', 'the full download is off in this test server');
  assert.equal(status.server.mailEnabled, false);
  assert.ok(!JSON.stringify(status).includes('private OAuth token'), 'no credentials in the report');
});
