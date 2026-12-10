import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { createApp } from '../src/app.js';
import { createBrainer } from '../src/brainer/index.js';
import type { Extractor } from '../src/finance/extraction.service.js';
import { createBlobStore } from '../src/shared/blob-store.js';
import { loadConfig } from '../src/shared/config.js';
import { connectDatabase, type Database } from '../src/shared/db.js';

/**
 * Per-user upload quotas, against an app configured with tiny limits.
 * Run: FINOBIX_TEST_MONGODB_URI=mongodb://127.0.0.1:27027 pnpm --filter @finobix/server test
 */
const uri = process.env.FINOBIX_TEST_MONGODB_URI;

const noAi: Extractor = {
  fromText: async () => ({ isTransaction: false }) as never,
  fromImage: async () => ({ isTransaction: false }) as never,
  categorize: async () => 'uncategorized',
};

describe('Upload rate limits', { skip: !uri && 'set FINOBIX_TEST_MONGODB_URI to run API tests' }, () => {
  let base: string;
  let close: () => Promise<void>;

  before(async () => {
    const uploadDir = await mkdtemp(join(tmpdir(), 'finobix-rl-test-'));
    const env = {
      MONGODB_URI: uri,
      MONGODB_DATABASE: `finobix_rl_test_${Date.now()}`,
      LOCAL_STORAGE_DIR: uploadDir,
      RATE_LIMIT_SMS_BATCH_PER_MIN: '2',
      RATE_LIMIT_CAPTURES_PER_MIN: '2',
      RATE_LIMIT_MANUAL_PER_MIN: '2',
    };
    const config = loadConfig(env);
    assert.deepEqual(config.rateLimits, { smsBatchPerMin: 2, capturesPerMin: 2, manualPerMin: 2 });
    const database: Database = await connectDatabase(config.mongoUri, config.mongoDatabase);
    const { brainer, close: closeBrainer } = await createBrainer({ BRAINER_MODE: 'memory' });
    const finobix = await createApp({
      config,
      env,
      database,
      brainer,
      blobs: createBlobStore(env, { production: false, localDir: uploadDir }),
      extractor: noAi,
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

  async function call(method: string, path: string, options: { token?: string; body?: unknown; form?: FormData } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.form ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : undefined };
  }

  async function register(email: string) {
    const res = await call('POST', '/v1/auth/register', { body: { email, password: 'correct horse battery' } });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    return res.json.data.accessToken as string;
  }

  function assertLimited(res: { status: number; headers: Headers; json: { code: string } }) {
    assert.equal(res.status, 429, JSON.stringify(res.json));
    assert.equal(res.json.code, 'RATE_LIMIT_EXCEEDED');
    assert.match(res.headers.get('content-type') ?? '', /application\/problem\+json/);
    const retryAfter = Number(res.headers.get('retry-after'));
    assert.ok(retryAfter >= 1 && retryAfter <= 60, `Retry-After ${retryAfter}`);
  }

  test('manual entries are limited per user', async () => {
    const a = await register('a@example.com');
    const b = await register('b@example.com');
    const body = { direction: 'debit', amountPaise: 1000, occurredAt: '2026-11-21T09:00:00+05:30' };
    assert.equal((await call('POST', '/v1/transactions', { token: a, body })).status, 201);
    assert.equal((await call('POST', '/v1/transactions', { token: a, body })).status, 201);
    assertLimited(await call('POST', '/v1/transactions', { token: a, body }));
    // Another user has their own quota, and reads are not limited.
    assert.equal((await call('POST', '/v1/transactions', { token: b, body })).status, 201);
    assert.equal((await call('GET', '/v1/transactions', { token: a })).status, 200);
  });

  test('SMS batches are limited per user', async () => {
    const token = await register('sms@example.com');
    const body = { deviceId: 'device-1', messages: [] };
    assert.equal((await call('POST', '/v1/sms/batch', { token, body })).status, 200);
    assert.equal((await call('POST', '/v1/sms/batch', { token, body })).status, 200);
    assertLimited(await call('POST', '/v1/sms/batch', { token, body }));
  });

  test('text and image captures share one quota', async () => {
    const token = await register('cap@example.com');
    const text = { text: 'Paid Rs 100 at a shop' };
    assert.equal((await call('POST', '/v1/captures/text', { token, body: text })).status, 202);
    assert.equal((await call('POST', '/v1/captures/text', { token, body: text })).status, 202);
    const form = new FormData();
    form.append('file', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'r.png');
    assertLimited(await call('POST', '/v1/captures/image', { token, form }));
    assertLimited(await call('POST', '/v1/captures/text', { token, body: text }));
  });

  test('invalid limits are rejected at startup', () => {
    assert.throws(() => loadConfig({ MONGODB_URI: 'mongodb://x', RATE_LIMIT_MANUAL_PER_MIN: '0' }), /RATE_LIMIT_MANUAL_PER_MIN/);
  });

  test('per-user AI quotas default to no limit (0) and reject negatives', () => {
    const base = { MONGODB_URI: 'mongodb://x' };
    assert.equal(loadConfig(base).itr.monthlyMicros, 0);
    assert.equal(loadConfig(base).mail.dailyLimit, 0);
    assert.equal(loadConfig({ ...base, ITR_AI_MONTHLY_USD: '5', MAIL_AI_DAILY_LIMIT: '3000' }).itr.monthlyMicros, 5_000_000);
    assert.throws(() => loadConfig({ ...base, ITR_AI_MONTHLY_USD: '-1' }), /ITR_AI_MONTHLY_USD/);
    assert.throws(() => loadConfig({ ...base, MAIL_AI_DAILY_LIMIT: '-1' }), /MAIL_AI_DAILY_LIMIT/);
  });
});
