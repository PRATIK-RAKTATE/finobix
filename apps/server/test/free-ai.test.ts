import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BrainerError, type Brainer } from '../src/brainer/index.js';
import { demoModels, localConfiguration } from '../src/brainer/demo.js';
import { InferenceEngine, inferenceMethods } from '../src/brainer/inference.js';
import { Management } from '../src/brainer/management.js';
import { MemoryObjects } from '../src/brainer/object-store.js';
import { localKeys, PayloadVault } from '../src/brainer/payload.js';
import { OpenRouter } from '../src/brainer/provider.js';
import { MemoryRepository } from '../src/brainer/repository.js';
import { CaptureStorage } from '../src/brainer/storage.js';
import { BrainerMailAi } from '../src/mail/ai.service.js';
import { AiCredits, AiPausedError } from '../src/shared/ai-credits.js';
import { AiMode, type AiModeName } from '../src/shared/ai-mode.js';
import { FreeAi, type FreeJob, type FreeModel } from '../src/shared/free-ai.js';
import { BrainerBillVerifier } from '../src/statements/bill-verify.js';

const MODELS: Record<FreeJob, FreeModel[]> = {
  decision: [{ id: 'a/decider:free', asks: 'questions', tested: true }, { id: 'b/chat:free', asks: 'chat', tested: true }],
  text: [{ id: 'b/chat:free', asks: 'chat', tested: true }, { id: 'c/chat:free', asks: 'chat', tested: true }],
  vision: [],
};
type Sent = { requestId: string; freeModel?: string; input: Record<string, unknown> };

function setup(options: { models?: Record<FreeJob, FreeModel[]>; remaining?: number; mode?: AiModeName } = {}) {
  const t = {
    now: 0, mode: options.mode ?? 'free' as AiModeName, remaining: options.remaining ?? 1000, sent: [] as Sent[],
    price: '0', zdr: ['a/decider:free', 'b/chat:free', 'c/chat:free', 'd/other:free'],
    answer: (_: Sent): unknown => assert.fail('no call expected'),
  };
  const fetcher = (async (url: string) => {
    if (url.endsWith('/key')) return Response.json({ data: { free_model_daily_requests: { used: 0, limit: 1000, remaining: t.remaining } } });
    if (url.endsWith('/endpoints/zdr')) return Response.json({ data: t.zdr.map((model_id) => ({ model_id })) });
    const model = (id: string, endpoint: string) => ({ id, pricing: { prompt: t.price, completion: '0' }, endpoints: [endpoint] });
    return Response.json({ data: [model('a/decider:free', '/api/v1/decisions'), ...['b/chat:free', 'c/chat:free', 'd/other:free'].map((id) => model(id, '/api/v1/chat/completions'))] });
  }) as unknown as typeof fetch;
  const free = new FreeAi({ key: 'k', models: options.models ?? MODELS, fetcher, now: () => t.now });
  const call = async (request: Sent) => {
    t.sent.push(request);
    return { output: { text: null, decision: t.answer(request) }, usage: {}, model: request.freeModel ?? 'paid', provider: 'fake' };
  };
  const tiers = { low: call, medium: call, high: call };
  const credits = new AiCredits('k', async () => Response.json({ data: { limit_remaining: 5 } }));
  const mode = new AiMode(async () => t.mode, credits, free);
  const brainer = (priority: 'waiting' | 'background') => mode.brainer({ decisions: tiers, vision: tiers } as never as Brainer, priority);
  return { t, free, mode, brainer };
}

const email = { i: 0, from: 'alerts@bank.test', subject: 'Rs 500 debited', date: '2026-12-02', labels: [], attachments: [], text: 'Rs 500 debited' };
const categories = [{ id: 'food', label: 'Food' }, { id: 'uncategorized', label: 'Other' }];
const answers = { m0_finance: { type: 'noul', noul: 0.9 }, m0_type: { type: 'choice', choice: 'bank_alert' }, m0_category: { type: 'choice', choice: 'food' } };
const sorted = [{ i: 0, isFinance: true, type: 'bank_alert', categoryId: 'food', confidence: 0.9 }];
const schema = { name: 's', schema: { type: 'object', required: ['n'], properties: { n: { type: ['number', 'null'] } } } };
const read = (b: Brainer, id = 'r1') => b.decisions.medium({ requestId: id, input: { messages: [], schema } as never });

