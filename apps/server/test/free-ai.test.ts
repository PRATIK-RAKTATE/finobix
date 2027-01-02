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
import { BrainerExtractor, currencyProblem, Extracted, isRetryable } from '../src/finance/extraction.service.js';
import { BrainerMailAi } from '../src/mail/ai.service.js';
import { AiCredits, AiPausedError } from '../src/shared/ai-credits.js';
import { AiMode, type AiModeName } from '../src/shared/ai-mode.js';
import { quotedAmount, quotedDate } from '../src/shared/quoted-text.js';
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
    // As the provider does: a question type the deciders do not take fails the whole request (OpenRouter docs, 27 Dec 2026).
    for (const q of Object.values((request.input.questions ?? {}) as Record<string, { type: string }>)) {
      if (!['noul', 'predicate', 'choice', 'score', 'extract_text', 'multi_extract_text'].includes(q.type)) throw new BrainerError('PROVIDER', false, 400);
    }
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
      c0_amount: { value: 'Rs 500' }, c0_date: { value: '02/12/2026' }, c0_invoice: { value: null }, c0_gstin: { value: null }, c0_seller: { value: 'Shop' },
    });
    const [bill] = await new BrainerBillVerifier(brainer('waiting')).verify('u', 'row', {
      row: { date: '2026-12-02', narration: 'SHOP', ref: null, amountRupees: '500.00', cardLast4: null },
      candidates: [{ key: 'k1', from: 'shop@test', subject: 'Receipt', mailDate: '2026-12-02', daysAfterRow: 0, text: 'Shop: Rs 500 paid on 02/12/2026' }] as never,
    });
    assert.equal(bill!.verdict, 'same_payment');
    assert.equal(bill!.amountShown, 500);
    assert.equal(bill!.invoiceDate, '2026-12-02');
    assert.equal(bill!.seller, 'Shop');
    assert.equal(bill!.itrSection, null);
  });

  const payment = {
    isTransaction: { noul: 0.97 }, direction: { choice: 'debit' }, amount: { value: 'Rs 349.50' }, currency: { choice: 'INR' }, occurredOn: { value: '02-12-26' },
    merchant: { value: 'Swiggy' }, categoryId: { choice: 'food' }, accountLast4: { value: 'XX4321' }, institution: { value: null }, channel: { choice: 'upi' },
  };
  const chatPayment = { isTransaction: true, direction: 'debit', amount: 20, currency: 'INR', occurredOn: null, merchant: null, categoryId: 'food', accountLast4: null, institution: null, channel: 'upi' };

  it('reads a payment with a model that only answers questions', async () => {
    const { t, brainer } = setup();
    t.answer = () => payment;
    const got = await new BrainerExtractor(brainer('waiting')).fromText('Rs 349.50 debited from A/c XX4321 to Swiggy on 02-12-26');
    assert.equal(t.sent[0]!.freeModel, 'a/decider:free');
    assert.deepEqual(got, { isTransaction: true, direction: 'debit', amount: 349.5, currency: 'INR', occurredOn: '2026-12-02', merchant: 'Swiggy', categoryId: 'food', accountLast4: '4321', institution: null, channel: 'upi' });
  });

  it('asks the next model when a payment has no amount, instead of dropping the payment', async () => {
    const { t, brainer } = setup();
    t.answer = (r) => (r.freeModel === 'a/decider:free' ? { ...payment, amount: { value: null } } : chatPayment);
    assert.equal((await new BrainerExtractor(brainer('waiting')).fromText('Rs 20 paid')).amount, 20);
    assert.equal(t.sent.length, 2);
  });

  it('retries a payment later when one model could not read it and the other was busy', async () => {
    const { t, brainer } = setup();
    t.answer = (r) => { if (r.freeModel === 'a/decider:free') return { ...payment, amount: { value: null } }; throw new BrainerError('PROVIDER', true, 429); };
    await assert.rejects(new BrainerExtractor(brainer('waiting')).fromText('Rs 20 paid'), (e) => !(e instanceof AiPausedError) && isRetryable(e));
  });

  it('ignores a quoted value that is not in the message', async () => {
    const { t, brainer } = setup();
    t.answer = (r) => (r.freeModel === 'a/decider:free' ? payment : chatPayment);
    assert.equal((await new BrainerExtractor(brainer('waiting')).fromText('Rs 20 paid')).amount, 20);
  });

  it('reads quoted amounts and dates, and gives nothing when they are unclear', () => {
    const inr = (v: string) => quotedAmount(v, 'INR');
    assert.deepEqual(['Rs.500', '₹1,00,000.50', 'INR 2,550.19/-', '500.'].map(inr), [500, 100000.5, 2550.19, 500]);
    assert.deepEqual(['$20', 'USD20', '1.5 lakh', '1234,56', '1.234,56', '100 or 200', 'none'].map(inr), Array(7).fill(null));
    assert.equal(quotedAmount('$20.00', 'USD'), 20);
    assert.equal(quotedAmount('Rs 20', 'USD'), null);
    assert.deepEqual(['02-12-26', '2/12/2026', '2nd December 2026', '02Dec26', 'Dec 2, 2026', '2026-12-02T10:00', 'Wed, 02 Dec 2026 10:33'].map(quotedDate), Array(7).fill('2026-12-02'));
    assert.deepEqual(['31-02-2026', '02 Dec', '02 Dec 10:33', '12/2026', 'today'].map(quotedDate), Array(5).fill(null));
  });

  it('keeps an answer that writes the date or card as the message does', () => {
    const answer = {
      isTransaction: true, direction: 'debit', amount: 48, currency: 'USD', occurredOn: '23-12-2026', merchant: 'NOTION LABS INC',
      categoryId: 'shopping', accountLast4: 'XX1000', institution: 'American Express', channel: 'card',
    };
    const read = Extracted.parse(answer);
    assert.deepEqual([read.occurredOn, read.accountLast4, read.amount, read.currency], ['2026-12-23', '1000', 48, 'USD']);
    assert.equal(Extracted.parse({ ...answer, occurredOn: '2026-12-23' }).occurredOn, '2026-12-23');
    for (const unclear of [null, 'yesterday', '31-02-2026']) assert.equal(Extracted.parse({ ...answer, occurredOn: unclear }).occurredOn, null);
    assert.equal(Extracted.parse({ ...answer, merchant: 'x'.repeat(500) }).merchant?.length, 120);
    assert.throws(() => Extracted.parse({ ...answer, amount: null }), 'an answer without an amount is still refused');
  });

  it('never takes an unknown currency for rupees', async () => {
    const { t, brainer } = setup();
    t.answer = () => ({ ...payment, amount: { value: 'CHF 349.50' }, currency: { choice: 'OTHER' } });
    assert.ok(currencyProblem(await new BrainerExtractor(brainer('waiting')).fromText('CHF 349.50 paid')));
  });

  it('reads a payment mail with a model that only answers questions', async () => {
    const { t, brainer } = setup();
    t.answer = () => ({
      moneyMoved: { noul: 0.9 }, direction: { choice: 'debit' }, amount: { value: '₹2,550.19' }, currency: { choice: 'INR' }, txnDate: { value: '2 Dec 2026' },
      merchant: { value: 'Shop' }, invoiceNo: { value: null }, reference: { value: null }, accountLast4: { value: null }, upiVpa: { value: null }, gstAmount: { value: null },
      itrSection: { choice: 'none' }, type: { choice: 'receipt' },
    });
    const got = await new BrainerMailAi(brainer('background')).extract('u', { from: 'a@shop.test', subject: 'Receipt', date: '2026-12-02', text: 'Shop: total ₹2,550.19 paid on 2 Dec 2026' }, 'm');
    assert.equal(t.sent[0]!.freeModel, 'a/decider:free');
    assert.deepEqual([got.title, got.amount, got.amountText, got.txnDate, got.merchant, got.moneyMoved, got.itrSectionHint, got.type], ['Receipt', 2550.19, '₹2,550.19', '2026-12-02', 'Shop', true, null, 'receipt']);
  });

  it('shows why a model failed, not that calls to it are held back', async () => {
    const { t, free, brainer } = setup();
    t.answer = () => { throw new BrainerError('PROVIDER', true, 429); };
    await assert.rejects(read(brainer('waiting')), AiPausedError);
    t.now += 3 * 60_000;
    t.answer = () => { throw new BrainerError('CIRCUIT_OPEN', true); };
    await assert.rejects(read(brainer('waiting'), 'r2'), (e) => e instanceof AiPausedError && !e.sent);
    assert.deepEqual((await free.status()).resting, [{ job: 'text', reason: 'provider is busy, error 429' }]);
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

  it('leaves a busy model alone for a while instead of asking it for every item', async () => {
    const { t, brainer } = setup();
    const asked = () => t.sent.splice(0).map((r) => r.freeModel![0]).join('');
    t.answer = (r) => { if (r.freeModel === 'b/chat:free') throw new BrainerError('PROVIDER', true, 429); return { n: 1 }; };
    await read(brainer('waiting'), 'r1');
    await read(brainer('waiting'), 'r2');
    assert.equal(asked(), 'bcc');
    t.now += 11_000;
    await read(brainer('waiting'), 'r3');
    t.now += 11_000;
    await read(brainer('waiting'), 'r4');
    assert.equal(asked(), 'bcc');
  });

  it('asks the model that answers most often first', async () => {
    const { t, brainer } = setup();
    t.answer = (r) => { if (r.freeModel === 'b/chat:free') throw new BrainerError('PROVIDER', true, 429); return { n: 1 }; };
    for (let i = 0; i < 5; i++) { await read(brainer('waiting'), `r${i}`); t.now += 3 * 60_000; }
    t.sent.length = 0;
    await read(brainer('waiting'), 'last');
    assert.deepEqual(t.sent.map((r) => r.freeModel), ['c/chat:free']);
  });

  it('says busy, not budget, and lets the item try again soon', async () => {
    const { t, brainer } = setup();
    t.answer = () => { throw new BrainerError('PROVIDER', true, 429); };
    await assert.rejects(read(brainer('waiting')), (e) => e instanceof AiPausedError && e.sent && e.code === 'BUSY' && e.retryAfterMs === 10_000);
    t.now += 10_000;
    t.answer = () => ({ n: 1 });
    await read(brainer('waiting'), 'r2');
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
