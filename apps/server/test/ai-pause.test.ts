import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import { BrainerError, type Brainer } from '../src/brainer/index.js';
import { AiLogService } from '../src/finance/ai-log.service.js';
import { CapturesService } from '../src/finance/captures.service.js';
import { BrainerExtractor } from '../src/finance/extraction.service.js';
import { financeCollections, type FinanceCollections } from '../src/finance/models.js';
import { TransactionsService } from '../src/finance/transactions.service.js';
import { BrainerMailAi } from '../src/mail/ai.service.js';
import { mailCollections, type MailCollections } from '../src/mail/models.js';
import { MailPipeline } from '../src/mail/pipeline.service.js';
import { MailStore } from '../src/mail/store.service.js';
import { AiCredits, CHECK_EVERY_MS, withCredits } from '../src/shared/ai-credits.js';
import { createBlobStore } from '../src/shared/blob-store.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;

/** The real mail and finance workers, with only the provider and the key check faked. */
describe('Workers without AI credits', { skip: !uri && 'set FINOBIX_TEST_MONGODB_URI to run' }, () => {
  let client: MongoClient;
  let db: Db;
  let mail: MailCollections;
  let finance: FinanceCollections;
  let limitRemaining = 0;
  let checks = 0;
  let now = 0;
  let calls = 0;
  let provider: () => unknown = () => assert.fail('the provider must not be called');
  let pipeline: MailPipeline;
  let captures: CapturesService;
  let captureId: string;

  before(async () => {
    client = await MongoClient.connect(uri!);
    db = client.db(`finobix_ai_pause_${process.pid}_${Date.now()}`);
    mail = await mailCollections(db);
    finance = await financeCollections(db);
    const call = async () => { calls++; return { output: { text: null, decision: provider() }, usage: {}, model: 'fake', provider: 'fake' }; };
    const tiers = { low: call, medium: call, high: call };
    const credits = new AiCredits('test-key', async () => { checks++; return Response.json({ data: { limit_remaining: limitRemaining } }); }, () => now);
    const brainer = withCredits({ decisions: tiers, vision: tiers } as never as Brainer, credits);
    const record = new AiLogService(finance).recorder;
    const blobs = createBlobStore({}, { production: false, localDir: '/nonexistent' });
    const store = new MailStore(mail, blobs, { getAttachmentBytes: async () => Buffer.alloc(0) } as never);
    const paused = () => credits.paused();
    pipeline = new MailPipeline(mail, store, new BrainerMailAi(brainer, record), async () => [{ id: 'uncategorized', label: 'Other' }], 0, undefined, undefined, paused);
    captures = new CapturesService(finance, new TransactionsService(finance), blobs, new BrainerExtractor(brainer, record), async () => true, paused);
    const doc = (stage: string) => ({
      _id: randomUUID(), userId: 'u1', accountId: 'a1', gmailId: stage, stage, attempts: 0, error: null, claimUntil: null, claimToken: null, aiPriority: 0,
      from: 'shop@example.com', fromEmail: 'shop@example.com', subject: 'Your invoice', date: new Date(), labelIds: ['INBOX'], attachments: [],
      textHead: 'Total Rs 500', text: 'Total Rs 500', textRef: null, html: null, htmlRef: null, updatedAt: new Date(),
    });
    await mail.messages.insertMany([doc('stored'), doc('classified')] as never[]);
    captureId = (await captures.createText('u1', { text: 'paid 500 to shop' }, null)).doc._id;
  });
  after(async () => { await db?.dropDatabase(); await client?.close(); });

  const tick = async () => [await pipeline.classifyOnce(), await pipeline.extractOnce(), await captures.processNextCapture(), await captures.processNextRawMessage(), await captures.categorizeNext()];
  const waiting = async () => {
    const capture = (await finance.captures.findOne({ _id: captureId }))!;
    return [...(await mail.messages.find().sort({ stage: 1 }).toArray()).map((m) => [m.stage, m.attempts, m.claimUntil, m.error]), [capture.status, capture.attempts, capture.claimUntil, capture.error]];
  };
  const untouched = [['classified', 0, null, null], ['stored', 0, null, null], ['pending', 0, null, null]];

  it('many ticks make no AI call and no activity row, and check the key once per 5 minutes', async () => {
    for (let i = 0; i < 60; i++) {
      assert.deepEqual(await tick(), [false, false, false, false, false]);
      now += 10_000;
    }
    assert.equal(checks, 2, '10 minutes, two checks');
    assert.equal(calls, 0);
    assert.equal(await finance.aiCalls.countDocuments(), 0);
    assert.deepEqual(await waiting(), untouched);
  });

  it('a refused call pauses the rest at once and costs no item an attempt', async () => {
    limitRemaining = 5;
    now += CHECK_EVERY_MS;
    provider = () => { throw new BrainerError('PROVIDER', false, 402); };
    for (let i = 0; i < 20; i++) await tick();
    assert.equal(calls, 1);
    assert.equal(await finance.aiCalls.countDocuments(), 1);
    assert.deepEqual(await waiting(), untouched);
  });

  it('waiting work is processed when AI is back', async () => {
    now += CHECK_EVERY_MS;
    provider = () => ({ items: [{ i: 0, isFinance: false, type: 'newsletter', categoryId: 'uncategorized', confidence: 0.9 }] });
    await mail.messages.updateOne({ stage: 'stored' }, { $set: { textHead: 'News', subject: 'Weekly news' } });
    assert.equal(await pipeline.classifyOnce(), true);
    assert.equal(await mail.messages.countDocuments({ stage: 'done' }), 1);
    provider = () => ({
      title: 'Invoice', direction: 'debit', amount: 500, currency: 'INR', amountText: '500', txnDate: null, merchant: 'Shop', invoiceNo: null, reference: null,
      accountLast4: null, upiVpa: null, gstAmount: null, summary: 'Paid 500', itrSectionHint: null, moneyMoved: true,
    });
    assert.equal(await pipeline.extractOnce(), true);
    assert.equal(await mail.messages.countDocuments({ stage: 'extracted' }), 1);
    provider = () => ({ isTransaction: false, direction: 'debit', amount: 0, currency: 'INR', merchant: null, occurredOn: null, institution: null, accountLast4: null, channel: 'other', categoryId: 'uncategorized' });
    assert.equal(await captures.processNextCapture(), true);
    const capture = (await finance.captures.findOne({ _id: captureId }))!;
    assert.equal(capture.status, 'no_transaction', capture.error ?? '');
  });
});
