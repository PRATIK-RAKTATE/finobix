import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import type { ChunkInput, StatementAi } from '../../src/statements/ai.js';
import { StatementExtractor, freshExtraction, statementCollections, storageKey, type StatementCollections } from '../../src/statements/extractor.js';
import type { ChunkRead } from '../../src/statements/reader.js';
import { createBlobStore } from '../../src/shared/blob-store.js';
import { buildPdf } from '../itr/pdf.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;
const skip = !uri && 'set FINOBIX_TEST_MONGODB_URI to run';

// One page, in the layout of an Axis card statement (made-up numbers).
const PAGE = [
  'BT /F1 6 Tf 5 280 Td (Previous Balance 1,000.00 Dr  Total Payment Due 1,450.00 Dr) Tj ET',
  'BT /F1 6 Tf 5 260 Td (01/10/2026 SAMPLE STORE MUMBAI 300.00 Dr) Tj ET',
  'BT /F1 6 Tf 5 240 Td (05/10/2026 PAYMENT RECEIVED 100.00 Cr) Tj ET',
  'BT /F1 6 Tf 5 220 Td (09/10/2026 AUTO/BSNL/628709907888 UTILITIES 250.00 Dr) Tj ET',
].join('\n');

const base: Omit<ChunkRead, 'rows'> = {
  institution: 'Axis Bank', accountLast4: '1111', kind: 'credit_card', periodFrom: '2026-09-20', periodTo: '2026-10-18', openingBalance: 1000, closingBalance: 1450,
};
const good: ChunkRead['rows'] = [
  { page: 1, date: '2026-10-01', narration: 'SAMPLE STORE MUMBAI', ref: null, debit: 300, credit: null, balance: null },
  { page: 1, date: '2026-10-05', narration: 'PAYMENT RECEIVED', ref: null, debit: null, credit: 100, balance: null },
  { page: 1, date: '2026-10-09', narration: 'AUTO/BSNL/628709907888 UTILITIES', ref: '628709907888', debit: 250, credit: null, balance: null },
];

/** Answers in order; records what it was asked. */
class FakeAi implements StatementAi {
  calls: ChunkInput[] = [];
  constructor(private readonly answers: (ChunkRead | Error)[]) {}
  async readChunk(_u: string, _s: string, input: ChunkInput) {
    this.calls.push(input);
    const next = this.answers.length > 1 ? this.answers.shift()! : this.answers[0];
    if (next instanceof Error) throw next;
    return structuredClone(next);
  }
}

let client: MongoClient;
let db: Db;
let c: StatementCollections;
const dir = mkdtempSync(join(tmpdir(), 'stmt-flow-'));
const blobs = createBlobStore({}, { production: false, localDir: dir });

before(async () => {
  if (!uri) return;
  client = await MongoClient.connect(uri);
  db = client.db(`finobix_statements_${process.pid}_${Date.now()}`);
  c = await statementCollections(db);
});
after(async () => {
  if (client) { await db.dropDatabase(); await client.close(); }
  rmSync(dir, { recursive: true, force: true });
});

async function upload(id: string, pdf: Buffer) {
  const statementId = id.padEnd(64, '0');
  await blobs.put('u1', storageKey(statementId), pdf, 'application/pdf');
  await c.documents.insertOne({ _id: statementId, userId: 'u1', filename: `${id}.pdf`, sizeBytes: pdf.length, createdAt: new Date(), saved: true, extraction: freshExtraction() } as never);
  return statementId;
}
const run = async (ai: StatementAi, passwords: string[] = []) => {
  const extractor = new StatementExtractor(c, blobs, ai, async () => passwords);
  while (await extractor.runOnce()) { /* until idle */ }
};
const doc = async (id: string) => (await c.documents.findOne({ _id: id }))!;
const rows = (id: string) => c.rows.find({ statementId: id }).sort({ index: 1 }).toArray();

test('a clean read is verified: rows saved in order, totals reconcile, every call is a separate read', { skip }, async () => {
  const id = await upload('aa', buildPdf(PAGE));
  const ai = new FakeAi([{ ...base, rows: good }]);
  await run(ai);
  const e = (await doc(id)).extraction!;
  assert.equal(e.status, 'verified', JSON.stringify(e.problems));
  assert.equal(e.rowCount, 3);
  assert.equal(e.flaggedRows, 0);
  assert.deepEqual(e.totals, { debitPaise: 55000, creditPaise: 10000, reconciled: true, differencePaise: 0 });
  assert.deepEqual((await rows(id)).map((r) => [r.index, r.date, r.direction, r.amountPaise, r.ref]), [
    [0, '2026-10-01', 'debit', 30000, null], [1, '2026-10-05', 'credit', 10000, null], [2, '2026-10-09', 'debit', 25000, '628709907888'],
  ]);
  // No balance column: two independent readings must agree.
  assert.equal(ai.calls.length, 2);
  assert.notEqual(ai.calls[0].variant, ai.calls[1].variant);
});