describe('Free AI mode', () => {
  it('sorts mail with a model that only answers questions', async () => {
    const { t, brainer } = setup();
    t.answer = () => answers;
    assert.deepEqual(await new BrainerMailAi(brainer('background')).classify('u', [email], categories, 'm'), sorted);
    assert.equal(t.sent[0]!.freeModel, 'a/decider:free');
    assert.deepEqual(Object.keys(t.sent[0]!.input), ['state', 'questions']);
  });

  it('moves to the next model after an error or an unusable answer, never to a paid one', async () => {
    const { t, brainer } = setup();
    t.answer = (r) => { if (r.freeModel === 'a/decider:free') throw new BrainerError('PROVIDER', true, 429); return { items: sorted }; };
    assert.deepEqual(await new BrainerMailAi(brainer('background')).classify('u', [email], categories, 'm'), sorted);
    assert.ok('messages' in t.sent[1]!.input);
    t.answer = (r) => (r.freeModel === 'b/chat:free' ? { n: 'x' } : { n: 1 });
    assert.deepEqual((await read(brainer('waiting'))).output.decision, { n: 1 });
    assert.ok(t.sent.every((r) => r.freeModel?.endsWith(':free')));
    assert.equal(new Set(t.sent.map((r) => r.requestId)).size, t.sent.length);
  });

  it('checks bills from separate answers', async () => {
    const { t, brainer } = setup();
    t.answer = () => ({
      c0_verdict: { choice: 'same_payment' }, c0_kind: { choice: 'receipt' }, c0_section: { choice: 'none' },
      c0_amount: { value: 500 }, c0_date: { value: '2026-12-02' }, c0_invoice: { value: null }, c0_gstin: { value: null }, c0_seller: { value: 'Shop' },
    });
    const [bill] = await new BrainerBillVerifier(brainer('waiting')).verify('u', 'row', {
      row: { date: '2026-12-02', narration: 'SHOP', ref: null, amountRupees: '500.00', cardLast4: null },
      candidates: [{ key: 'k1', from: 'shop@test', subject: 'Receipt', mailDate: '2026-12-02', daysAfterRow: 0, text: 'Rs 500' }] as never,
    });
    assert.equal(bill!.verdict, 'same_payment');
    assert.equal(bill!.amountShown, 500);
    assert.equal(bill!.itrSection, null);
  });

  it('rests a job after every model failed at the provider, then tries again', async () => {
    const { t, mode, brainer } = setup();
    t.answer = () => { throw new BrainerError('PROVIDER', true, 503); };
    await assert.rejects(read(brainer('waiting')), (e) => e instanceof AiPausedError && e.sent && e.retryAfterMs! > 0);
    assert.equal(t.sent.length, 2);
    assert.equal(await mode.paused('text', 'waiting'), true);
    assert.equal(await mode.paused('decision', 'waiting'), false);
    await assert.rejects(read(brainer('waiting'), 'r2'), AiPausedError);
    assert.equal(t.sent.length, 2);
    t.now += 3 * 60_000;
    assert.equal(await mode.paused('text', 'waiting'), false);
  });

  it('keeps the last fifth of the day for work a user waits on, and stops at zero', async () => {
    const { t, mode, brainer } = setup({ remaining: 200 });
    t.answer = () => ({ n: 1 });
    assert.equal(await mode.paused('text', 'background'), true);
    await assert.rejects(read(brainer('background')), AiPausedError);
    await read(brainer('waiting'));
    t.remaining = 0;
    t.now += 61_000;
    await assert.rejects(read(brainer('waiting'), 'r2'), /used up for today/);
    assert.equal(t.sent.length, 1);
  });

  it('drops a model that starts to cost money or to keep data', async () => {
    for (const change of [{ price: '0.000001' }, { zdr: [] }]) {
      const { t, free, brainer } = setup();
      Object.assign(t, change);
      await assert.rejects(read(brainer('waiting')), AiPausedError);
      assert.equal((await free.status()).ready, false);
      assert.equal(t.sent.length, 0);
    }
  });

  it('images wait, and only that item waits', async () => {
    const { brainer, mode } = setup();
    await assert.rejects(brainer('waiting').vision.low({ requestId: 'r', input: {} as never }), (e) => e instanceof AiPausedError && !e.sent && e.retryAfterMs! > 0);
    assert.equal(await mode.paused('text', 'waiting'), false);
  });

  it('paid mode sends the paid request and no free model', async () => {
    const { t, brainer } = setup({ mode: 'paid' });
    t.answer = () => ({ items: sorted });
    await new BrainerMailAi(brainer('background')).classify('u', [email], categories, 'm');
    assert.equal(t.sent[0]!.freeModel, undefined);
    assert.ok('messages' in t.sent[0]!.input);
  });

  it('uses a model whose accuracy is not tested yet, and says so', async () => {
    const untested = { ...MODELS, text: MODELS.text.map((m) => ({ ...m, tested: false })) };
    const { t, free, brainer } = setup({ models: untested });
    t.answer = () => ({ n: 1 });
    assert.deepEqual((await read(brainer('waiting'))).output.decision, { n: 1 });
    const status = await free.status();
    assert.equal(status.ready, true);
    assert.ok(status.models.filter((m) => m.job === 'text').every((m) => m.state === 'not_tested'));
  });
});

