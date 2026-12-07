import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { BrainerError, createBrainer } from '../src/brainer/index.js';
import type { EmailAccount, EmailAttachment } from '../src/email/models.js';
import { CryptoService } from '../src/email/services/crypto.service.js';
import { createBlobStore } from '../src/shared/blob-store.js';
import { loadConfig } from '../src/shared/config.js';
import { connectDatabase } from '../src/shared/db.js';
import { buildPdf } from './itr/pdf.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;
const fy = '2025-26';
const occurredAt = '2025-06-14T10:00:00+05:30';
const password = 'ABCDE1234F';

test('ITR scans, exports, matches, parses statements and deletes only the authenticated tenant', { skip: !uri }, async t => {
  const uploadDir = await mkdtemp(join(tmpdir(), 'finobix-itr-test-'));
  t.after(() => rm(uploadDir, { recursive: true, force: true }));
  const env = { MONGODB_URI: uri, MONGODB_DATABASE: `finobix_itr_${randomUUID().replaceAll('-', '')}`, ITR_ENABLED: 'true' };
  const config = loadConfig(env);
  const database = await connectDatabase(config.mongoUri, config.mongoDatabase);
  const { brainer, close } = await createBrainer({ BRAINER_MODE: 'memory' });
  t.after(close);
  const modelInputs: string[] = [];
  t.mock.method(brainer.decisions, 'medium', async (request: { input: unknown }) => {
    const input = JSON.stringify(request.input);
    modelInputs.push(input);
    const second = input.includes('SecondReceipt');
    const total = second ? 39.41 : 118.25;
    return {
      model: 'fixture',
      usage: { reportedUsd: 0.001, inputTokens: 100, outputTokens: 30 },
      output: { text: null, decision: {
        title: second ? 'SecondReceipt' : 'Cloud invoice', description: 'Hosting', purpose: 'Hosting',
        documentType: 'invoice', vendorName: 'Google Cloud', vendorGstin: null, invoiceNumber: second ? 'INV-200' : 'INV-100',
        invoiceDate: '2025-06-14', currency: 'INR', subtotal: null, cgst: null, sgst: null, igst: null, taxTotal: null,
        total, paymentMethod: null, lineItems: [], itrSection: 'business_expense',
        evidence: [{ field: 'total', quote: `Total Rs ${total}` }],
        confidence: 0.98,
      } },
    };
  });
  t.mock.method(brainer.text, 'high', async () => { throw new BrainerError('NO_ROUTE'); });

  const pdfs = {
    'mail-a': buildPdf('BT /F1 10 Tf 10 250 Td (Google Cloud Invoice INV-100 2025-06-14 Total Rs 118.25 PAN ABCDE1234F) Tj ET', password),
    'mail-b': buildPdf('BT /F1 10 Tf 10 250 Td (SecondReceipt INV-200 2025-06-14 Total Rs 39.41 Google Cloud paid) Tj ET'),
  };
  const originalFetch = globalThis.fetch;
  const remoteRequests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== 'gmail.googleapis.com' && url.hostname !== 'oauth2.googleapis.com') return originalFetch(input, init);
    if (url.pathname === '/revoke') return new Response();
    const token = new Headers(init?.headers).get('authorization')?.split(' ')[1] as keyof typeof pdfs;
    assert.ok(pdfs[token], 'mailbox uses its own token');
    remoteRequests.push(token + ':' + url.pathname);
    if (url.pathname.endsWith('/messages')) {
      assert.match(url.searchParams.get('q') ?? '', /invoice/);
      if (url.searchParams.get('pageToken') === 'second-page') return Response.json({ messages: [] });
      return Response.json({ messages: [{ id: 'same-gmail-id' }], ...(token === 'mail-a' ? { nextPageToken: 'second-page' } : {}) });
    }
    if (url.pathname.endsWith('/same-gmail-id')) return Response.json({
      id: 'same-gmail-id', threadId: 'thread', internalDate: String(Date.parse(occurredAt)),
      labelIds: ['INBOX'], snippet: 'Tax invoice', payload: {
        headers: [{ name: 'From', value: 'invoices@google.com' }, { name: 'Subject', value: token === 'mail-a' ? 'Tax invoice' : 'SecondReceipt' }],
        parts: [{ filename: 'invoice.pdf', mimeType: 'application/pdf', body: { attachmentId: 'same-attachment-id', size: pdfs[token].length } }],
      },
    });
    if (url.pathname.endsWith('/same-attachment-id')) return Response.json({ data: pdfs[token].toString('base64url') });
    throw new Error('Unexpected Gmail request');
  });

  const blobs = createBlobStore(env, { production: false, localDir: uploadDir });
  const app = await createApp({ config, env, database, blobs, brainer });
  const server = app.app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await app.close();
    await database.db.dropDatabase();
    await database.close();
  });
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1';

  async function request(path: string, options: { token?: string; method?: string; data?: unknown; form?: FormData; headers?: Record<string, string> } = {}) {
    return fetch(base + path, {
      method: options.method ?? 'GET',
      headers: { ...(options.token ? { Authorization: 'Bearer ' + options.token } : {}),
        ...(options.data !== undefined ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
      body: options.form ?? (options.data !== undefined ? JSON.stringify(options.data) : undefined),
    });
  }

  async function api(path: string, status: number, options: Parameters<typeof request>[1] = {}) {
    const res = await request(path, options);
    assert.equal(res.status, status, res.status === status ? undefined : await res.text());
    return status === 204 ? undefined : await res.json();
  }

  async function account(mailbox: keyof typeof pdfs) {
    const res = await api('/auth/register', 201, { method: 'POST', data: { email: mailbox + '@example.com', password: 'example-password' } });
    const accountId = randomUUID();
    const userId: string = res.data.user.id;
    await database.db.collection<EmailAccount>('email_accounts').insertOne({
      _id: accountId, userId, email: mailbox + '@gmail.com', status: 'connected', syncStatus: 'idle',
      credentials: new CryptoService(config.encryptionSecret).encryptJson({ accessToken: mailbox, expiryDate: Date.now() + 600_000 }),
      createdAt: Date.now(), updatedAt: Date.now(),
    });
    return { token: res.data.accessToken as string, userId, accountId };
  }

  const a = await account('mail-a');
  const b = await account('mail-b');
  const post = (path: string, token: string, data: unknown = {}, status = 200) => api(path, status, { token, method: 'POST', data });
  const tick = async (count = 1) => { for (let i = 0; i < count; i++) await app.itr!.work.runOnce(); };
  await api(`/itr/bills?fy=${fy}`, 401);
  await post('/itr/scan', a.token, { fy, consent: false }, 422);
  await post('/itr/scan', a.token, { fy, consent: true }, 202);
  await post('/itr/scan/pause', a.token, { fy });
  await tick();
  assert.equal(remoteRequests.length, 0);
  await post('/itr/scan/resume', a.token, { fy });
  await post('/itr/scan', b.token, { fy, consent: true }, 202);
  await tick(6);
  const [billA] = (await api(`/itr/bills?fy=${fy}`, 200, a)).data;
  const [billB] = (await api(`/itr/bills?fy=${fy}`, 200, b)).data;
  assert.equal(billA.status, 'needs_password');
  assert.equal(remoteRequests.filter(path => path === 'mail-a:/gmail/v1/users/me/messages').length, 2);
  assert.equal(billB.fields.totalPaise, 3941);
  assert.equal(billB.status, 'extracted');
  assert.notEqual(billA.id, billB.id);
  const attachments = database.db.collection<EmailAttachment>('email_attachments');
  const originalA = (await attachments.findOne({ userId: a.userId }))!;
  const originalB = (await attachments.findOne({ userId: b.userId }))!;
  assert.deepEqual(await blobs.get(a.userId, originalA.storageKey), pdfs['mail-a']);
  assert.deepEqual(await blobs.get(b.userId, originalB.storageKey), pdfs['mail-b']);
  await assert.rejects(blobs.get(a.userId, originalB.storageKey));
  await api('/itr/bills/' + billB.id + '/file', 404, a);
  await api('/itr/bills/' + billB.id, 404, a);
  await post('/itr/bills/' + billA.id + '/unlock', b.token, { password }, 404);
  await post('/itr/bills/' + billA.id + '/unlock', a.token, { password, remember: true }, 202);
  await tick(3);
  const unlocked = (await api('/itr/bills/' + billA.id, 200, a)).data;
  assert.equal(unlocked.fields.totalPaise, 11825);
  assert.equal(unlocked.status, 'extracted');
  assert.ok(modelInputs.every(input => !input.includes(password)));
  assert.equal((await api('/itr/settings', 200, a)).data.pdfPasswordCount, 1);
  assert.equal((await api('/itr/settings', 200, b)).data.pdfPasswordCount, 0);
  assert.equal((await api('/ai/calls?kind=itr_extract', 200, a)).data.length, 1);
  await api('/email/accounts/' + a.accountId, 204, { token: a.token, method: 'DELETE' });
  const file = await request('/itr/bills/' + billA.id + '/file', a);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdfs['mail-a']);

  await post('/itr/bills/' + billA.id + '/approve', a.token);
  const zip = await request(`/itr/export?fy=${fy}`, a);
  assert.equal(zip.status, 200);
  const archive = join(uploadDir, 'test.zip');
  await writeFile(archive, Buffer.from(await zip.arrayBuffer()));
  const ledger = spawnSync('unzip', ['-p', archive, 'ledger.csv'], { encoding: 'utf8' });
  assert.equal(ledger.status, 0, ledger.stderr);
  assert.match(ledger.stdout, /118\.25/);
  assert.doesNotMatch(ledger.stdout, /SecondReceipt/);
  assert.equal(spawnSync('unzip', ['-t', archive], { encoding: 'utf8' }).status, 0);

  const created = await api('/transactions', 201, {
    method: 'POST', token: a.token, headers: { 'Idempotency-Key': randomUUID() },
    data: { direction: 'debit', amountPaise: 11825, occurredAt, counterparty: 'Google Cloud', institution: 'HDFC Bank', accountKind: 'bank', accountLast4: '1234' },
  });
  const txId = created.data.id;
  await post('/itr/reconcile', a.token, { fy });
  const detail = (await api('/transactions/' + txId, 200, a)).data;
  assert.equal(detail.bill.bills[0].id, billA.id);
  await post(`/itr/transactions/finance/${txId}/confirm`, a.token, { billIds: [billA.id] });
  await post('/itr/reconcile', a.token, { fy });
  assert.equal((await api(`/itr/transactions/finance/${txId}`, 200, a)).data.match.status, 'confirmed');
  await api(`/itr/transactions/finance/${txId}`, 404, b);

  const sms = await post('/sms/batch', a.token, {
    deviceId: 'itr-sms-fixture',
    messages: [{
      id: 'existing-hdfc-format', address: 'VM-HDFCBK', date: Date.parse(occurredAt),
      body: 'Sent Rs.250.00 From HDFC Bank A/C *1234 To swiggy@ybl On 14/06/25 Ref 432198765432 Avl Bal Rs 631.75',
    }],
  });
  assert.equal(sms.data.transactions, 1);
  const form = new FormData();
  form.set('fy', fy);
  form.set('file', new Blob([
    'HDFC BANK Ltd.,,,,\nAccount No :,50100123451234,,,\nDate,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance\n14/06/25,GOOGLE CLOUD,118.25,,881.75\n14/06/25,SWIGGY,250.00,,631.75\n',
  ]), 'statement.csv');
  const statement = (await api('/itr/statements', 202, { method: 'POST', token: a.token, form })).data;
  await tick();
  const parsed = (await api('/itr/statements/' + statement.id, 200, a)).data;
  assert.equal(parsed.status, 'parsed', parsed.error);
  assert.equal(parsed.debitTotalPaise, 36825);
  const [row, smsRow] = (await api(`/itr/statements/${statement.id}/rows`, 200, a)).data;
  assert.equal(row.amountPaise, 11825);
  assert.deepEqual((await post(`/itr/statements/${statement.id}/import-rows`, a.token, { ids: [row.id, smsRow.id] })).data, {
    imported: 0, duplicates: 2, skipped: 0,
  });
  await api('/itr/statements/' + statement.id, 404, b);

  const exported = (await api('/me/export', 200, a)).data;
  assert.equal(exported.itrBills[0].id, billA.id);
  assert.equal(exported.itrStatementTransactions[0].id, row.id);
  assert.doesNotMatch(JSON.stringify(exported), /storageKey|ciphertext|ABCDE1234F/);
  await api('/me', 204, { method: 'DELETE', token: a.token, data: { password: 'example-password' } });
  for (const { name } of await database.db.listCollections().toArray()) {
    if (!name.startsWith('itr_') && !['email_attachments', 'email_messages_lite'].includes(name)) continue;
    assert.equal(await database.db.collection(name).countDocuments({ userId: a.userId }), 0, name);
  }
  await assert.rejects(access(join(uploadDir, a.userId, originalA.storageKey)));
  assert.equal((await api('/itr/bills/' + billB.id, 200, b)).data.fields.totalPaise, 3941);
});