test('a reading that misses a row is re-read with the failed check in the prompt, and the fixed reading is kept', { skip }, async () => {
  const id = await upload('bb', buildPdf(PAGE));
  const ai = new FakeAi([{ ...base, rows: good.slice(0, 2) }, { ...base, rows: good }]);
  await run(ai);
  const e = (await doc(id)).extraction!;
  assert.equal(e.status, 'verified', JSON.stringify(e.problems));
  assert.equal(e.rowCount, 3);
  const retry = ai.calls.find((call) => call.problems?.length);
  assert.ok(retry, 'a re-read was asked with the problems');
  assert.ok(retry.problems!.some((p) => /3 lines.*only 2 rows|other does not/.test(p)), retry.problems!.join('\n'));
});

test('an invented amount that never stops is flagged: needs review with the reason, nothing dropped', { skip }, async () => {
  const id = await upload('cc', buildPdf(PAGE));
  const wrong = [...good.slice(0, 2), { ...good[2], debit: 2500 }];
  await run(new FakeAi([{ ...base, rows: wrong }]));
  const e = (await doc(id)).extraction!;
  assert.equal(e.status, 'needs_review');
  assert.equal(e.totals?.reconciled, false);
  assert.ok(e.problems.some((p) => /₹2,500\.00.*not printed/.test(p)), e.problems.join('\n'));
  const saved = await rows(id);
  assert.equal(saved.length, 3);
  assert.ok(saved[2].flags.length > 0);
});

test('a locked PDF asks for its password; a saved password opens it', { skip }, async () => {
  const id = await upload('dd', buildPdf(PAGE, 'secret'));
  await run(new FakeAi([{ ...base, rows: good }]));
  assert.equal((await doc(id)).extraction!.status, 'needs_password');

  await c.documents.updateOne({ _id: id }, { $set: { extraction: freshExtraction() } });
  await run(new FakeAi([{ ...base, rows: good }]), ['secret']);
  assert.equal((await doc(id)).extraction!.status, 'verified');
});

test('an AI outage waits and resumes without losing finished pages; a broken PDF fails with the reason', { skip }, async () => {
  const { BrainerError } = await import('../../src/brainer/index.js');
  const id = await upload('ee', buildPdf(PAGE));
  await run(new FakeAi([new BrainerError('RATE_LIMIT', true)]));
  let e = (await doc(id)).extraction!;
  assert.equal(e.status, 'reading');
  assert.match(e.error ?? '', /Waiting for the AI service/);
  assert.ok(e.claimUntil && e.claimUntil > new Date());

  await c.documents.updateOne({ _id: id }, { $set: { 'extraction.claimUntil': null } });
  await run(new FakeAi([{ ...base, rows: good }]));
  e = (await doc(id)).extraction!;
  assert.equal(e.status, 'verified');

  const broken = await upload('ff', Buffer.from('%PDF-1.4\nnot really a pdf'));
  await run(new FakeAi([{ ...base, rows: good }]));
  const f = (await doc(broken)).extraction!;
  assert.equal(f.status, 'failed');
  assert.ok(f.error);
});

test('no AI credits: the statement stays queued without a call or a longer wait, and is read when AI is back', { skip }, async () => {
  const { AiPausedError } = await import('../../src/shared/ai-credits.js');
  const id = await upload('a9', buildPdf(PAGE));
  let paused = true;
  const ai = new FakeAi([{ ...base, rows: good }]);
  const extractor = new StatementExtractor(c, blobs, ai, async () => [], undefined, async () => paused);
  for (let i = 0; i < 20; i++) assert.equal(await extractor.runOnce(), false);
  assert.equal(ai.calls.length, 0);
  assert.equal((await doc(id)).extraction!.status, 'queued');

  // Credits ran out during the read.
  paused = false;
  await new StatementExtractor(c, blobs, new FakeAi([new AiPausedError()]), async () => []).runOnce();
  const waiting = (await doc(id)).extraction!;
  assert.deepEqual([waiting.status, waiting.claimUntil, waiting.waits ?? 0], ['queued', null, 0]);

  while (await extractor.runOnce()) { /* until idle */ }
  assert.equal((await doc(id)).extraction!.status, 'verified');
});