describe('Brainer free model calls', () => {
  it('sends the price and privacy rules, and refuses a model that costs money', async (t) => {
    const bodies: { url: string; body: Record<string, unknown> }[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string | URL, init?: RequestInit) => {
      bodies.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return Response.json(String(url).endsWith('/decisions')
        ? { id: 'x', model: 'a/decider:free', answers: { q: { type: 'noul', noul: 1 } }, usage: { input_tokens: 1, output_tokens: 1 } }
        : { id: 'x', model: 'b/chat:free', choices: [{ message: { content: '{"n":1}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    });
    const repository = new MemoryRepository();
    const keys = localKeys();
    const storage = new CaptureStorage(repository, new PayloadVault(new MemoryObjects(), keys.writer, keys.reader));
    const provider = new OpenRouter('test-key');
    const engine = new InferenceEngine(repository, provider, storage);
    await new Management(repository, provider, storage, engine).seedLocal(localConfiguration(), demoModels);
    const model = (id: string, endpoint: string, prompt: number) => repository.put('models', {
      ...demoModels[0]!, _id: id, id, capabilities: ['decisions'], endpoints: { decisions: endpoint }, pricing: { prompt, completion: 0 },
    } as never);
    await model('a/decider:free', '/decisions', 0);
    await model('b/chat:free', '/chat/completions', 0);
    await model('p/paid', '/chat/completions', 1);
    const sdk = inferenceMethods(async () => engine);
    const rules = { data_collection: 'deny', zdr: true, require_parameters: true, max_price: { prompt: 0, completion: 0, request: 0, image: 0 } };

    await sdk.decisions.low({ requestId: 'q1', freeModel: 'a/decider:free', input: { state: { a: 1 }, questions: { q: { type: 'noul', instructions: 'Yes?' } } } as never });
    await sdk.decisions.low({ requestId: 'q2', freeModel: 'b/chat:free', input: { messages: [{ role: 'user', content: 'hi' }], schema } as never });
    assert.equal(bodies[0]!.url, 'https://openrouter.ai/api/v1/decisions');
    for (const { body } of bodies) assert.deepEqual(body.provider, rules);
    await assert.rejects(sdk.decisions.low({ requestId: 'q3', freeModel: 'p/paid', input: { messages: [{ role: 'user', content: 'hi' }], schema } as never }), BrainerError);
    assert.equal(bodies.length, 2);
  });
});
