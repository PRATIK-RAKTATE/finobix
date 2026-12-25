import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import { financeCollections, type FinanceCollections, type RawMessageDoc } from '../src/finance/models.js';
import { TransactionsService, fromParsed } from '../src/finance/transactions.service.js';
import { parseSms } from '@finobix/parsers';
import { AccuracyRepair } from '../src/repair/accuracy-repair.js';
import { BillMatcher, billCollections, type BillCollections } from '../src/statements/bill-matcher.js';
import { freshExtraction, statementCollections, type StatementCollections } from '../src/statements/extractor.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;
const skip = !uri && 'set FINOBIX_TEST_MONGODB_URI to run';
let client: MongoClient;
let db: Db;
let c: FinanceCollections;
let s: StatementCollections & BillCollections;
let transactions: TransactionsService;
let repair: AccuracyRepair;
before(async () => {
  if (!uri) return;
  client = await new MongoClient(uri).connect();
  db = client.db(`finobix_repair_${process.pid}_${Date.now()}`);
  c = await financeCollections(db);
  s = { ...await statementCollections(db), ...await billCollections(db) };
  transactions = new TransactionsService(c);
  repair = new AccuracyRepair(c, transactions, s, new BillMatcher(db, s, null));
});
after(async () => { if (client) { await db.dropDatabase(); await client.close(); } });

const at = Date.parse('2026-11-20T05:00:00Z');
let n = 0;
/** Stores an SMS; with `into`, the way the old code left a merged one. */
async function sms(userId: string, body: string, minutes: number, into?: string, reference?: string) {
  const raw: RawMessageDoc = {
    _id: `raw${++n}`, userId, source: 'sms', sourceRef: `d:${n}`, deviceId: 'd', sender: 'VM-HDFCBK', subject: null, body, receivedAt: new Date(at + minutes * 60_000),
    status: into ? 'duplicate' : 'parsed', transactionId: into ?? null, attempts: 0, claimUntil: null, error: null, createdAt: new Date(), updatedAt: new Date(),
  };
  let id = into;
  if (!into) {
    const tx = parseSms({ id: raw.sourceRef, address: raw.sender, body, date: raw.receivedAt.getTime() })!.transaction!;
    id = (await transactions.insert(userId, { ...fromParsed(tx, raw.sourceRef), rawMessageId: raw._id, ...(reference ? { reference } : {}) }, { checkDuplicates: false })).doc._id;
    raw.transactionId = id;
  }
  await c.rawMessages.insertOne(raw);
  return id!;
}

test('the report changes nothing; the repair restores payments, keeps user decisions, and a second run finds nothing', { skip }, async () => {
  const first = await sms('u1', 'Rs.100.00 debited from A/c XX4321 to SHOP. UPI Ref 111111111111', 0);
  await sms('u1', 'Rs.100.00 debited from A/c XX4321 to SHOP. UPI Ref 222222222222', 4, first);
  await sms('u1', 'Rs.100.00 credited to A/c XX9999. UPI Ref 111111111111', 0, first);
  await sms('u1', 'Rs.100.00 debited from A/c XX4321. UPI Ref 111111111111', 1, first); // a true duplicate
  const word = await sms('u1', 'Rs.70.00 debited from A/c XX4321 to CAFE. UPI txn successful', 60, undefined, 'successful');
  await sms('u1', 'Rs.80.00 debited from A/c XX4321 to BOOKS. UPI txn successful', 600, word);
  const edited = await sms('u1', 'Rs.60.00 debited from A/c XX4321 to PARK. UPI txn successful', 900, undefined, 'successful');
  await c.transactions.updateOne({ _id: edited }, { $set: { categorySource: 'user' } });

  const snapshot = async () => JSON.stringify([await c.transactions.find().sort({ _id: 1 }).toArray(), await c.rawMessages.find().sort({ _id: 1 }).toArray()]);
  const before = await snapshot();
  const report = await repair.run({ apply: false });
  assert.equal(await snapshot(), before, 'report only');
  assert.deepEqual(report.mergedPayments.map((m) => m.reason).sort(), ['direction', 'reference', 'word_reference']);
  assert.deepEqual(report.wordReferences, [{ transactionId: word, from: 'successful', to: null }]);
  assert.deepEqual(report.skipped, [{ id: edited, reason: 'user_decided' }]);

  await repair.run({ apply: true });
  const all = await c.transactions.find({ userId: 'u1' }).sort({ occurredAt: 1, direction: 1 }).toArray();
  assert.deepEqual(all.map((t) => [t.direction, t.amountPaise]), [['credit', 10000], ['debit', 10000], ['debit', 10000], ['debit', 7000], ['debit', 8000], ['debit', 6000]]);
  assert.equal(all[0].link?.kind, 'self_transfer');
  assert.equal((await transactions.get('u1', edited)).reference, 'successful', 'edited records are left alone');
  assert.equal(await c.repairBackups.countDocuments(), 4);

  const again = await repair.run({ apply: false });
  assert.deepEqual([again.mergedPayments, again.wordReferences, again.unprovenBills], [[], [], []]);
});

test('a rule-confirmed bill without matching amount and date goes back to a suggestion; the user\'s stays', { skip }, async () => {
  const statementId = 's'.padEnd(64, '0');
  await s.documents.insertOne({ _id: statementId, userId: 'u2', filename: 'x.pdf', sizeBytes: 1, saved: true, createdAt: new Date(), extraction: { ...freshExtraction(), status: 'verified' } });
  await s.rows.insertOne({ _id: `${statementId}:0`, userId: 'u2', statementId, index: 0, page: 1, date: '2026-10-14', narration: 'BSNL 631710376799', ref: null, direction: 'debit', amountPaise: 58900, balancePaise: null, flags: [] });
  const bill = (id: string, decidedBy: 'rules' | 'user') => ({
    _id: id, userId: 'u2', statementId, rowKey: '2026-10-14|debit|58900|0', rowIndex: 0, mailId: `mail-${id}`, attachmentId: null, attachmentName: null, link: null, proof: 'mail' as const,
    score: 80, band: 'high' as const, reasons: [], mail: { from: 'x', fromEmail: 'x', subject: 'x', date: new Date(), type: null }, status: 'confirmed' as const, decidedBy, source: 'match' as const, ai: null, updatedAt: new Date(),
  });
  await s.bills.insertMany([bill('old', 'rules'), bill('mine', 'user')]);
  assert.deepEqual((await repair.run({ apply: false, userId: 'u2' })).unprovenBills, [{ billId: 'old' }]);
  await repair.run({ apply: true, userId: 'u2' });
  assert.equal((await s.bills.findOne({ _id: 'old' }))!.status, 'candidate');
  assert.equal((await s.bills.findOne({ _id: 'mine' }))!.status, 'confirmed');
  assert.deepEqual((await repair.run({ apply: false, userId: 'u2' })).unprovenBills, []);
});
