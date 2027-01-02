import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { after, before, describe, test } from 'node:test';
import { MAX_STATEMENT_BYTES } from '@finobix/constants';
import Ajv2020 from 'ajv/dist/2020.js';
import { parse as parseYaml } from 'yaml';
import { createApp, type FinobixApp } from '../src/app.js';
import { createBrainer } from '../src/brainer/index.js';
import { BrainerExtractor, type Extracted, type Extractor } from '../src/finance/extraction.service.js';
import type { Brainer } from '../src/brainer/index.js';
import { AiSettingsService } from '../src/finance/ai-settings.service.js';
import { FREE_MODELS, FreeAi } from '../src/shared/free-ai.js';
import { IngestService } from '../src/finance/ingest.service.js';
import { financeCollections } from '../src/finance/models.js';
import { CryptoService } from '../src/email/services/crypto.service.js';
import { legacyItrData } from '../src/itr/legacy-data.js';
import { RetentionService } from '../src/finance/retention.service.js';
import { createBlobStore } from '../src/shared/blob-store.js';
import { loadConfig } from '../src/shared/config.js';
import { connectDatabase, type Database } from '../src/shared/db.js';
import { buildPdf } from './itr/pdf.js';

/**
 * End-to-end API tests against a real MongoDB.
 * Run: FINOBIX_TEST_MONGODB_URI=mongodb://127.0.0.1:27027 pnpm --filter @finobix/server test
 */
const uri = process.env.FINOBIX_TEST_MONGODB_URI;
const freeModels = [...new Set(Object.values(FREE_MODELS).flat().map((m) => m.id))];
let freePrice = '0';
let freeNow = Date.now();

/** Deterministic stand-in for Brainer so tests don't call a model. */
class FakeExtractor implements Extractor {
  calls: string[] = [];
  result: Extracted = {
    isTransaction: true,
    direction: 'debit',
    amount: 349.5,
    currency: 'INR',
    occurredOn: '2026-11-20',
    merchant: 'Swiggy',
    categoryId: 'food',
    accountLast4: null,
    institution: null,
    channel: 'upi',
  };
  async fromText(text: string) {
    this.calls.push(`text:${text.slice(0, 30)}`);
    return this.result;
  }
  async fromImage(image: Buffer, contentType: string) {
    this.calls.push(`image:${contentType}:${image.length}`);
    return { ...this.result, merchant: 'DMart', categoryId: 'groceries', amount: 1250 };
  }
  async categorize() {
    this.calls.push('categorize');
    return 'shopping';
  }
}

