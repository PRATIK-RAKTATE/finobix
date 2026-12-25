import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import express from 'express';
import { createFinanceRouter } from '../src/finance/routes.js';
import { BrainerError } from '../src/brainer/index.js';
import { AiCredits, AiPausedError, CHECK_EVERY_MS } from '../src/shared/ai-credits.js';

const credits = (data: unknown, status = 200) => new AiCredits('test-key', async () => Response.json({ data }, { status }));

describe('AI credits', () => {
  it('is exhausted only when the key limit or budget is used up', async () => {
    assert.equal(await credits({ limit: 20, limit_remaining: 0 }).exhausted(), true);
    assert.equal(await credits({ limit: null, limit_remaining: null, effective_budget: { remaining_usd: -0.1 } }).exhausted(), true);
    assert.equal(await credits({ limit: 20, limit_remaining: 0.5 }).exhausted(), false);
    assert.equal(await credits({ limit: null, limit_remaining: null }).exhausted(), false);
  });

  it('does not claim 0 credits when the provider cannot be asked', async () => {
    assert.equal(await credits({ limit_remaining: 0 }, 500).exhausted(), false);
    assert.equal(await new AiCredits('test-key', async () => { throw new Error('offline'); }).exhausted(), false);
    assert.equal(await new AiCredits(undefined, async () => assert.fail('no key, no request')).exhausted(), false);
  });

  it('asks the provider once for repeated page loads', async () => {
    let asked = 0;
    const c = new AiCredits('test-key', async () => { asked++; return Response.json({ data: { limit_remaining: 0 } }); });
    await Promise.all([c.exhausted(), c.exhausted()]);
    await c.exhausted();
    assert.equal(asked, 1);
  });

  it('gives the customer a yes/no and never the key limit, usage or price factor', async () => {
    const summary = { calls: 1, errors: 0, inputTokens: 1, outputTokens: 1, costUsd: 0.01, byKind: [] };
    const app = express();
    app.use('/v1', createFinanceRouter({
      requireUser: (_req, res, next) => { res.locals.user = { id: 'u1', isAdmin: false } as never; next(); },
      requireAdmin: (_req, _res, next) => next(),
      aiLog: { summary: async () => summary },
      aiCredits: credits({ limit: 7777, limit_remaining: 0, usage: 8888 }),
    } as never));
    const server = app.listen(0, '127.0.0.1');
    try {
      await new Promise((r) => server.once('listening', r));
      const text = await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/ai/summary`)).text();
      assert.deepEqual(JSON.parse(text).data, { ...summary, costUsd: 0.03, creditsExhausted: true });
      assert.doesNotMatch(text, /7777|8888|limit|multiplier/i);
    } finally {
      server.close();
    }
  });

  /** A key whose answer and clock the test controls. */
  const controlled = (limitRemaining: number | null) => {
    const t = { now: 1_000_000, checks: 0, answer: (): Response => Response.json({ data: { limit_remaining: limitRemaining } }) };
    return { t, c: new AiCredits('test-key', async () => { t.checks++; return t.answer(); }, () => t.now) };
  };
  const refuse = (status: number, retryAfterMs?: number) => async () => { throw new BrainerError('PROVIDER', false, status, retryAfterMs); };
  const never = async () => assert.fail('the provider must not be called');

  it('while the limit is spent no call is made, the key is checked every 5 minutes, and it resumes by itself', async () => {
    const { t, c } = controlled(0);
    for (let minute = 0; minute < 15; minute++) {
      for (let k = 0; k < 50; k++) await assert.rejects(c.run(never), (e) => e instanceof AiPausedError && !e.sent);
      t.now += 60_000;
    }
    assert.equal(t.checks, 3);
    t.answer = () => Response.json({ data: { limit_remaining: 5 } });
    t.now += CHECK_EVERY_MS;
    assert.equal(await c.run(async () => 'read'), 'read');
    assert.equal(await c.exhausted(), false);
  });

  it('a 402 pauses at once; with a healthy key one call at a time tries again after 5 minutes', async () => {
    const { t, c } = controlled(null);
    await assert.rejects(c.run(refuse(402)), (e) => e instanceof AiPausedError && e.sent);
    assert.equal(await c.exhausted(), true);
    t.now += CHECK_EVERY_MS - 1;
    await assert.rejects(c.run(never), AiPausedError);
    t.now += 1;
    // Still refused: only one of the waiting calls reaches the provider.
    let asked = 0;
    const calls = Array.from({ length: 10 }, () => c.run(async () => { asked++; return refuse(402)(); }));
    assert.ok((await Promise.allSettled(calls)).every((r) => r.status === 'rejected'));
    assert.equal(asked, 1);
    assert.equal(await c.paused(), true);
    t.now += CHECK_EVERY_MS;
    assert.equal(await c.run(async () => 'read'), 'read');
    assert.deepEqual(await Promise.all([c.run(async () => 1), c.run(async () => 2)]), [1, 2]);
  });

  it('a 403 pauses only when the key check confirms it; other errors never pause', async () => {
    const { t, c } = controlled(1);
    await assert.rejects(c.run(refuse(403)), (e) => !(e instanceof AiPausedError));
    await assert.rejects(c.run(refuse(500)), (e) => !(e instanceof AiPausedError));
    await assert.rejects(c.run(refuse(402, 2_000)), (e) => !(e instanceof AiPausedError));
    assert.equal(await c.paused(), false);
    t.now += CHECK_EVERY_MS;
    assert.equal(await c.paused(), false);
    t.answer = () => Response.json({ data: { limit_remaining: 0 } });
    await assert.rejects(c.run(refuse(403)), (e) => e instanceof AiPausedError && e.sent);
    assert.equal(await c.exhausted(), true);
  });

  it('keeps the last known state while the provider cannot be asked', async () => {
    const { t, c } = controlled(0);
    assert.equal(await c.exhausted(), true);
    t.answer = () => new Response('', { status: 503 });
    t.now += CHECK_EVERY_MS;
    assert.equal(await c.exhausted(), true);
    assert.equal(t.checks, 2);
  });
});
