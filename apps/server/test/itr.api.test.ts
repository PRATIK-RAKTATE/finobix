import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { read } from 'xlsx';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import type { ItrBillDto } from '@finobix/contracts';
import { migrateEmailSourceRefs } from '../src/finance/email-source-ref.js';
import { financeCollections } from '../src/finance/models.js';
import type { Extracted } from '../src/finance/extraction.service.js';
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
  const receipt: Extracted = {
    isTransaction: true, direction: 'debit', amount: 75.25, currency: 'INR', occurredOn: '2025-06-20',
    merchant: 'Phone receipt', categoryId: 'shopping', accountLast4: null, institution: null, channel: 'other',
  };
  const app = await createApp({ config, env, database, blobs, brainer, extractor: {
    async fromImage() { return receipt; }, async fromText() { return receipt; }, async categorize() { return 'shopping'; },
  } });
  const server = app.app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await app.close();
    await database.db.dropDatabase();
    await database.close();
  });
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1';

  async function request(path: string, options: { token?: string; method?: string; data?: unknown; form?: FormData; headers?: Record<string, string>; signal?: AbortSignal } = {}) {
    return fetch(base + path, {
      method: options.method ?? 'GET',
      headers: { ...(options.token ? { Authorization: 'Bearer ' + options.token } : {}),
        ...(options.data !== undefined ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
      body: options.form ?? (options.data !== undefined ? JSON.stringify(options.data) : undefined),
      signal: options.signal,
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
  const expiredId = randomUUID();
  await database.db.collection<EmailAccount>('email_accounts').insertOne({
    _id: expiredId, userId: a.userId, email: 'expired@gmail.com', status: 'connected', syncStatus: 'idle',
    credentials: new CryptoService(config.encryptionSecret).encryptJson({ accessToken: 'expired', expiryDate: 1 }),
    createdAt: Date.now(), updatedAt: Date.now(),
  });
  await api('/itr/mailboxes/primary', 404, { token: a.token, method: 'PUT', data: { accountId: b.accountId } });
  await api('/itr/mailboxes/primary', 200, { token: a.token, method: 'PUT', data: { accountId: a.accountId } });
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
  const { run: scan } = (await api(`/itr/scan/status?fy=${fy}`, 200, a)).data;
  assert.equal(scan.state, 'completed');
  assert.deepEqual(scan.mailboxes.find((entry: { accountId: string }) => entry.accountId === expiredId),
    { accountId: expiredId, email: 'expired@gmail.com', status: 'failed', reason: 'reconnect' });
  assert.equal(scan.mailboxes.find((entry: { accountId: string }) => entry.accountId === a.accountId).status, 'searched');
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
  assert.match(ledger.stdout, /11825/);
  const ledgerBook = read(spawnSync('unzip', ['-p', archive, 'ledger.xlsx']).stdout, { type: 'buffer', cellNF: true });
  assert.equal(ledgerBook.Sheets.Ledger.G2.v, 118.25);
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

  const documents = new FormData();
  documents.set('fy', fy);
  const csv = [
    'HDFC Bank,,,,,', 'Account No: XX1234,,,,,', 'Opening Balance,1000.00,,,,',
    'Date,Narration,Reference,Debit,Credit,Balance',
    '2025-06-14,GOOGLE CLOUD INV-100,ABC123456,118.25,,881.75',
    '2025-06-15,GOOGLE CLOUD instalment,DEF123456,118.25,,763.50',
    'Total Debits,236.50,,,,', 'Total Credits,0.00,,,,', 'Transaction Count,2,,,,',
    'Closing Balance,763.50,,,,',
  ].join('\n');
  documents.append('files', new Blob([csv]), 'HDFC Apr.csv');
  documents.append('files', new Blob(['Tax invoice No. INV-100 for Google Cloud. 2025-06-14 Total Rs 118.25.']), 'Google invoice.txt');
  let markWorkerStarted!: () => void;
  let releaseWorker!: () => void;
  const workerStarted = new Promise<void>(resolve => { markWorkerStarted = resolve; });
  const workerReleased = new Promise<void>(resolve => { releaseWorker = resolve; });
  const worker = app.itr!.work.handle(a.userId, async () => {
    markWorkerStarted();
    await workerReleased;
  }, { worker: true });
  const queued = await (async () => {
    try {
      await Promise.race([workerStarted, worker]);
      return (await api('/itr/documents', 202, {
        token: a.token, method: 'POST', form: documents, signal: AbortSignal.timeout(5_000),
      })).data;
    } finally {
      releaseWorker();
      await worker;
    }
  })();
  assert.equal(queued.length, 2);
  assert.ok(queued.every((doc: { status: string }) => doc.status === 'uploaded'));
  await api(`/itr/documents/${queued[0].id}`, 404, b);
  await tick(14);
  const status = (await api(`/itr/documents/${queued[0].id}`, 200, a)).data;
  assert.equal(status.kind, 'statement');
  assert.equal(status.status, 'ready', status.error);
  const billStatus = (await api(`/itr/documents/${queued[1].id}`, 200, a)).data;
  assert.equal(billStatus.kind, 'bill');
  const uploaded = (await api(`/itr/bills/${billStatus.billIds[0]}`, 200, a)).data;
  assert.equal(uploaded.origin, 'upload');
  assert.equal(uploaded.uploadId, queued[1].id);
  const reviewPath = `/itr/statements/${status.statementId}/review`;
  const review = (await api(reviewPath, 200, a)).data;
  assert.equal(review.statement.verification.status, 'verified');
  assert.equal(review.statement.verification.check1.printedDebitTotalPaise, 23650);
  assert.equal(review.rows[0].verification.check2, 'agree');
  assert.equal(review.rows.length, 2);
  await api(reviewPath, 404, b);
  await post(`/itr/transactions/statement/${review.rows[0].id}/confirm`, a.token, { billIds: [billB.id] }, 404);
  // Deliberately inject a foreign tenant's stale link. Every archive lookup must still be tenant scoped.
  const matches = database.db.collection('itr_matches');
  await matches.updateOne({ userId: a.userId, transactionId: review.rows[0].id }, { $set: { status: 'confirmed', billIds: [billA.id, billB.id] } });
  await matches.updateOne({ userId: a.userId, transactionId: review.rows[1].id }, { $set: { status: 'suggested', billIds: [billA.id] } });
  const listedBills = (await api(`/itr/bills?fy=${fy}`, 200, a)).data as ItrBillDto[];
  const sources = listedBills.find(bill => bill.id === billA.id)?.sourceAmounts;
  assert.ok(sources);
  assert.deepEqual({ ...sources, statement: sources.statement.filter(payment => payment.statementId === status.statementId) }, {
    document: { amountPaise: 11825, foreignAmount: null },
    email: null,
    statement: [
      { rowId: review.rows[0].id, statementId: status.statementId, amountPaise: 11825, suggested: false },
      { rowId: review.rows[1].id, statementId: status.statementId, amountPaise: 11825, suggested: true },
    ],
  });
  assert.deepEqual((await api('/itr/bills/' + billB.id, 200, b)).data.sourceAmounts.statement, []);
  await matches.updateOne({ userId: a.userId, transactionId: review.rows[1].id }, { $set: { status: 'confirmed', billIds: [billA.id] } });
  const packPath = `/itr/statements/${status.statementId}/pack`;
  await api(packPath, 404, b);
  await api(packPath + '?include=invalid', 422, a);
  const pack = await request(packPath, a);
  assert.equal(pack.status, 200);
  assert.match(pack.headers.get('content-disposition') ?? '', /HDFC Apr\.zip/);
  const packFile = join(uploadDir, 'statement.zip');
  await writeFile(packFile, Buffer.from(await pack.arrayBuffer()));
  const names = spawnSync('unzip', ['-Z1', packFile], { encoding: 'utf8' }).stdout.trim().split('\n');
  assert.deepEqual(names, [
    'HDFC Apr/HDFC Apr.csv',
    'HDFC Apr/bills/001_2025-06-14_Google Cloud_INV-100.pdf',
    'HDFC Apr/HDFC Apr_records.xlsx',
  ]);
  assert.equal(spawnSync('unzip', ['-p', packFile, names[0]], { encoding: 'utf8' }).stdout, csv);
  assert.deepEqual(spawnSync('unzip', ['-p', packFile, names[1]]).stdout, pdfs['mail-a']);
  const book = read(spawnSync('unzip', ['-p', packFile, names[2]]).stdout, { type: 'buffer', cellNF: true });
  assert.deepEqual(book.SheetNames, ['Transactions', 'Bills without payment', 'Summary']);
  assert.equal(book.Sheets.Transactions.E2.v, 118.25);
  assert.match(book.Sheets.Transactions.E2.z, /₹/);
  assert.equal(book.Sheets.Transactions.N2.l.Target, 'bills/001_2025-06-14_Google Cloud_INV-100.pdf');
  assert.equal(book.Sheets.Transactions.N3.l.Target, book.Sheets.Transactions.N2.l.Target);

  const totalsOff = new FormData();
  totalsOff.set('fy', fy);
  totalsOff.set('files', new Blob([csv.replace('Transaction Count,2', 'Transaction Count,3')]), 'needs-review.csv');
  const [wrongCount] = (await api('/itr/documents', 202, { token: a.token, method: 'POST', form: totalsOff })).data;
  await tick(6);
  const inReview = (await api(`/itr/documents/${wrongCount.id}`, 200, a)).data;
  assert.equal(inReview.status, 'needs_review');
  const checkPath = `/itr/statements/${inReview.statementId}`;
  const discrepancy = (await api(checkPath + '/review', 200, a)).data;
  assert.equal(discrepancy.statement.verification.status, 'needs_review');
  assert.equal(discrepancy.totals.high, 0);
  await post(checkPath + '/accept-verification', b.token, { revision: discrepancy.statement.verification.revision, issues: ['printed_transaction_count'] }, 404);
  await post(checkPath + '/accept-verification', a.token, { revision: randomUUID(), issues: ['printed_transaction_count'] }, 409);
  const accepted = (await post(checkPath + '/accept-verification', a.token, {
    revision: discrepancy.statement.verification.revision, issues: ['printed_transaction_count'],
  })).data;
  assert.equal(accepted.verification.status, 'verified');
  const gmailRequestsBeforeMatching = remoteRequests.length;
  await post(checkPath + '/search-email', a.token, { consent: false }, 422);
  await tick(6);
  assert.equal(remoteRequests.length, gmailRequestsBeforeMatching, 'accepting verification does not authorize Gmail');


  const multiPdf = await PDFDocument.create();
  const font = await multiPdf.embedFont(StandardFonts.Helvetica);
  for (const line of [
    'Tax Invoice No. INV-100 Google Cloud 2025-06-14 Total Rs 118.25',
    'Tax Invoice No. INV-200 SecondReceipt 2025-06-14 Total Rs 39.41',
  ]) multiPdf.addPage().drawText(line, { x: 25, y: 750, font });
  const combined = new FormData();
  combined.set('fy', fy);
  combined.set('files', new Blob([new Uint8Array(await multiPdf.save())], { type: 'application/pdf' }), 'multi.pdf');
  const [toSplit] = (await api('/itr/documents', 202, { token: a.token, method: 'POST', form: combined })).data;
  await tick(10);
  const split = (await api(`/itr/documents/${toSplit.id}`, 200, a)).data;
  assert.equal(split.billIds.length, 2, split.error);
  for (const [index, id] of split.billIds.entries()) {
    const bill = (await api(`/itr/bills/${id}`, 200, a)).data;
    assert.deepEqual(bill.pages, { from: index + 1, to: index + 1 });
    const slice = await request(`/itr/bills/${id}/file`, a);
    assert.equal((await PDFDocument.load(await slice.arrayBuffer())).getPageCount(), 1);
  }

  const photo = new FormData();
  photo.set('file', new Blob([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')], { type: 'image/png' }), 'receipt.png');
  const capture = (await api('/captures/image', 202, { token: a.token, method: 'POST', form: photo })).data;
  await app.finance.runWorkerOnce();
  const processed = (await api('/captures/' + capture.id, 200, a)).data;
  assert.equal(processed.status, 'done');
  await tick(6);
  const recentDocuments = (await api('/itr/documents', 200, a)).data;
  const phoneDocument = recentDocuments.find((item: { origin: string }) => item.origin === 'capture');
  assert.ok(phoneDocument);
  const phoneBill = (await api(`/itr/bills/${phoneDocument.billIds[0]}`, 200, a)).data;
  assert.equal(phoneBill.transactionId, processed.transactionId);
  assert.equal(phoneBill.foundIn, 'Phone capture');
  await api(`/itr/documents/${phoneDocument.id}`, 404, b);

  const otherStatement = new FormData();
  otherStatement.set('fy', fy);
  otherStatement.set('file', new Blob([
    'HDFC Bank,Account No XX5678,,,\nOpening Balance,100.00,,,\nDate,Narration,Debit,Credit,Balance\n' +
    '2025-06-14,GOOGLE CLOUD INV-200,39.41,,60.59\nClosing Balance,60.59,,,',
  ]), 'card.csv');
  const other = (await api('/itr/statements', 202, { token: b.token, method: 'POST', form: otherStatement })).data;
  await tick(8);
  const high = (await api(`/itr/statements/${other.id}/review`, 200, b)).data;
  assert.equal(high.rows[0].band, 'high');
  assert.equal(high.rows[0].bestInvoice.foundIn, 'mail-b@gmail.com');
  assert.deepEqual((await post(`/itr/statements/${other.id}/confirm-all-high`, b.token)).data, { confirmed: 1, skipped: [] });
  assert.equal((await api(`/itr/statements/${other.id}/review`, 200, b)).data.rows[0].match.status, 'confirmed');

  const alert = {
    id: 'gmail-legacy',
    fromEmail: 'alerts@hdfcbank.net',
    subject: 'You have done a UPI txn',
    text: 'Rs.499.00 has been debited from account **4321 to VPA zomato@hdfcbank ZOMATO on 14-06-25. UPI transaction reference number is 499912345678.',
    date: Date.parse(occurredAt),
  };
  assert.equal((await app.finance.ingestEmails(a.userId, [alert])).transactions, 1);
  const finance = await financeCollections(database.db);
  await migrateEmailSourceRefs(database.db, finance);
  assert.equal(await finance.rawMessages.countDocuments({ userId: a.userId, sourceRef: 'legacy:gmail-legacy' }), 1);
  assert.equal(await finance.transactions.countDocuments({ userId: a.userId, sourceRef: 'legacy:gmail-legacy' }), 1);
  // The first mailbox to re-deliver a legacy message claims the stored record: no second copy, no second AI call.
  assert.equal((await app.finance.ingestEmails(a.userId, [alert], a.accountId)).alreadyReceived, 1);
  assert.equal(await finance.rawMessages.countDocuments({ userId: a.userId, sourceRef: 'legacy:gmail-legacy' }), 0);
  assert.equal(await finance.transactions.countDocuments({ userId: a.userId, sourceRef: a.accountId + ':gmail-legacy' }), 1);
  assert.equal((await app.finance.ingestEmails(a.userId, [alert], expiredId)).duplicates, 1);
  assert.equal((await app.finance.ingestEmails(a.userId, [{ ...alert,
    text: alert.text.replace('Rs.499.00', 'Rs.799.00').replace('499912345678', '799912345678'),
  }], expiredId)).alreadyReceived, 1);
  assert.equal(await finance.rawMessages.countDocuments({ userId: a.userId, sourceRef: { $in: [a.accountId + ':gmail-legacy', expiredId + ':gmail-legacy'] } }), 2);

  const exported = (await api('/me/export', 200, a)).data;
  assert.ok(exported.itrBills.some((bill: { id: string }) => bill.id === billA.id));
  assert.ok(exported.itrStatementTransactions.some((transaction: { id: string }) => transaction.id === row.id));
  assert.doesNotMatch(JSON.stringify(exported), /storageKey|ciphertext|ABCDE1234F/);
  await api('/me', 204, { method: 'DELETE', token: a.token, data: { password: 'example-password' } });
  for (const { name } of await database.db.listCollections().toArray()) {
    if (!name.startsWith('itr_') && !['email_attachments', 'email_messages_lite'].includes(name)) continue;
    assert.equal(await database.db.collection(name).countDocuments({ userId: a.userId }), 0, name);
  }
  await assert.rejects(access(join(uploadDir, a.userId, originalA.storageKey)));
  assert.equal((await api('/itr/bills/' + billB.id, 200, b)).data.fields.totalPaise, 3941);
});