describe('Finobix API', { skip: !uri && 'set FINOBIX_TEST_MONGODB_URI to run API tests' }, () => {
  let database: Database;
  let finobix: FinobixApp;
  let blobs: ReturnType<typeof createBlobStore>;
  let base: string;
  let close: () => Promise<void>;
  const extractor = new FakeExtractor();
  let uploadDir: string;
  /** Users with automatic bill matching; tests add theirs. */
  let autoMatching: string[];
  const dbName = `finobix_test_${Date.now()}`;
  const masterPassword = 'correct horse master password 8f3a1c';

  before(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), 'finobix-test-'));
    const env = {
      MONGODB_URI: uri,
      MONGODB_DATABASE: dbName,
      LOCAL_STORAGE_DIR: uploadDir,
      WEB_APP_URL: 'http://localhost:5173',
      ADMIN_EMAILS: 'boss@example.com',
      MASTER_PASSWORD_ENABLED: 'true',
      MASTER_PASSWORD: masterPassword,
      BILL_MATCHING: 'user-id-list',
    };
    const config = loadConfig(env);
    autoMatching = config.billMatching as string[];
    database = await connectDatabase(config.mongoUri, config.mongoDatabase);
    const { brainer, close: closeBrainer } = await createBrainer({ BRAINER_MODE: 'memory' });
    blobs = createBlobStore(env, { production: false, localDir: uploadDir });
    finobix = await createApp({
      config,
      env,
      database,
      brainer,
      blobs,
      extractor,
      billVerifier: null,
      freeAi: new FreeAi({
        key: undefined,
        fetcher: (async (url: string) => Response.json({
          data: url.endsWith('/endpoints/zdr')
            ? freeModels.map((model_id) => ({ model_id }))
            : freeModels.map((id) => ({ id, pricing: { prompt: freePrice, completion: '0' }, endpoints: [id.startsWith('perplexity/') ? '/api/v1/decisions' : '/api/v1/chat/completions'] })),
        })) as unknown as typeof fetch,
        now: () => freeNow,
      }),
    });
    const server = finobix.app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = async () => {
      server.close();
      await finobix.close();
      await closeBrainer();
      await database.db.dropDatabase();
      await database.close();
      await rm(uploadDir, { recursive: true, force: true });
    };
  });

  after(async () => close?.());

  async function call(method: string, path: string, options: { token?: string; body?: unknown; headers?: Record<string, string>; form?: FormData } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
      body: options.form ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : undefined };
  }

  async function register(email: string) {
    const res = await call('POST', '/v1/auth/register', { body: { email, password: 'correct horse battery', name: 'Test' } });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    return res.json.data.accessToken as string;
  }

  /** Signs in an account a test before may have created, or creates it. */
  async function signIn(email: string) {
    const res = await call('POST', '/v1/auth/login', { body: { email, password: 'correct horse battery' } });
    return res.status === 200 ? res.json.data.accessToken as string : register(email);
  }

  let token: string;
  const at = Date.parse('2026-11-20T10:30:00+05:30');

  test('finance accounts: only the last 4 digits, private to the user, and exported without the password', async () => {
    const [mine, theirs] = [await signIn('accounts-a@example.com'), await signIn('accounts-b@example.com')];
    const body = { institution: 'HDFC Bank', kind: 'bank', last4: '2222' };
    assert.equal((await call('POST', '/v1/finance-accounts', { token: mine, body: { ...body, last4: '50100012342222' } })).status, 422);
    const made = await call('POST', '/v1/finance-accounts', { token: mine, body });
    assert.equal(made.status, 201);
    assert.equal(made.json.data.institution, 'HDFC');
    const path = `/v1/finance-accounts/${made.json.data.id}`;
    assert.equal((await call('PUT', `${path}/statement-password`, { token: mine, body: { password: 'secret-pdf' } })).json.data.hasStatementPassword, true);
    assert.deepEqual((await call('GET', '/v1/finance-accounts', { token: theirs })).json.data, []);
    for (const [method, url, b] of [['PATCH', path, { name: 'x' }], ['DELETE', path, undefined], ['PUT', `${path}/statement-password`, { password: 'x' }]] as const) {
      assert.equal((await call(method, url, { token: theirs, body: b })).status, 404);
    }
    const exported = JSON.stringify((await call('GET', '/v1/me/export', { token: mine })).json);
    assert.ok(exported.includes(made.json.data.id) && !exported.includes('secret-pdf') && !exported.includes('ciphertext'));
    assert.equal((await call('GET', '/v1/finance-accounts/gaps', { token: mine })).status, 200);
    assert.equal((await call('GET', '/v1/finance-accounts/suggestions', { token: mine })).status, 200);
    assert.equal((await call('DELETE', path, { token: mine })).status, 204);
  });

  test('live responses match the OpenAPI contract', async () => {
    const spec = parseYaml(await readFile(new URL('../../../docs/api/finobix.openapi.yaml', import.meta.url), 'utf8'));
    const validator = new Ajv2020({ strict: false, validateFormats: false });
    const registered = await call('POST', '/v1/auth/register', { body: { email: 'contract@example.com', password: 'correct horse battery' } });
    const token = registered.json.data.accessToken;
    const check = (method: string, path: string, response: Awaited<ReturnType<typeof call>>, status: number) => {
      assert.equal(response.status, status);
      const operation = spec.paths[path][method.toLowerCase()];
      const responseSpec = operation.responses[status];
      const documented = responseSpec.$ref ? spec.components.responses.Problem : responseSpec;
      const mediaType = response.headers.get('content-type')?.split(';')[0];
      assert.ok(mediaType && documented.content[mediaType], `Undocumented response type for ${method} ${path}`);
      const schema = documented.content[mediaType].schema;
      const validate = validator.compile({ ...schema, components: { schemas: spec.components.schemas } });
      assert.ok(validate(response.json), validator.errorsText(validate.errors));
    };
    check('POST', '/auth/register', registered, 201);
    check('GET', '/categories', await call('GET', '/v1/categories'), 200);
    check('GET', '/transactions', await call('GET', '/v1/transactions', { token }), 200);
    check('GET', '/transactions', await call('GET', '/v1/transactions'), 401);
    check('POST', '/sms/receipts', await call('POST', '/v1/sms/receipts', {
      token, body: { deviceId: 'contract-phone', messages: [{ id: '1', address: 'VM-HDFCBK', body: 'OTP 123456', date: at }] },
    }), 202);
    check('POST', '/category-rules', await call('POST', '/v1/category-rules', {
      token, body: { matchValue: 'A payee', categoryId: 'food' },
    }), 200);
    check('POST', '/category-rules', await call('POST', '/v1/category-rules', {
      token, body: { matchValue: '', categoryId: 'food' },
    }), 422);
    check('GET', '/statements', await call('GET', '/v1/statements', { token }), 200);
    await database.db.collection('ai_calls').insertOne({
      _id: 'contract-call', userId: registered.json.data.user.id, requestId: 'r', kind: 'sms', subjectType: 'raw_message', subjectId: 's', capability: 'decisions', tier: 'low',
      status: 'success', errorCode: null, errorMessage: null, model: 'test/model', provider: 'Test', inputTokens: 1, outputTokens: 1, costUsd: 0.01, latencyMs: 1,
      input: null, output: null, createdAt: new Date(),
    } as never);
    check('GET', '/ai/calls', await call('GET', '/v1/ai/calls', { token }), 200);
    check('GET', '/ai/calls/{id}', await call('GET', '/v1/ai/calls/contract-call', { token }), 200);
    check('GET', '/ai/summary', await call('GET', '/v1/ai/summary', { token }), 200);
    check('GET', '/me/export', await call('GET', '/v1/me/export', { token }), 200);
  });

  test('statement rows: bills are found, rechecked, searched and chosen only by the owner', async () => {
    const token = await register('bills@example.com');
    const other = await register('bills-other@example.com');
    const userId = (await call('GET', '/v1/me', { token })).json.data.id as string;
    const db = database.db;
    const sid = 'b'.repeat(64);
    await db.collection('statement_uploads').insertOne({
      _id: sid, userId, filename: 'card.pdf', sizeBytes: 1, saved: true, createdAt: new Date(),
      extraction: { status: 'verified', pagesTotal: 1, pagesRead: 1, rowCount: 2, flaggedRows: 0, meta: { institution: 'X', accountLast4: '1111', kind: 'credit_card', periodFrom: null, periodTo: null, openingPaise: null, closingPaise: null }, totals: null, problems: [], error: null, waits: 0, claimToken: null, claimUntil: null, startedAt: null, finishedAt: new Date(), updatedAt: new Date() },
    } as never);
    await db.collection('statement_rows').insertMany([
      { _id: `${sid}:0`, userId, statementId: sid, index: 0, page: 1, date: '2026-10-05', narration: 'GOODSTORE', ref: null, direction: 'debit', amountPaise: 100000, balancePaise: null, flags: [] },
      { _id: `${sid}:1`, userId, statementId: sid, index: 1, page: 1, date: '2026-10-06', narration: 'PAYMENT', ref: null, direction: 'credit', amountPaise: 100000, balancePaise: null, flags: [] },
    ] as never[]);
    const mailDoc = (id: string, subject: string, days: number) => ({
      _id: id, userId, accountId: 'acc', gmailId: id, from: 'shop@goodstore.in', fromEmail: 'shop@goodstore.in', subject, textHead: 'Total ₹1,000.00',
      date: new Date(Date.parse('2026-10-05T10:00:00Z') + days * 86_400_000), mailType: 'invoice', summary: null, extract: null,
      attachments: [{ id: 'a1', filename: 'invoice.pdf', mimeType: 'application/pdf', size: 10, status: 'stored', storageKey: 'k' }],
      match: { v: 1, amounts: [100000], refs: [], attachmentAmounts: [{ id: 'a1', amounts: [100000] }], last4: [], domain: 'goodstore.in', links: [], indexedAt: new Date() },
    });
    await db.collection('mail_messages').insertMany([mailDoc('mail-1', 'Your invoice', 1), mailDoc('mail-2', 'Old invoice', -60)] as never[]);

    const base = `/v1/statements/${sid}/rows/0`;
    autoMatching.push(userId);
    assert.equal((await call('GET', `${base}/bills`, { token: other })).status, 404);
    assert.equal((await call('POST', `/v1/statements/${sid}/rows/1/recheck`, { token })).status, 422);
    const rechecked = await call('POST', `${base}/recheck`, { token });
    assert.equal(rechecked.status, 200);
    assert.deepEqual(rechecked.json.data.map((b: { mail: { subject: string } }) => b.mail.subject), ['Your invoice']);
    const rows = (await call('GET', `/v1/statements/${sid}/rows`, { token })).json.data;
    assert.equal(rows[0].bill.state, 'possible');
    assert.equal(rows[0].bill.best.attachmentId, 'a1');
    assert.equal(rows[1].bill, null);

    // Research: the old invoice is outside the automatic window, but a search with wider dates finds it.
    const found = await call('GET', `${base}/search?q=old+invoice&from=2026-07-01&to=2026-10-31`, { token });
    assert.equal(found.status, 200);
    assert.ok(found.json.data.some((h: { mailId: string }) => h.mailId === 'mail-2'), JSON.stringify(found.json.data));
    const picked = await call('POST', `${base}/bills`, { token, body: { mailId: 'mail-2', attachmentId: 'a1' } });
    assert.equal(picked.status, 201);
    const chosen = picked.json.data.find((b: { mailId: string }) => b.mailId === 'mail-2');
    assert.equal(chosen.status, 'confirmed');
    assert.equal(chosen.decidedBy, 'user');
    assert.equal((await call('POST', `${base}/bills`, { token: other, body: { mailId: 'mail-2' } })).status, 404);

    // A recheck keeps the user's choice; rejecting the other candidate sticks too.
    const auto = picked.json.data.find((b: { mailId: string }) => b.mailId === 'mail-1');
    assert.equal((await call('POST', `${base}/bills/${encodeURIComponent(auto.id)}`, { token, body: { decision: 'reject' } })).status, 200);
    const again = (await call('POST', `${base}/recheck`, { token })).json.data;
    assert.equal(again.find((b: { mailId: string }) => b.mailId === 'mail-2').status, 'confirmed');
    assert.equal(again.find((b: { mailId: string }) => b.mailId === 'mail-1').status, 'rejected');
    assert.equal((await call('GET', `/v1/statements/${sid}/rows`, { token })).json.data[0].bill.state, 'found');
    assert.equal((await call('POST', `/v1/statements/${sid}/match`, { token })).status, 202);

    // Matching off or hidden: search, save and decide still work, but nothing automatic is sent or started.
    autoMatching.splice(autoMatching.indexOf(userId), 1);
    await db.collection('statement_row_bills').updateOne({ mailId: 'mail-1' }, { $set: { status: 'confirmed', decidedBy: 'rules' } });
    await db.collection('statement_row_bills').deleteOne({ mailId: 'mail-2' });
    const seen = async () => (await call('GET', `${base}/bills`, { token })).json.data.map((b: { mailId: string; status: string }) => [b.mailId, b.status]);
    const firstRow = async () => (await call('GET', `/v1/statements/${sid}/rows`, { token })).json.data[0].bill;
    assert.deepEqual(await seen(), []);
    const hidden = await firstRow();
    assert.deepEqual([hidden.state, hidden.best, hidden.candidates, hidden.funnel, hidden.checkedAt], ['not_checked', null, 0, null, null]);
    assert.equal((await call('GET', `/v1/statements/${sid}`, { token })).json.data.bills, null);
    assert.equal((await call('POST', `${base}/recheck`, { token })).status, 403);
    assert.equal((await call('POST', `/v1/statements/${sid}/match`, { token })).status, 403);
    assert.deepEqual((await call('GET', `/v1/statements/${sid}/split-suggestions`, { token })).json.data, []);
    const hit = (await call('GET', `${base}/search?q=old+invoice&from=2026-07-01&to=2026-10-31&amountPaise=100000`, { token })).json.data;
    assert.deepEqual(hit.map((h: { mailId: string; foundInPdf: boolean }) => [h.mailId, h.foundInPdf]), [['mail-2', false]]);
    assert.equal((await call('POST', `${base}/bills`, { token, body: { mailId: 'mail-2' } })).status, 201);
    assert.deepEqual(await seen(), [['mail-2', 'confirmed']], 'the hidden automatic bill it replaced is not shown');
    assert.equal((await firstRow()).state, 'found');
  });

  test('the prepared bills report downloads only for its owner', async () => {
    const token = await register('report@example.com');
    const other = await register('report-other@example.com');
    const userId = (await call('GET', '/v1/me', { token })).json.data.id as string;
    assert.equal((await call('GET', '/v1/statements/report', { token })).json.data, null);
    assert.equal((await call('GET', '/v1/statements/report/file', { token })).status, 404);
    const zip = Buffer.from('PK\u0003\u0004 test zip');
    await blobs.put(userId, 'statements/report/bills-report.zip', zip, 'application/zip');
    await database.db.collection('statement_reports').insertOne({ _id: userId, userId, storageKey: 'statements/report/bills-report.zip', filename: 'statements.zip', sizeBytes: zip.length, createdAt: new Date() } as never);
    const meta = await call('GET', '/v1/statements/report', { token });
    assert.equal(meta.json.data.filename, 'statements.zip');
    assert.equal(meta.json.data.sizeBytes, zip.length);
    const file = await fetch(`${base}/v1/statements/report/file`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-disposition') ?? '', /statements\.zip/);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), zip);
    assert.equal((await call('GET', '/v1/statements/report', { token: other })).json.data, null);
    assert.equal((await call('GET', '/v1/statements/report/file', { token: other })).status, 404);
  });

  test('statement PDFs are saved privately, paginated and removed with the account', async () => {
    const token = await register('statements@example.com');
    const other = await register('another-statement-owner@example.com');
    const userId = (await call('GET', '/v1/me', { token })).json.data.id as string;
    const pdf = buildPdf('BT /F1 10 Tf 10 250 Td (Statement of account) Tj ET', 'test-password');
    const form = (filename: string, bytes: Uint8Array<ArrayBuffer>) => {
      const data = new FormData();
      data.append('filename', filename);
      data.append('file', new Blob([bytes], { type: 'application/pdf' }), filename);
      return data;
    };
    const upload = (filename: string, bytes: Uint8Array<ArrayBuffer>) =>
      call('POST', '/v1/statements', { token, form: form(filename, bytes) });
    assert.equal((await call('GET', '/v1/statements')).status, 401);
    assert.equal((await upload('fake.pdf', new Uint8Array([1, 2, 3]))).status, 415);

    const accepted = await Promise.all([
      upload('मार्च 2026.pdf', new Uint8Array(pdf)),
      upload('मार्च 2026.pdf', new Uint8Array(pdf)),
    ]);
    assert.deepEqual(accepted.map((r) => r.status).sort(), [200, 201]);
    const [{ json, headers }] = accepted;
    const statement = json.data;
    assert.deepEqual(accepted[1].json.data, statement);
    assert.equal(statement.filename, 'मार्च 2026.pdf');
    assert.equal(statement.sizeBytes, pdf.length);

    const maximum = new Uint8Array(MAX_STATEMENT_BYTES);
    maximum.set(pdf);
    const atLimit = await upload('at-limit.pdf', maximum);
    assert.equal(atLimit.status, 201);
    const oversized = new Uint8Array(MAX_STATEMENT_BYTES + 1);
    oversized.set(pdf);
    assert.equal((await upload('too-big.pdf', oversized)).status, 413);

    const page = (await call('GET', '/v1/statements?limit=1', { token })).json;
    assert.equal(page.data.length, 1);
    assert.equal(page.meta.pagination.hasMore, true);
    const next = (await call('GET', `/v1/statements?limit=1&cursor=${page.meta.pagination.nextCursor}`, { token })).json;
    assert.deepEqual([page.data[0].id, next.data[0].id].sort(), [statement.id, atLimit.json.data.id].sort());
    assert.equal(next.meta.pagination.hasMore, false);
    assert.deepEqual((await call('GET', '/v1/statements', { token: other })).json.data, []);

    const file = headers.get('location')!;
    const downloaded = await fetch(base + file, { headers: { Authorization: `Bearer ${token}` } });
    assert.match(downloaded.headers.get('content-type') ?? '', /^application\/pdf/);
    assert.match(downloaded.headers.get('content-disposition') ?? '', /^attachment/);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), pdf);
    assert.equal((await call('GET', file, { token: other })).status, 404);

    const account = await call('GET', '/v1/me/export', { token });
    assert.equal(account.json.data.statementUploads.length, 2);
    assert.equal(await database.db.collection('ai_calls').countDocuments({ userId }), 0);
    assert.equal((await call('DELETE', '/v1/me', { token, body: { password: 'correct horse battery' } })).status, 204);
    assert.equal(await database.db.collection('statement_uploads').countDocuments({ userId }), 0);
    await assert.rejects(access(join(uploadDir, userId, 'statements', `${statement.id}.pdf`)), { code: 'ENOENT' });
  });

  test('register, login, me and errors use problem+json', async () => {
    token = await register('Asha@Example.com');
    const dup = await call('POST', '/v1/auth/register', { body: { email: 'asha@example.com', password: 'another password' } });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.code, 'USER_ALREADY_EXISTS');
    assert.match(dup.headers.get('content-type') ?? '', /application\/problem\+json/);

    const bad = await call('POST', '/v1/auth/login', { body: { email: 'asha@example.com', password: 'wrong password' } });
    assert.equal(bad.status, 401);
    assert.equal(bad.json.code, 'INVALID_CREDENTIALS');

    const login = await call('POST', '/v1/auth/login', { body: { email: 'asha@example.com', password: 'correct horse battery', client: 'android' } });
    assert.equal(login.status, 200);
    assert.match(login.json.data.accessToken, /^fbx_/);

    const me = await call('GET', '/v1/me', { token });
    assert.equal(me.json.data.email, 'asha@example.com');

    const anon = await call('GET', '/v1/transactions');
    assert.equal(anon.status, 401);
    assert.equal(anon.json.code, 'AUTHENTICATION_REQUIRED');

    const invalid = await call('POST', '/v1/auth/register', { body: { email: 'not-an-email', password: 'short' } });
    assert.equal(invalid.status, 422);
    assert.deepEqual(invalid.json.errors.map((e: { pointer: string }) => e.pointer).sort(), ['/email', '/password']);
  });

  test('master password logs in only, is audited, and cannot change or delete the account', async () => {
    const email = 'master-target@example.com';
    const own = await register(email);

    const wrong = await call('POST', '/v1/auth/login', { body: { email, password: 'not the master password' } });
    assert.equal(wrong.status, 401);

    const login = await call('POST', '/v1/auth/login', {
      body: { email, password: masterPassword, client: 'web', deviceName: 'support' },
    });
    assert.equal(login.status, 200);
    const master = login.json.data.accessToken as string;
    assert.equal((await call('GET', '/v1/me', { token: master })).json.data.email, email);

    // The user's own password keeps working.
    const normal = await call('POST', '/v1/auth/login', { body: { email, password: 'correct horse battery' } });
    assert.equal(normal.status, 200);

    // The master password is not the user's password for destructive actions.
    const changed = await call('POST', '/v1/me/password', {
      token: master, body: { currentPassword: masterPassword, newPassword: 'brand new password' },
    });
    assert.equal(changed.status, 401);
    const deleted = await call('DELETE', '/v1/me', { token: master, body: { password: masterPassword } });
    assert.equal(deleted.status, 401);

    const userId = (await call('GET', '/v1/me', { token: master })).json.data.id as string;
    const audit = await database.db.collection('auth_audit').findOne({ userId });
    assert.equal(audit?.email, email);
    assert.equal(audit?.client, 'web');
    assert.equal(audit?.deviceName, 'support');

    assert.equal((await call('DELETE', '/v1/me', { token: own, body: { password: 'correct horse battery' } })).status, 204);
    assert.equal(await database.db.collection('auth_audit').countDocuments({ userId }), 0);
  });

  test('categories are public', async () => {
    const res = await call('GET', '/v1/categories');
    assert.equal(res.status, 200);
    assert.ok(res.json.data.some((c: { id: string }) => c.id === 'food'));
  });

  test('SMS batch: parses, de-duplicates, drops OTPs, and is safe to resend', async () => {
    const messages = [
      { id: '101', address: 'VM-HDFCBK', body: 'Sent Rs.250.00 From HDFC Bank A/C *4321 To swiggy@ybl On 20/11/26 Ref 432198765432 Avl Bal Rs 9,750.00', date: at },
      { id: '102', address: 'VM-HDFCBK', body: '123456 is your OTP for txn of Rs 500. Do not share.', date: at },
      { id: '103', address: 'JM-HDFCBK', body: 'Rs.250.00 debited from A/c XX4321 to swiggy@ybl UPI Ref 432198765432', date: at + 30_000 },
      { id: '104', address: 'VK-KOTAKB', body: 'Rs 85,000.00 credited to your Kotak A/c XX7788 on 20-11-2026 by NEFT from ACME PVT LTD SALARY NOV. Avl bal Rs 1,02,345.00', date: at + 60_000 },
    ];
    const first = await call('POST', '/v1/sms/batch', { token, body: { deviceId: 'device-1', messages } });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.deepEqual(first.json.data, { received: 4, transactions: 2, alreadyReceived: 0, duplicates: 1, ignored: 1, queuedForAi: 0 });

    const again = await call('POST', '/v1/sms/batch', { token, body: { deviceId: 'device-1', messages } });
    assert.deepEqual(again.json.data, { received: 4, transactions: 0, alreadyReceived: 3, duplicates: 0, ignored: 1, queuedForAi: 0 });

    const balances = await call('GET', '/v1/balances', { token });
    assert.deepEqual(
      balances.json.data.map((b: { institution: string; balancePaise: number }) => [b.institution, b.balancePaise]).sort(),
      [['HDFC', 975000], ['KOTAK', 10234500]],
    );
  });

  test('SMS receipts persist once before asynchronous classification', async () => {
    const owner = await register('receipts@example.com');
    const message = { id: '1', address: 'VM-HDFCBK', body: 'Rs.250.00 debited from A/c XX4321 Avl Bal Rs 9750', date: at };
    const messages = [message, { ...message, id: '2', body: 'OTP 654321 for Rs 300' },
      { ...message, id: '3', address: '+919000000000', body: 'Please send Rs 200' }];
    const submit = () => call('POST', '/v1/sms/receipts', { token: owner, body: { deviceId: 'import-phone', messages } });
    const oversized = await call('POST', '/v1/sms/receipts', { token: owner,
      body: { deviceId: 'import-phone', messages: Array(26).fill(message) } });
    assert.equal(oversized.status, 422);
    for (let attempt = 0; attempt < 2; attempt++) {
      const receipt = await submit();
      assert.equal(receipt.status, 202);
      assert.deepEqual(receipt.json.data, { acknowledged: ['1'], excluded: ['2', '3'] });
    }
    const list = () => call('GET', '/v1/transactions', { token: owner });
    assert.equal((await list()).json.data.length, 0);
    await finobix.finance.runWorkerOnce();
    const rows = (await list()).json.data;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].amountPaise, 25000);
    assert.equal((await call('GET', '/v1/balances', { token: owner })).json.data[0].balancePaise, 975000);
    assert.equal((await submit()).status, 202);
    await finobix.finance.runWorkerOnce();
    assert.equal((await list()).json.data.length, 1);
  });

  test('transactions list with cursor pagination and filters', async () => {
    const page1 = await call('GET', '/v1/transactions?limit=1', { token });
    assert.equal(page1.json.data.length, 1);
    assert.equal(page1.json.meta.pagination.hasMore, true);
    assert.equal(page1.json.data[0].categoryId, 'salary'); // newest first

    const page2 = await call('GET', `/v1/transactions?limit=1&cursor=${page1.json.meta.pagination.nextCursor}`, { token });
    assert.equal(page2.json.data[0].counterparty, 'swiggy@ybl');
    assert.equal(page2.json.meta.pagination.hasMore, false);

    const debits = await call('GET', '/v1/transactions?direction=debit&from=2026-11-01&to=2026-12-01', { token });
    assert.equal(debits.json.data.length, 1);
    assert.equal(debits.json.data[0].amountPaise, 25000);
  });

  test('manual entry is idempotent with Idempotency-Key', async () => {
    const body = { direction: 'debit', amountPaise: 12000, occurredAt: '2026-11-21T09:00:00+05:30', counterparty: 'Chai stall', categoryId: 'food', note: 'cash' };
    const headers = { 'Idempotency-Key': 'manual-key-0001' };
    const created = await call('POST', '/v1/transactions', { token, body, headers });
    assert.equal(created.status, 201);
    assert.equal(created.json.data.source, 'manual');
    assert.equal(created.json.data.categorySource, 'user');
    assert.equal(created.headers.get('location'), `/v1/transactions/${created.json.data.id}`);

    const replay = await call('POST', '/v1/transactions', { token, body, headers });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.data.id, created.json.data.id);

    const conflict = await call('POST', '/v1/transactions', { token, body: { ...body, amountPaise: 99 }, headers });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.code, 'IDEMPOTENCY_CONFLICT');
  });

  test('category override; bank amounts are read-only', async () => {
    const list = await call('GET', '/v1/transactions?source=sms&direction=debit', { token });
    const id = list.json.data[0].id;
    const patched = await call('PATCH', `/v1/transactions/${id}`, { token, body: { categoryId: 'groceries', note: 'team lunch' } });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.data.categoryId, 'groceries');
    assert.equal(patched.json.data.categorySource, 'user');

    const readOnly = await call('PATCH', `/v1/transactions/${id}`, { token, body: { amountPaise: 1 } });
    assert.equal(readOnly.status, 422);
  });

  test('text capture goes through AI extraction, is counted at once and can be corrected', async () => {
    const res = await call('POST', '/v1/captures/text', { token, body: { text: 'Your Swiggy order total is ₹349.50, paid via UPI' } });
    assert.equal(res.status, 202);
    assert.equal(res.json.data.status, 'pending');
    await finobix.finance.runWorkerOnce();

    const capture = await call('GET', `/v1/captures/${res.json.data.id}`, { token });
    assert.equal(capture.json.data.status, 'done');
    const tx = await call('GET', `/v1/transactions/${capture.json.data.transactionId}`, { token });
    assert.equal(tx.json.data.amountPaise, 34950);
    assert.deepEqual([tx.json.data.status, tx.json.data.confirmedBy], ['confirmed', 'auto']);
    assert.equal(tx.json.data.source, 'text');

    const confirmed = await call('PATCH', `/v1/transactions/${tx.json.data.id}`, { token, body: { amountPaise: 35000 } });
    assert.equal(confirmed.json.data.categorySource, 'user', 'a corrected record is not read over again');
    const byUser = await call('PATCH', `/v1/transactions/${tx.json.data.id}`, { token, body: { status: 'confirmed' } });
    assert.equal(byUser.json.data.confirmedBy, null, 'confirmed by the user, no longer automatic');
    assert.equal(confirmed.json.data.status, 'confirmed');
    assert.equal(confirmed.json.data.amountPaise, 35000);
  });

  test('image capture is stored and extracted', async () => {
    const form = new FormData();
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    form.append('file', new Blob([png], { type: 'image/png' }), 'receipt.png');
    form.append('note', 'grocery run');
    const res = await call('POST', '/v1/captures/image', { token, form });
    assert.equal(res.status, 202, JSON.stringify(res.json));

    const img = await fetch(`${base}/v1/captures/${res.json.data.id}/image`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await img.arrayBuffer()), png);

    await finobix.finance.runWorkerOnce();
    const capture = await call('GET', `/v1/captures/${res.json.data.id}`, { token });
    assert.equal(capture.json.data.status, 'done');
    const tx = await call('GET', `/v1/transactions/${capture.json.data.transactionId}`, { token });
    assert.equal(tx.json.data.counterparty, 'DMart');
    assert.equal(tx.json.data.note, 'grocery run');

    const pdf = new FormData();
    pdf.append('file', new Blob([Buffer.from('%PDF-1.4')], { type: 'application/pdf' }), 'x.pdf');
    const rejected = await call('POST', '/v1/captures/image', { token, form: pdf });
    assert.equal(rejected.status, 415);
  });

  test('emails: bank alerts parse by rules, merchant receipts go to AI', async () => {
    const me = await call('GET', '/v1/me', { token });
    const result = await finobix.finance.ingestEmails(me.json.data.id, [
      {
        id: 'gmail-1',
        fromEmail: 'alerts@hdfcbank.net',
        subject: 'You have done a UPI txn',
        text: 'Rs.499.00 has been debited from account **4321 to VPA zomato@hdfcbank ZOMATO on 21-11-26. UPI transaction reference number is 499912345678.',
        date: at + 86_400_000,
      },
      { id: 'gmail-2', fromEmail: 'noreply@bigbasket.com', subject: 'Your order receipt', text: 'Order total Rs 640', date: at + 90_000_000 },
      { id: 'gmail-3', fromEmail: 'friend@gmail.com', subject: 'Weekend plans', text: 'See you Saturday', date: at },
    ]);
    assert.deepEqual(result, { received: 3, transactions: 1, alreadyReceived: 0, duplicates: 0, ignored: 1, queuedForAi: 1 });
    await finobix.finance.runWorkerOnce();
    const read = await call('GET', '/v1/transactions?status=confirmed&source=email', { token });
    const receipt = read.json.data.find((t: { confirmedBy: string | null }) => t.confirmedBy === 'auto');
    assert.ok(receipt, 'what AI reads from an email is counted at once');

    const list = await call('GET', '/v1/emails', { token });
    assert.equal(list.json.meta.counts.total, list.json.data.length);
    const byRef = Object.fromEntries(list.json.data.map((e: { subject: string }) => [e.subject, e]));
    assert.equal(byRef['You have done a UPI txn'].status, 'parsed');
    assert.equal(byRef['You have done a UPI txn'].transaction.amountPaise, 49900);
    assert.equal(byRef['Your order receipt'].status, 'ai_done');
    assert.equal(byRef['Your order receipt'].transaction.status, 'confirmed');
    assert.ok(!('body' in byRef['Your order receipt']));

    const first = await call('GET', '/v1/emails?limit=1', { token });
    assert.equal(first.json.meta.pagination.hasMore, true);
    const second = await call('GET', `/v1/emails?limit=1&cursor=${encodeURIComponent(first.json.meta.pagination.nextCursor)}`, { token });
    assert.notEqual(second.json.data[0].id, first.json.data[0].id);

    const source = await call('GET', `/v1/emails?transactionId=${receipt.id}`, { token });
    assert.deepEqual(source.json.data.map((e: { subject: string }) => e.subject), ['Your order receipt']);

    const done = await call('GET', '/v1/emails?status=ai_done', { token });
    assert.deepEqual(done.json.data.map((e: { status: string }) => e.status), ['ai_done']);
    assert.equal((await call('GET', '/v1/emails?status=nope', { token })).status, 422);

    const detail = await call('GET', `/v1/emails/${done.json.data[0].id}`, { token });
    assert.equal(detail.json.data.body, 'Order total Rs 640');

    const stranger = await register('email-stranger@example.com');
    assert.deepEqual((await call('GET', '/v1/emails', { token: stranger })).json.data, []);
    assert.equal((await call('GET', `/v1/emails/${done.json.data[0].id}`, { token: stranger })).status, 404);
    assert.equal((await call('GET', '/v1/emails')).status, 401);
  });

  test('foreign payments keep their own currency and never count as rupees', async () => {
    const usd = await register('usd@example.com');
    const me = await call('GET', '/v1/me', { token: usd });
    const original = extractor.result;
    extractor.result = { ...original, amount: 26.38, currency: 'USD', merchant: 'OpenRouter', occurredOn: null };
    const email = (id: string) => ({ id, fromEmail: 'receipts@openrouter.ai', subject: `Your receipt ${id}`, text: 'Amount paid', date: at });
    try {
      await finobix.finance.ingestEmails(me.json.data.id, [email('usd-1')]);
      await finobix.finance.runWorkerOnce();
      // Same time, different dollar amount: a different payment, not a duplicate.
      extractor.result = { ...extractor.result, amount: 6.45 };
      await finobix.finance.ingestEmails(me.json.data.id, [email('usd-2')]);
      await finobix.finance.runWorkerOnce();
      // Same amount again is a duplicate.
      await finobix.finance.ingestEmails(me.json.data.id, [email('usd-3')]);
      await finobix.finance.runWorkerOnce();
      extractor.result = { ...extractor.result, currency: '??' };
      await finobix.finance.ingestEmails(me.json.data.id, [email('usd-4')]);
      await finobix.finance.runWorkerOnce();

      const list = (await call('GET', '/v1/transactions', { token: usd })).json.data;
      assert.deepEqual(list.map((t: { foreignAmount: { amountMinor: number } }) => t.foreignAmount.amountMinor).sort(), [2638, 645]);
      assert.ok(list.every((t: { amountPaise: number; status: string }) => t.amountPaise === 0 && t.status === 'confirmed'));
      const emails = (await call('GET', '/v1/emails', { token: usd })).json.data;
      const status = (n: number) => emails.find((e: { subject: string }) => e.subject === `Your receipt usd-${n}`);
      assert.equal(status(3).status, 'duplicate');
      assert.equal(status(4).status, 'ignored');
      assert.match(status(4).error, /Unknown currency/);

      const [a, b] = list;
      for (const t of [a, b]) assert.equal((await call('PATCH', `/v1/transactions/${t.id}`, { token: usd, body: { status: 'confirmed' } })).status, 200);
      let sum = (await call('GET', '/v1/summary', { token: usd })).json.data;
      assert.equal(sum.spentPaise, 0);
      assert.deepEqual(sum.foreign, [{ currency: 'USD', decimals: 2, direction: 'debit', amountMinor: 3283, count: 2 }]);

      // Entering the rupee amount later, even after confirming, moves it into the rupee totals.
      const patched = await call('PATCH', `/v1/transactions/${a.id}`, { token: usd, body: { amountPaise: 230000 } });
      assert.equal(patched.json.data.amountPaise, 230000);
      assert.ok(patched.json.data.foreignAmount);
      sum = (await call('GET', '/v1/summary', { token: usd })).json.data;
      assert.equal(sum.spentPaise, 230000);
      assert.deepEqual(sum.foreign.map((f: { count: number }) => f.count), [1]);
    } finally {
      extractor.result = original;
    }
  });

  test('users cannot see each other’s data', async () => {
    const other = await register('ravi@example.com');
    const mine = await call('GET', '/v1/transactions?limit=1', { token });
    const peek = await call('GET', `/v1/transactions/${mine.json.data[0].id}`, { token: other });
    assert.equal(peek.status, 404);
    const empty = await call('GET', '/v1/transactions', { token: other });
    assert.deepEqual(empty.json.data, []);
  });

  test('summary totals confirmed transactions by category', async () => {
    const res = await call('GET', '/v1/summary?from=2026-11-01&to=2026-12-01', { token });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.receivedPaise, 8500000);
    assert.ok(res.json.data.spentPaise > 0);
    assert.ok(res.json.data.byCategory.length >= 2);
  });

  test('logout revokes the token', async () => {
    const login = await call('POST', '/v1/auth/login', { body: { email: 'asha@example.com', password: 'correct horse battery' } });
    const t = login.json.data.accessToken;
    assert.equal((await call('POST', '/v1/auth/logout', { token: t })).status, 204);
    assert.equal((await call('GET', '/v1/me', { token: t })).status, 401);
  });

  test('accounts lists distinct accounts; transactions filter by institution and account', async () => {
    const accounts = await call('GET', '/v1/accounts', { token });
    assert.equal(accounts.status, 200);
    assert.deepEqual(accounts.json.data, [
      { institution: 'HDFC', accountKind: 'bank', accountLast4: '4321' },
      { institution: 'KOTAK', accountKind: 'bank', accountLast4: '7788' },
    ]);

    const hdfc = await call('GET', '/v1/transactions?institution=HDFC&accountLast4=4321', { token });
    assert.equal(hdfc.status, 200);
    assert.ok(hdfc.json.data.length >= 1);
    assert.ok(hdfc.json.data.every((t: { institution: string; accountLast4: string }) => t.institution === 'HDFC' && t.accountLast4 === '4321'));

    const kotak = await call('GET', '/v1/transactions?accountLast4=7788', { token });
    assert.deepEqual(kotak.json.data.map((t: { categoryId: string }) => t.categoryId), ['salary']);

    const none = await call('GET', '/v1/transactions?institution=SBI', { token });
    assert.deepEqual(none.json.data, []);

    const bad = await call('GET', '/v1/transactions?accountLast4=12a4', { token });
    assert.equal(bad.status, 422);
    assert.equal(bad.json.errors[0].pointer, '/accountLast4');

    const other = await call('POST', '/v1/auth/login', { body: { email: 'ravi@example.com', password: 'correct horse battery' } });
    assert.deepEqual((await call('GET', '/v1/accounts', { token: other.json.data.accessToken })).json.data, []);
  });

  test('export returns the user’s data without secrets', async () => {
    const me = await call('GET', '/v1/me', { token });
    const userId = me.json.data.id;
    await database.db.collection('email_accounts').insertOne({
      _id: 'mailbox-export-test' as never,
      userId,
      email: 'asha@gmail.com',
      status: 'connected',
      credentials: { iv: 'aXY', tag: 'dGFn', ciphertext: 'c2VjcmV0LXRva2Vu' },
      syncStatus: 'idle',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const res = await call('GET', '/v1/me/export', { token });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.json.data), ['user', 'categoryRules', 'transactions', 'balances', 'captures', 'aiCalls', 'financeAccounts', 'emailAccounts', 'statementUploads', 'statementRows', 'statementRowBills']);
    assert.equal(res.json.data.user.email, 'asha@example.com');
    assert.ok(res.json.data.transactions.length >= 4);
    assert.ok(res.json.data.balances.length >= 2);
    assert.equal(res.json.data.captures.length, 2);
    assert.deepEqual(res.json.data.emailAccounts.map((a: { email: string }) => a.email), ['asha@gmail.com']);
    const text = JSON.stringify(res.json);
    for (const secret of ['passwordHash', 'scrypt$', 'credentials', 'ciphertext', 'c2VjcmV0LXRva2Vu', 'storageKey', 'captures/', 'requestHash', 'sourceRef', 'userId']) {
      assert.ok(!text.includes(secret), `export leaks ${secret}`);
    }
    assert.equal((await call('GET', '/v1/me/export')).status, 401);
  });

  test('change password checks the current one and signs out other sessions', async () => {
    const login = await call('POST', '/v1/auth/login', { body: { email: 'asha@example.com', password: 'correct horse battery', client: 'android' } });
    const phone = login.json.data.accessToken;

    const wrong = await call('POST', '/v1/me/password', { token, body: { currentPassword: 'nope nope nope', newPassword: 'brand new password' } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.json.code, 'INVALID_CREDENTIALS');
    assert.equal((await call('GET', '/v1/me', { token: phone })).status, 200);

    const short = await call('POST', '/v1/me/password', { token, body: { currentPassword: 'correct horse battery', newPassword: 'short' } });
    assert.equal(short.status, 422);
    assert.deepEqual(short.json.errors.map((e: { pointer: string }) => e.pointer), ['/newPassword']);

    const extra = await call('POST', '/v1/me/password', { token, body: { currentPassword: 'correct horse battery', newPassword: 'brand new password', x: 1 } });
    assert.equal(extra.status, 422);

    const changed = await call('POST', '/v1/me/password', { token, body: { currentPassword: 'correct horse battery', newPassword: 'brand new password' } });
    assert.equal(changed.status, 204);
    assert.equal((await call('GET', '/v1/me', { token })).status, 200);
    assert.equal((await call('GET', '/v1/me', { token: phone })).status, 401);

    const old = await call('POST', '/v1/auth/login', { body: { email: 'asha@example.com', password: 'correct horse battery' } });
    assert.equal(old.status, 401);
    const fresh = await call('POST', '/v1/auth/login', { body: { email: 'asha@example.com', password: 'brand new password' } });
    assert.equal(fresh.status, 200);
  });

  test('payee rules validate, upsert case-insensitively, and protect user categories', async () => {
    const owner = await register('rules@example.com');
    const other = await register('rules-other@example.com');
    const userId = (await call('GET', '/v1/me', { token: owner })).json.data.id;
    const rulePath = '/v1/category-rules';
    const upsert = (matchValue: string, categoryId: string, applyToExisting?: boolean) =>
      call('POST', rulePath, { token: owner, body: { matchValue, categoryId, applyToExisting } });
    const manual = async (counterparty: string, categoryId?: string) => {
      const res = await call('POST', '/v1/transactions', { token: owner, body: {
        counterparty, categoryId, direction: 'debit', amountPaise: 500, occurredAt: new Date(at).toISOString(),
      } });
      assert.equal(res.status, 201);
      return res.json.data;
    };

    for (const value of [' ', 'x'.repeat(121)]) assert.equal((await upsert(value, 'food')).status, 422);
    const unknown = await upsert('Swiggy', 'nonexistent');
    assert.equal(unknown.status, 422);
    assert.equal(unknown.json.code, 'VALIDATION_ERROR');
    assert.equal(unknown.json.errors[0].pointer, '/categoryId');

    const match = await manual('SWIGGY@YBL');
    const userChoice = await manual('swiggy@ybl', 'food');
    const similar = await manual('swiggy@ybl later');
    const deleted = await manual('swiggy@ybl');
    assert.equal((await call('DELETE', `/v1/transactions/${deleted.id}`, { token: owner })).status, 204);

    const first = await upsert(' Swiggy@ybl ', 'food');
    assert.equal(first.status, 200);
    assert.equal(first.json.data.rule.matchValue, 'Swiggy@ybl');
    assert.equal(first.json.data.updatedCount, 0);
    const update = await upsert(' swiggy@YBL ', 'groceries', true);
    assert.equal(update.status, 200);
    assert.equal(update.json.data.rule.id, first.json.data.rule.id);
    assert.equal(update.json.data.updatedCount, 1);
    assert.deepEqual((await call('GET', rulePath, { token: owner })).json.data, [update.json.data.rule]);
    assert.deepEqual((await call('GET', rulePath, { token: other })).json.data, []);
    const missing = await call('DELETE', `${rulePath}/${first.json.data.rule.id}`, { token: other });
    assert.equal(missing.status, 404);
    assert.equal(missing.json.code, 'NOT_FOUND');

    const c = await financeCollections(database.db);
    for (const [id, categoryId] of [[match.id, 'groceries'], [userChoice.id, 'food'], [similar.id, 'uncategorized'], [deleted.id, 'uncategorized']]) {
      assert.equal((await c.transactions.findOne({ _id: id }))?.categoryId, categoryId);
    }
    assert.equal((await manual('swiggy@ybl')).categoryId, 'groceries');
    assert.equal((await manual('swiggy@ybl', 'food')).categoryId, 'food');

    const sms = await call('POST', '/v1/sms/batch', { token: owner, body: { deviceId: 'rule-device', messages: [
      { id: 'rule-101', address: 'VM-HDFCBK', body: 'Sent Rs.250.00 From HDFC Bank A/C *4321 To swiggy@ybl On 20/11/26 Ref 432198765432 Avl Bal Rs 9,750.00', date: at },
    ] } });
    assert.equal(sms.json.data.transactions, 1);
    const smsQuery = { userId, source: 'sms' as const };
    assert.equal((await c.transactions.findOne(smsQuery))?.categoryId, 'groceries');
    assert.equal((await upsert('swiggy@ybl', 'uncategorized')).status, 200);
    await new IngestService(c, finobix.finance.transactions).reparseSms(userId);
    await finobix.finance.runWorkerOnce();
    const reparsed = await c.transactions.findOne(smsQuery);
    assert.equal(reparsed?.categoryId, 'uncategorized');
    assert.equal(reparsed?.categorySource, 'rule');
    assert.equal(reparsed?.aiCategorizedAt, null);

    assert.equal((await upsert('Swiggy', 'food')).status, 200);
    const extraction = extractor.result;
    extractor.result = { ...extraction, institution: 'Bank of Maharashtra', categoryId: 'groceries' };
    try {
      const capture = await call('POST', '/v1/captures/text', { token: owner, body: { text: 'Receipt for this test' } });
      assert.equal(capture.status, 202);
      await finobix.finance.runWorkerOnce();
      const captured = await c.transactions.findOne({ userId, captureId: capture.json.data.id });
      assert.equal(captured?.institution, 'BOM');
      assert.equal(captured?.categoryId, 'food');
      assert.equal(captured?.categorySource, 'rule');
    } finally {
      extractor.result = extraction;
    }

    const exported = await call('GET', '/v1/me/export', { token: owner });
    assert.equal(exported.json.data.categoryRules[0].id, first.json.data.rule.id);
    assert.equal((await upsert('Another payee', 'food')).status, 200);
    const otherRule = (await call('GET', rulePath, { token: owner })).json.data.find((rule: { matchValue: string }) => rule.matchValue === 'Another payee');
    assert.equal((await call('DELETE', `${rulePath}/${otherRule.id}`, { token: owner })).status, 204);
    assert.equal((await call('DELETE', '/v1/me', { token: owner, body: { password: 'correct horse battery' } })).status, 204);
    assert.equal(await c.categoryRules.countDocuments({ userId }), 0);
  });

  test('retention purges old soft deletes and receipt blobs, with opt-in message body removal', async () => {
    const owner = await register('retention@example.com');
    const userId = (await call('GET', '/v1/me', { token: owner })).json.data.id;
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }), 'receipt.png');
    const upload = await call('POST', '/v1/captures/image', { token: owner, form });
    assert.equal(upload.status, 202);
    await finobix.finance.runWorkerOnce();
    const c = await financeCollections(database.db);
    const capture = await c.captures.findOne({ userId, _id: upload.json.data.id });
    assert.ok(capture?.transactionId && capture.storageKey);
    const blobPath = join(uploadDir, userId, capture.storageKey);
    await access(blobPath);

    const now = new Date();
    const before = new Date(now.getTime() - 31 * 86_400_000);
    const recent = await call('POST', '/v1/transactions', { token: owner, body: { direction: 'debit', amountPaise: 700, occurredAt: now.toISOString() } });
    assert.equal((await call('DELETE', `/v1/transactions/${recent.json.data.id}`, { token: owner })).status, 204);
    await c.transactions.updateOne({ _id: capture.transactionId }, { $set: { deletedAt: before } });
    const raw = await c.rawMessages.insertOne({
      _id: 'retention-test-email', userId, body: 'raw content', sender: 'test@example.com', subject: 'Receipt',
      source: 'email', sourceRef: 'retention-test', deviceId: null, receivedAt: before, status: 'parsed',
      transactionId: capture.transactionId, attempts: 0, claimUntil: null, error: null, createdAt: before, updatedAt: before,
    });

    await finobix.finance.runWorkerOnce();
    await assert.rejects(access(blobPath));
    assert.equal(await c.transactions.findOne({ _id: capture.transactionId }), null);
    assert.ok(await c.transactions.findOne({ _id: recent.json.data.id }));
    assert.equal((await c.rawMessages.findOne({ _id: raw.insertedId }))?.body, 'raw content');
    assert.equal((await call('GET', `/v1/captures/${capture._id}/image`, { token: owner })).status, 404);

    const retention = new RetentionService(c, createBlobStore({}, { production: false, localDir: uploadDir }), 30);
    await retention.run(now);
    const retained = await c.rawMessages.findOne({ _id: raw.insertedId });
    assert.ok(retained?.transactionPurged);
    assert.ok(!Object.hasOwn(retained, 'body'));
    assert.equal(retained.transactionId, capture.transactionId);
    const email = await call('GET', `/v1/emails/${raw.insertedId}`, { token: owner });
    assert.equal(email.json.data.body, null);
  });

  test('delete account removes every record and stored image', async () => {
    const me = await call('GET', '/v1/me', { token });
    const userId = me.json.data.id;
    const ravi = (await call('POST', '/v1/auth/login', { body: { email: 'ravi@example.com', password: 'correct horse battery' } })).json.data.accessToken;
    const imageCapture = await database.db.collection('captures').findOne({ userId, kind: 'image' });
    assert.ok(imageCapture?.storageKey);
    const imagePath = join(uploadDir, userId, imageCapture.storageKey);
    await access(imagePath);

    const wrong = await call('DELETE', '/v1/me', { token, body: { password: 'correct horse battery' } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.json.code, 'INVALID_CREDENTIALS');
    const missing = await call('DELETE', '/v1/me', { token, body: {} });
    assert.equal(missing.status, 422);
    assert.equal((await call('GET', '/v1/me', { token })).status, 200);

    const deleted = await call('DELETE', '/v1/me', { token, body: { password: 'brand new password' } });
    assert.equal(deleted.status, 204);
    assert.equal(deleted.json, undefined);

    assert.equal((await call('GET', '/v1/me', { token })).status, 401);
    const login = await call('POST', '/v1/auth/login', { body: { email: 'asha@example.com', password: 'brand new password' } });
    assert.equal(login.status, 401);
    await assert.rejects(access(imagePath));

    assert.equal(await database.db.collection('users').countDocuments({ _id: userId }), 0);
    for (const name of ['sessions', 'transactions', 'raw_messages', 'captures', 'balances', 'email_accounts']) {
      assert.equal(await database.db.collection(name).countDocuments({ userId }), 0, `${name} still has rows`);
    }

    // Other users are untouched, and the email can be registered again.
    assert.equal((await call('GET', '/v1/me', { token: ravi })).status, 200);
    await register('asha@example.com');
  });

  test('AI activity: calls are recorded with input/output, images redacted, and only visible to their owner', async () => {
    const owner = await register('ai-owner@example.com');
    const other = await register('ai-other@example.com');
    const ownerId = (await call('GET', '/v1/me', { token: owner })).json.data.id as string;

    // A real BrainerExtractor over a fake Brainer, recording into the app's ai_calls collection.
    const fakeBrainer = {
      decisions: { low: async () => ({ output: { text: '{"categoryId":"food"}', decision: { categoryId: 'food' } }, model: 'test/model', provider: 'Test', usage: { inputTokens: 12, outputTokens: 3, reportedUsd: 0.0001 } }) },
      vision: { low: async () => ({ output: { text: 'not json' }, model: 'test/vision', provider: 'Test', usage: { inputTokens: 50, outputTokens: 2 } }) },
    } as unknown as Brainer;
    const calls = database.db.collection('ai_calls');
    const recorder = async (c: object) => {
      await calls.insertOne({ ...c, _id: crypto.randomUUID(), createdAt: new Date() } as never);
    };
    const ai = new BrainerExtractor(fakeBrainer, recorder);
    const cat = await ai.categorize(
      { counterparty: 'DHONE CANTEEN', channel: 'upi', direction: 'debit', amountPaise: 4500, text: 'Rs 45 debited' },
      { userId: ownerId, kind: 'categorize', subjectType: 'transaction', subjectId: 'tx-1' },
    );
    assert.equal(cat, 'food');
    await assert.rejects(
      ai.fromImage(Buffer.from('fake-image-bytes'), 'image/png', undefined, { userId: ownerId, kind: 'capture_image', subjectType: 'capture', subjectId: 'cap-1' }),
    );

    const list = await call('GET', '/v1/ai/calls', { token: owner });
    assert.equal(list.status, 200);
    assert.equal(list.json.data.length, 2);
    assert.equal(list.json.data[0].input, undefined, 'list rows leave out the payloads');
    const image = list.json.data.find((c: { kind: string }) => c.kind === 'capture_image');
    assert.equal(image.status, 'error');
    assert.equal(image.errorCode, 'INVALID_OUTPUT');

    const catRow = list.json.data.find((c: { kind: string }) => c.kind === 'categorize');
    const detail = await call('GET', `/v1/ai/calls/${catRow.id}`, { token: owner });
    assert.equal(detail.json.data.model, null, 'customers do not see which model answered');
    assert.equal((await database.db.collection('ai_calls').findOne({ _id: catRow.id }))?.model, 'test/model');
    assert.equal(detail.json.data.inputTokens, 12);
    assert.deepEqual(detail.json.data.output.decision, { categoryId: 'food' });
    assert.match(JSON.stringify(detail.json.data.input), /DHONE CANTEEN/);

    const imageDetail = await call('GET', `/v1/ai/calls/${image.id}`, { token: owner });
    const stored = JSON.stringify(imageDetail.json.data.input);
    assert.doesNotMatch(stored, /base64,/, 'image bytes are never stored');
    assert.match(stored, /\[image image\/png/);

    const summary = await call('GET', '/v1/ai/summary', { token: owner });
    assert.equal(summary.json.data.calls, 2);
    assert.equal(summary.json.data.errors, 1);

    // Customers see one total for the period and no amount per call or kind; an admin sees the real cost of their own calls.
    const day = '?from=2027-01-01&to=2027-01-02';
    const noon = new Date('2027-01-01T12:00:00+05:30');
    const amounts = async (token: string, id: string) => {
      const { costUsd, byKind } = (await call('GET', `/v1/ai/summary${day}`, { token })).json.data;
      const rows = (await call('GET', `/v1/ai/calls${day}`, { token })).json.data as { costUsd: number | null }[];
      return {
        total: costUsd, kinds: byKind.map((k: { costUsd: number | null }) => k.costUsd), list: rows.map((c) => c.costUsd),
        one: (await call('GET', `/v1/ai/calls/${id}`, { token })).json.data.costUsd,
      };
    };
    const users = database.db.collection('users');
    await calls.updateMany({ userId: ownerId }, { $set: { costUsd: 0.01, createdAt: noon } });
    await users.updateOne({ _id: ownerId as never }, { $set: { createdAt: noon } });
    assert.deepEqual(await amounts(owner, catRow.id), { total: 0.26, kinds: [null, null], list: [null, null], one: null });
    await users.updateOne({ _id: ownerId as never }, { $set: { createdAt: new Date('2027-01-02T00:01:00+05:30') } });
    assert.equal((await amounts(owner, catRow.id)).total, 0.06, 'days before signup are not billed');

    const boss = await signIn('boss@example.com');
    const bossId = (await call('GET', '/v1/me', { token: boss })).json.data.id;
    const bossCall = crypto.randomUUID();
    await calls.insertOne({ _id: bossCall, userId: bossId, kind: 'categorize', status: 'success', costUsd: 0.01, createdAt: noon } as never);
    assert.deepEqual(await amounts(boss, bossCall), { total: 0.01, kinds: [0.01], list: [0.01], one: 0.01 });

    // The data export keeps the calls but not what they cost or which model answered.
    const exported = (await call('GET', '/v1/me/export', { token: owner })).json.data;
    assert.equal(exported.aiCalls.length, 2);
    assert.ok(exported.aiCalls[0].input);
    assert.doesNotMatch(JSON.stringify(exported), /"(costUsd|model|provider|usage)":/);
    await database.db.collection('itr_statements').insertOne({
      _id: 'old-statement', userId: ownerId, filename: 'old.pdf', status: 'parsed', usage: [{ tier: 'primary', model: 'test/model', usd: 0.01 }], createdAt: 1, updatedAt: 1,
    } as never);
    const itr = await legacyItrData(database.db, blobs, new CryptoService('0123456789abcdef0123456789abcdef')).userData.export(ownerId);
    assert.equal((itr.itrStatements as unknown[]).length, 1);
    assert.doesNotMatch(JSON.stringify(itr), /costUsd|usage|"usd"|test\/model/);

    // Another user sees nothing and cannot open the owner's calls.
    assert.deepEqual((await call('GET', '/v1/ai/calls', { token: other })).json.data, []);
    assert.equal((await call('GET', `/v1/ai/calls/${catRow.id}`, { token: other })).status, 404);
  });

  test('AI settings: only admins edit prompts and categories; changes reach the AI and category checks', async () => {
    const boss = await signIn('boss@example.com');
    const user = await register('plain@example.com');
    assert.equal((await call('GET', '/v1/me', { token: boss })).json.data.isAdmin, true);
    assert.equal((await call('GET', '/v1/me', { token: user })).json.data.isAdmin, false);
    assert.equal((await call('GET', '/v1/admin/ai-settings', { token: user })).status, 403);

    const got = await call('GET', '/v1/admin/ai-settings', { token: boss });
    assert.equal(got.status, 200);
    const cur = got.json.data.current;
    assert.equal(cur.version, 0);
    assert.match(got.json.data.rendered.categorize, /food \(Food & Dining\)/);

    const categories = [
      ...cur.categories.map((c: { id: string; label: string; description: string | null; enabled: boolean }) => ({
        id: c.id,
        label: c.id === 'food' ? 'Eating out' : c.label,
        description: c.id === 'food' ? 'Swiggy, Zomato, restaurants' : c.description,
        enabled: c.id !== 'emi',
      })),
      { id: 'pets', label: 'Pets', description: 'Vet, pet food', enabled: true },
    ];
    const prompts = { extraction: cur.prompts.extraction, categorize: 'Pick the category for this Indian bank spend. Options: {{categories}}.' };
    const saved = await call('PUT', '/v1/admin/ai-settings', { token: boss, body: { expectedVersion: 0, prompts, categories } });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.equal(saved.json.data.version, 1);

    // Stale version, removed built-in and disabled "uncategorized" are rejected.
    assert.equal((await call('PUT', '/v1/admin/ai-settings', { token: boss, body: { expectedVersion: 0, prompts, categories } })).status, 409);
    const noFood = categories.filter((c) => c.id !== 'food');
    assert.equal((await call('PUT', '/v1/admin/ai-settings', { token: boss, body: { expectedVersion: 1, prompts, categories: noFood } })).status, 422);
    assert.equal((await call('PUT', '/v1/admin/ai-settings', { token: user, body: { expectedVersion: 1, prompts, categories } })).status, 403);

    // Public list: renamed, new category present, disabled one hidden.
    const pub = (await call('GET', '/v1/categories')).json.data as { id: string; label: string }[];
    assert.equal(pub.find((c) => c.id === 'food')?.label, 'Eating out');
    assert.ok(pub.find((c) => c.id === 'pets'));
    assert.equal(pub.find((c) => c.id === 'emi'), undefined);

    // Custom category can be assigned; disabled one can't.
    const body = (categoryId: string) => ({ direction: 'debit', amountPaise: 50000, occurredAt: '2026-11-20T10:00:00+05:30', categoryId });
    assert.equal((await call('POST', '/v1/transactions', { token: user, body: body('pets') })).status, 201);
    assert.equal((await call('POST', '/v1/transactions', { token: user, body: body('emi') })).status, 422);

    // The AI receives the edited prompt with the live category list.
    const seen: unknown[] = [];
    const fakeBrainer = {
      decisions: {
        low: async (req: { input: unknown }) => {
          seen.push(req.input);
          return { output: { text: '{"categoryId":"pets"}', decision: { categoryId: 'pets' } }, usage: {} };
        },
      },
    } as unknown as Brainer;
    const settings = new AiSettingsService(database.db);
    const ai = new BrainerExtractor(fakeBrainer, undefined, settings);
    assert.equal(await ai.categorize({ counterparty: 'HEADS UP FOR TAILS', channel: 'upi', direction: 'debit', amountPaise: 90000, text: null }), 'pets');
    const sent = JSON.stringify(seen[0]);
    assert.match(sent, /Pick the category for this Indian bank spend/);
    assert.match(sent, /food \(Eating out: Swiggy, Zomato, restaurants\)/);
    assert.match(sent, /pets \(Pets: Vet, pet food\)/);
    assert.doesNotMatch(sent, /"emi"/);

    const history = await call('GET', '/v1/admin/ai-settings/history', { token: boss });
    assert.equal(history.json.data[0].version, 1);
    assert.equal(history.json.data[0].updatedBy, 'boss@example.com');
  });

  test('free models switch: admins only, and refused while no free model is offered', async () => {
    const boss = await signIn('boss@example.com');
    const user = await register('mode-user@example.com');
    const path = '/v1/admin/ai-settings/mode';
    assert.equal((await call('GET', path, { token: user })).status, 403);
    assert.equal((await call('PUT', path, { token: user, body: { mode: 'free' } })).status, 403);
    const view = await call('GET', path, { token: boss });
    assert.equal(view.status, 200);
    assert.equal(view.json.data.mode, 'paid');
    assert.equal(typeof view.json.data.waiting, 'number');
    const on = await call('PUT', path, { token: boss, body: { mode: 'free' } });
    assert.equal(on.status, 200);
    assert.equal(on.json.data.mode, 'free');
    const settings = new AiSettingsService(database.db);
    assert.equal(await new AiSettingsService(database.db).mode(), 'free');
    assert.equal((await call('PUT', path, { token: boss, body: { mode: 'paid' } })).json.data.mode, 'paid');
    assert.equal((await settings.listHistory())[0]!.aiMode, 'paid');
    freePrice = '0.000001';
    freeNow += 25 * 60 * 60_000; // the model list is read once a day
    assert.equal((await call('PUT', path, { token: boss, body: { mode: 'free' } })).status, 409);
  });

  test('AI categorization is off by default; turning it on needs an admin and the cost acknowledgement', async () => {
    const boss = await call('POST', '/v1/auth/login', { body: { email: 'boss@example.com', password: 'correct horse battery' } }).then((r) => r.json.data.accessToken as string);
    const user = await register('plain2@example.com');
    const userId = (await call('GET', '/v1/me', { token: user })).json.data.id as string;
    const now = new Date();
    await database.db.collection('transactions').insertOne({
      _id: 'cat-off-test' as never, userId, direction: 'debit', amountPaise: 12300, currency: 'INR', occurredAt: now,
      institution: 'HDFC', accountKind: 'bank', accountLast4: '1234', channel: 'upi', counterparty: 'SOMEONE NEW',
      reference: null, balancePaise: null, categoryId: 'uncategorized', categorySource: 'rule', categoryRuleId: null,
      status: 'confirmed', note: null, source: 'sms', sourceRef: 'cat-off-test', aiCategorizedAt: null, deletedAt: null,
      createdAt: now, updatedAt: now,
    });

    const got = await call('GET', '/v1/admin/ai-settings', { token: boss });
    assert.equal(got.json.data.current.aiCategorization, false);
    assert.match(got.json.data.aiCategorizationWarning, /₹5,000 or more/);
    await finobix.finance.runWorkerOnce();
    assert.equal(extractor.calls.includes('categorize'), false);

    const toggle = (token: string, body: unknown) => call('PUT', '/v1/admin/ai-settings/categorization', { token, body });
    assert.equal((await toggle(user, { enabled: true, acknowledgeCost: true })).status, 403);
    const refused = await toggle(boss, { enabled: true });
    assert.equal(refused.status, 422);
    assert.match(refused.json.detail, /No feature depends on it/);
    const on = await toggle(boss, { enabled: true, acknowledgeCost: true });
    assert.equal(on.status, 200, JSON.stringify(on.json));
    assert.equal(on.json.data.aiCategorization, true);

    await finobix.finance.runWorkerOnce();
    assert.equal(extractor.calls.includes('categorize'), true);
    const history = await call('GET', '/v1/admin/ai-settings/history', { token: boss });
    assert.equal(history.json.data[0].aiCategorization, true);

    const off = await toggle(boss, { enabled: false });
    assert.equal(off.json.data.aiCategorization, false);
  });

  test('SMS from a mobile number: only strict bank alerts, held for review, never change balances', async () => {
    const t = await register('phone-sender@example.com');
    const at = Date.parse('2026-11-28T19:09:53+05:30');
    const res = await call('POST', '/v1/sms/batch', {
      token: t,
      body: {
        deviceId: 'dev-phone',
        messages: [
          { id: 'p1', address: '+919512345678', date: at, body: 'A/c X4321 debited by Rs. 11.00 for UPI payment to Tea Stall on 28-Nov-26 RRN: 371040260009. Avl Bal Rs. 999999.00 -Bank of Maharashtra' },
          { id: 'p2', address: '+919512345678', date: at, body: 'Bhai Rs 500 bhej de, kal wapas karta hu' },
        ],
      },
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.data.transactions, 1);
    assert.equal(res.json.data.ignored, 1);
    const list = await call('GET', '/v1/transactions', { token: t });
    assert.equal(list.json.data.length, 1);
    assert.equal(list.json.data[0].status, 'needs_review');
    assert.equal(list.json.data[0].institution, 'BOM');
    assert.deepEqual((await call('GET', '/v1/balances', { token: t })).json.data, [], 'a spoofable sender must not set a balance');
  });

  test('a 51-message import survives a replay and reaches both sessions through the running worker', { timeout: 45_000 }, async () => {
    const email = 'historical-import@example.com';
    const web = await register(email);
    const phone = await call('POST', '/v1/auth/login', { body: { email, password: 'correct horse battery', client: 'android' } });
    assert.equal(phone.status, 200);
    const token = phone.json.data.accessToken;
    const userId = phone.json.data.user.id;
    const date = Date.parse('2025-02-01T10:30:00+05:30');
    const alerts = Array.from({ length: 51 }, (_, index) => ({
      id: String(index + 1), date, address: 'VM-HDFCBK',
      body: index === 50
        ? 'A/c XX4321 statement entry INR 349.50 at Swiggy. Ref 300000000051.'
        : `Rs.${index + 1}.00 debited from A/c XX4321 to Test Store UPI Ref ${300000000001 + index}. Avl Bal Rs 9750`,
    }));
    const submit = (messages: typeof alerts) => call('POST', '/v1/sms/receipts', {
      token, body: { deviceId: 'recovery-phone', messages },
    });
    const { rawMessages } = await financeCollections(database.db);
    const dbRows = () => rawMessages.find({ userId }).toArray();
    const first = await submit(alerts.slice(0, 25));
    assert.equal(first.status, 202);
    assert.equal(first.json.data.acknowledged.length, 25);
    const secondBatch = alerts.slice(25, 50);
    // Ignore the first response, as if the phone had lost connectivity after the write.
    await submit(secondBatch);
    const replay = await submit(secondBatch);
    assert.equal(replay.status, 202);
    assert.deepEqual(replay.json.data.acknowledged, secondBatch.map(({ id }) => id));
    const last = await submit(alerts.slice(50));
    assert.equal(last.status, 202);
    assert.deepEqual(last.json.data.acknowledged, ['51']);
    const queued = await dbRows();
    assert.equal(queued.length, 51);
    assert.ok(queued.every(row => row.status === 'pending_rules'));

    const list = (token: string) => call('GET', '/v1/transactions?source=sms&limit=100', { token });
    assert.equal((await list(token)).json.data.length, 0);
    finobix.startWorkers();
    for (let attempt = 0; attempt < 140; attempt++) {
      if ((await dbRows()).every(row => row.status === 'parsed' || row.status === 'ai_done')) break;
      await delay(250);
    }
    const classified = await dbRows();
    assert.equal(classified.filter(row => row.status === 'parsed').length, 50);
    assert.equal(classified.find(row => row.sourceRef === 'recovery-phone:51')?.status, 'ai_done');
    const webRows = (await list(web)).json.data;
    assert.equal(webRows.length, 51);
    assert.deepEqual((await list(token)).json.data, webRows);
    assert.equal((await call('GET', '/v1/balances', { token: web })).json.data[0].balancePaise, 975000);
  });
});
