import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import { financeCollections } from '../src/finance/models.js';
import { TransactionsService, type NewTransaction } from '../src/finance/transactions.service.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;
const skip = !uri && 'set FINOBIX_TEST_MONGODB_URI to run';

let client: MongoClient;
let db: Db;
let service: TransactionsService;
before(async () => {
  if (!uri) return;
  client = await new MongoClient(uri).connect();
  db = client.db(`finobix_transactions_${process.pid}_${Date.now()}`);
  service = new TransactionsService(await financeCollections(db));
});
after(async () => { if (client) { await db.dropDatabase(); await client.close(); } });

let n = 0;
const at = (minutes: number) => new Date(Date.parse('2026-11-20T05:00:00Z') + minutes * 60_000);
const tx = (over: Partial<NewTransaction> = {}): NewTransaction => ({
  source: 'sms', sourceRef: `r${++n}`, direction: 'debit', amountPaise: 10000, currency: 'INR', occurredAt: at(0), institution: 'HDFC', accountKind: 'bank',
  accountLast4: '4321', channel: 'upi', counterparty: null, reference: null, balancePaise: null, categoryId: 'uncategorized', categorySource: 'rule',
  status: 'confirmed', note: null, ...over,
});
const add = (user: string, over: Partial<NewTransaction>) => service.insert(user, tx(over), { checkDuplicates: true });

test('two equal payments minutes apart with different UTRs are both kept (B1)', { skip }, async () => {
  assert.equal((await add('b1', { reference: '111111111111' })).created, true);
  assert.equal((await add('b1', { reference: '222222222222', occurredAt: at(4) })).created, true);
  // The alert email of the second payment joins the second one, not the first.
  const email = await add('b1', { source: 'email', reference: '222222222222', occurredAt: at(5) });
  assert.equal(email.created, false);
  assert.equal(email.doc.reference, '222222222222');
});

test('an SMS and an email of one payment still merge, also when one has an order number (B1)', { skip }, async () => {
  await add('b1b', { reference: '111111111111' });
  assert.equal((await add('b1b', { source: 'email', reference: 'OD12345678', occurredAt: at(1) })).created, false);
  assert.equal((await add('b1b', { source: 'email', occurredAt: at(2) })).created, false);
});

test('a self-transfer keeps both sides, linked to each other (B2)', { skip }, async () => {
  const debit = await add('b2', { reference: '333333333333' });
  const credit = await add('b2', { reference: '333333333333', direction: 'credit', institution: 'SBI', accountLast4: '9999' });
  assert.equal(credit.created, true);
  assert.deepEqual(credit.doc.link, { transactionId: debit.doc._id, kind: 'self_transfer' });
  assert.deepEqual((await service.get('b2', debit.doc._id)).link, { transactionId: credit.doc._id, kind: 'self_transfer' });
});

test('money back on the same account is a possible reversal, not a self-transfer (B2)', { skip }, async () => {
  await add('b2b', { reference: '444444444444' });
  const back = await add('b2b', { reference: '444444444444', direction: 'credit', occurredAt: at(30) });
  assert.equal(back.doc.link?.kind, 'possible_reversal');
});
