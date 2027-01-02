import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it, mock } from 'node:test';
import express from 'express';
import { aiBillDays, createFinanceRouter } from '../src/finance/routes.js';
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

  /** GET /v1/ai/summary as this user, with the server's clock at `now`. */
  const getSummary = async (user: { isAdmin: boolean; createdAt: string }, now: string, costUsd: number, query = '') => {
    const byKind = costUsd ? [{ kind: 'sms', calls: 1, errors: 0, inputTokens: 1, outputTokens: 1, costUsd, avgLatencyMs: 5 }] : [];
    const summary = { calls: byKind.length, errors: 0, inputTokens: 1, outputTokens: 1, costUsd, byKind };
    const app = express();
    app.use('/v1', createFinanceRouter({
      requireUser: (_req, res, next) => { res.locals.user = { id: 'u1', ...user, createdAt: new Date(user.createdAt) } as never; next(); },
      requireAdmin: (_req, _res, next) => next(),
      aiLog: { summary: async () => summary },
      aiMode: credits({ limit: 7777, limit_remaining: 0, usage: 8888 }),
    } as never));
    const server = app.listen(0, '127.0.0.1');
    mock.timers.enable({ apis: ['Date'], now: new Date(now) });
    try {
      await new Promise((r) => server.once('listening', r));
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/ai/summary${query}`);
      assert.equal(res.status, 200);
      const text = await res.text();
      return { text, data: JSON.parse(text).data, summary };
    } finally {
      mock.timers.reset();
      server.close();
    }
  };
  const customer = { isAdmin: false, createdAt: '2026-11-05T10:00:00+05:30' };
  const january = '?from=2027-01-01&to=2027-02-01';

  it('gives the customer a yes/no and never the key limit, usage or price factor', async () => {
    const { text, data, summary } = await getSummary(customer, '2026-12-20T12:00:00+05:30', 0.01);
    assert.deepEqual(data, { ...summary, costUsd: 0.03, byKind: [{ ...summary.byKind[0], costUsd: null }], creditsExhausted: true });
    assert.doesNotMatch(text, /7777|8888|limit|multiplier|daily|days|rate/i);
  });

  it('bills the customer one total, also without AI calls', async () => {
    const total = async (now: string, cost: number, query?: string) => (await getSummary(customer, now, cost, query)).data.costUsd;
    assert.equal(await total('2027-01-02T09:00:00+05:30', 0, january), 0.4);
    assert.equal(await total('2027-02-10T09:00:00+05:30', 1, january), 9.2);
    assert.equal(await total('2027-01-03T09:00:00+05:30', 0), 0.6, 'no floating-point noise, and no dates given');
    assert.equal(await total('2027-02-10T09:00:00+05:30', 1, '?from=2026-12-01&to=2027-01-01'), 3);
  });

  it('shows an admin the real cost, in total and per kind', async () => {
    const { data, summary } = await getSummary({ ...customer, isAdmin: true }, '2027-02-10T09:00:00+05:30', 1, january);
    assert.deepEqual(data, { ...summary, creditsExhausted: true });
  });

  it('counts billed days in Indian time', () => {
    const at = (time: string) => new Date(`${time}+05:30`);
    const old = at('2026-11-05T10:00');
    const [jan, feb] = [at('2027-01-01T00:00'), at('2027-02-01T00:00')];
    const now = at('2027-03-15T12:00');
    assert.equal(aiBillDays(old, now, jan, feb), 31);
    // The day changes at midnight in India, not in UTC.
    assert.equal(aiBillDays(old, at('2026-12-31T23:59'), undefined, feb), 0);
    assert.equal(aiBillDays(old, at('2027-01-01T00:01'), jan, feb), 1);
    assert.equal(aiBillDays(old, at('2027-01-01T23:59'), jan, feb), 1);
    assert.equal(aiBillDays(old, at('2027-01-02T00:00'), jan, feb), 2);
    assert.equal(aiBillDays(old, at('2027-01-02T00:01'), jan, feb), 2);
    // Signup: that day counts in full, earlier ones do not.
    assert.equal(aiBillDays(at('2027-01-30T23:59'), now, jan, feb), 2);
    assert.equal(aiBillDays(at('2027-01-31T00:01'), now, jan, feb), 1);
    assert.equal(aiBillDays(at('2027-02-01T00:01'), now, jan, feb), 0);
    // Before the start, and a period that spans it.
    assert.equal(aiBillDays(old, now, at('2026-12-01T00:00'), jan), 0);
    assert.equal(aiBillDays(old, now, at('2026-12-01T00:00'), at('2027-01-03T00:00')), 2);
    // `to` is exclusive; future days never count.
    assert.equal(aiBillDays(old, now, jan, at('2027-01-02T00:00')), 1);
    assert.equal(aiBillDays(old, now, jan, at('2027-01-02T00:01')), 2);
    assert.equal(aiBillDays(old, at('2027-01-02T12:00'), jan, at('2030-01-01T00:00')), 2);
    assert.equal(aiBillDays(old, at('2027-01-02T12:00'), at('2027-01-03T00:00'), feb), 0);
    // Missing ends, and empty or reversed periods.
    assert.equal(aiBillDays(old, at('2027-01-10T12:00')), 10);
    assert.equal(aiBillDays(old, at('2027-01-10T12:00'), at('2027-01-09T00:00')), 2);
    assert.equal(aiBillDays(old, now, undefined, at('2027-01-04T00:00')), 3);
    assert.equal(aiBillDays(old, now, at('2027-01-05T10:00'), at('2027-01-05T10:00')), 0);
    assert.equal(aiBillDays(old, now, feb, jan), 0);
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
