import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import express from 'express';
import { createFinanceRouter } from '../src/finance/routes.js';
import { AiCredits } from '../src/shared/ai-credits.js';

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
});
