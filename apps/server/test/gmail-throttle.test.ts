import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Collection } from 'mongodb';
import type { EmailAccount } from '../src/email/models.js';
import { CryptoService } from '../src/email/services/crypto.service.js';
import { GmailThrottle } from '../src/email/services/gmail-throttle.js';
import { GmailService, type OAuthCredentials } from '../src/email/services/gmail.service.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('the throttle keeps a mailbox under its quota units a second and its parallel cap', async () => {
  const throttle = new GmailThrottle({ unitsPerSecond: 100, maxInFlight: 3 });
  let inFlight = 0;
  let peak = 0;
  const started = Date.now();
  // 60 calls of 5 units = 300 units: the first 100 are the burst, the other 200 take about two seconds.
  await Promise.all(Array.from({ length: 60 }, async () => {
    const release = await throttle.acquire('box', 5);
    peak = Math.max(peak, ++inFlight);
    await sleep(2);
    inFlight--;
    release();
  }));
  const took = Date.now() - started;
  assert.ok(took >= 1800 && took < 3500, `took ${took} ms`);
  assert.equal(peak, 3);
  // Another mailbox has its own quota.
  const t0 = Date.now();
  (await throttle.acquire('other', 5))();
  assert.ok(Date.now() - t0 < 50);
});

test('a rate-limit answer pauses the mailbox and halves its parallelism, which then grows back', async () => {
  const throttle = new GmailThrottle({ unitsPerSecond: 250, maxInFlight: 16, minInFlight: 4 });
  (await throttle.acquire('box', 5))();
  throttle.penalize('box', 300);
  throttle.penalize('box', 300); // the same burst: halved once
  assert.equal(throttle.state('box')?.limit, 8);
  const t0 = Date.now();
  (await throttle.acquire('box', 5))();
  assert.ok(Date.now() - t0 >= 280, 'waited out the pause');
});

test('a waiting call can be cancelled', async () => {
  const throttle = new GmailThrottle({ unitsPerSecond: 250, maxInFlight: 1 });
  const hold = await throttle.acquire('box', 5);
  const stop = new AbortController();
  const waiting = throttle.acquire('box', 5, stop.signal);
  stop.abort(new Error('stopped'));
  await assert.rejects(waiting, /stopped/);
  hold();
  (await throttle.acquire('box', 5))();
});

test('the Gmail client refreshes an expired token once for parallel calls and retries rate limits and dropped connections', async () => {
  const crypto = new CryptoService('x'.repeat(32));
  const expired: OAuthCredentials = { accessToken: 'old', refreshToken: 'refresh', expiryDate: Date.now() - 1000 };
  const account = {
    _id: 'acc-1', userId: 'u', email: 'me@gmail.com', status: 'connected', syncStatus: 'idle',
    credentials: crypto.encryptJson(expired), createdAt: 0, updatedAt: 0,
  } as EmailAccount;
  const accounts = { updateOne: async () => ({ matchedCount: 1 }) } as unknown as Collection<EmailAccount>;
  const gmail = new GmailService(accounts, crypto, { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });

  let refreshes = 0;
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      refreshes++;
      await sleep(20);
      return Response.json({ access_token: 'fresh', expires_in: 3600 });
    }
    calls++;
    if (calls === 1) return new Response('{"error":{"message":"Too many concurrent requests for user"}}', { status: 429, headers: { 'retry-after': '0.2' } });
    if (calls === 2) throw new TypeError('fetch failed');
    return Response.json({ emailAddress: 'me@gmail.com', historyId: '7' });
  }) as typeof fetch;
  try {
    const results = await Promise.all(Array.from({ length: 5 }, () => gmail.getProfile(account)));
    assert.equal(refreshes, 1, 'one refresh served every parallel call');
    assert.ok(results.every((r) => r.historyId === '7'));
    assert.equal(calls, 7, 'the rate-limited and the dropped call were retried');
  } finally {
    globalThis.fetch = realFetch;
  }
});
