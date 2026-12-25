import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import { parseSms } from '@finobix/parsers';
import { accountForStatement, accountForTransaction, bankCode } from '../src/accounts/match.js';
import { AccountsService, monthsCovered, type AccountInput } from '../src/accounts/service.js';
import { CategoryRulesService } from '../src/finance/category-rules.service.js';
import { financeCollections, type FinanceCollections } from '../src/finance/models.js';
import { TransactionsService, fromParsed } from '../src/finance/transactions.service.js';
import { CryptoService } from '../src/email/services/crypto.service.js';
import { freshExtraction, type StatementDoc } from '../src/statements/extractor.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;
const skip = !uri && 'set FINOBIX_TEST_MONGODB_URI to run';
const crypto = new CryptoService('0123456789abcdef0123456789abcdef');
let client: MongoClient;
let db: Db;
let c: FinanceCollections;
let accounts: AccountsService;
let transactions: TransactionsService;
before(async () => {
  if (!uri) return;
  client = await new MongoClient(uri).connect();
  db = client.db(`finobix_accounts_${process.pid}_${Date.now()}`);
  c = await financeCollections(db);
  accounts = await AccountsService.create(db, crypto);
  transactions = new TransactionsService(c, new CategoryRulesService(c), accounts);
});
after(async () => { if (client) { await db.dropDatabase(); await client.close(); } });

const input = (over: Partial<AccountInput> = {}): AccountInput => ({ institution: 'HDFC', kind: 'bank', last4: '2222', name: null, parentAccountId: null, olderLast4: [], upiIds: [], ...over });
let n = 0;
const sms = async (userId: string, body: string, minutes = n * 60, address = 'VM-HDFCBK') => {
  const date = Date.parse('2026-11-20T05:00:00Z') + minutes * 60_000;
  const tx = parseSms({ id: String(++n), address, body, date })!.transaction!;
  return (await transactions.insert(userId, fromParsed(tx, `d:${n}`), { checkDuplicates: true })).doc;
};
const statement = async (userId: string, id: string, meta: Partial<NonNullable<NonNullable<StatementDoc['extraction']>['meta']>>, over: Partial<StatementDoc> = {}) => {
  const doc: StatementDoc = {
    _id: id, userId, filename: `${id}.pdf`, sizeBytes: 1, saved: true, createdAt: new Date(),
    extraction: { ...freshExtraction(), status: 'verified', meta: { institution: 'HDFC Bank Ltd', accountLast4: '2222', kind: 'bank', periodFrom: null, periodTo: null, openingPaise: null, closingPaise: null, ...meta } }, ...over,
  };
  await db.collection<StatementDoc>('statement_uploads').insertOne(doc);
  return doc;
};

test('matching: bank, type and digits must agree; with digits only, exactly one account may fit', () => {
  assert.equal(bankCode('HDFC Bank Ltd'), 'HDFC');
  assert.equal(bankCode('AD-XYZSHP'), null);
  const saved = [
    { _id: 'bank', ...input() }, { _id: 'debit', ...input({ kind: 'debit_card', last4: '1111', parentAccountId: 'bank' }) },
    { _id: 'cc', ...input({ kind: 'credit_card', last4: '3333', olderLast4: ['3000'] }) }, { _id: 'icici', ...input({ institution: 'ICICI', last4: '2222' }) },
  ];
  const tx = (institution: string | null, accountKind: 'bank' | 'card' | 'unknown', accountLast4: string | null) => accountForTransaction(saved, { institution, accountKind, accountLast4 });
  assert.equal(tx('HDFC', 'bank', '2222'), 'bank');
  assert.equal(tx(null, 'bank', '2222'), null, 'two banks fit');
  assert.equal(tx('HDFC', 'card', '1111'), 'bank', 'a debit card counts as its bank account');
  assert.equal(tx(null, 'card', '3000'), 'cc', 'a replaced card keeps its history');
  assert.equal(tx('SBI', 'card', '3333'), null);
  assert.equal(tx('HDFC', 'card', '2222'), null, 'a card is not a bank account');

  const st = (over: object, chosen: string | null = null) => accountForStatement(saved, { institution: 'HDFC Bank Ltd', kind: 'bank', accountLast4: '2222', ...over }, chosen);
  assert.deepEqual(st({}), { state: 'linked', financeAccountId: 'bank', decidedBy: 'match' });
  assert.deepEqual(st({ accountLast4: '7777' }), { state: 'new', proposed: { institution: 'HDFC', kind: 'bank', last4: '7777' } });
  assert.deepEqual(st({ institution: null }), { state: 'choose', options: ['bank', 'icici'] });
  assert.deepEqual(st({ accountLast4: null }), { state: 'choose', options: ['bank'] });
  assert.deepEqual(st({ accountLast4: null }, 'cc'), { state: 'linked', financeAccountId: 'cc', decidedBy: 'user' });
});

test('debit card and UPI spending are the same bank account; saving accounts fills in old transactions (B10, C1, C5)', { skip }, async () => {
  const card = await sms('a1', 'Rs.500.00 spent using Debit Card XX1111 linked to A/c XX2222 at SHOP');
  assert.deepEqual([card.accountKind, card.accountLast4, card.cardLast4, card.financeAccountId], ['bank', '2222', '1111', null]);
  const upi = await sms('a1', 'Rs.70.00 debited from A/c XX2222 to CAFE. UPI Ref 111111111111');
  assert.deepEqual((await accounts.suggestions('a1')).map((s) => [s.kind, s.last4, s.parentLast4, s.transactions]), [['bank', '2222', null, 2], ['debit_card', '1111', '2222', 1]]);

  const bank = await accounts.create('a1', input());
  await accounts.create('a1', input({ kind: 'debit_card', last4: '1111', parentAccountId: bank._id }));
  assert.deepEqual(await accounts.suggestions('a1'), []);
  for (const t of [card, upi]) assert.equal((await transactions.get('a1', t._id)).financeAccountId, bank._id);
  // Later messages that name only the card land on the same account.
  assert.equal((await sms('a1', 'Rs.90.00 spent on Debit Card XX1111 at PARK')).financeAccountId, bank._id);
  // An unknown account stays blank instead of being guessed.
  assert.equal((await sms('a1', 'Rs.95.00 debited from A/c XX8888 to PARK')).financeAccountId, null);
});

test('accounts can be merged and removed, never duplicated, and never seen by another user (C1)', { skip }, async () => {
  const old = await accounts.create('a2', input({ kind: 'credit_card', last4: '4000' }));
  const now = await accounts.create('a2', input({ kind: 'credit_card', last4: '4001' }));
  const spent = await sms('a2', 'Rs.500.00 spent on Credit Card XX4000 at SHOP');
  assert.equal(spent.financeAccountId, old._id);
  await assert.rejects(accounts.create('a2', input({ kind: 'credit_card', last4: '4001' })), /already saved/);
  await assert.rejects(accounts.get('other', now._id), /not found/);
  await assert.rejects(accounts.merge('other', now._id, old._id), /not found/);
  await assert.rejects(accounts.create('a2', input({ kind: 'debit_card', last4: '1', parentAccountId: now._id })), /bank account/);
  assert.deepEqual((await accounts.merge('a2', now._id, old._id)).olderLast4, ['4000']);
  assert.equal((await transactions.get('a2', spent._id)).financeAccountId, now._id);
  await accounts.remove('a2', now._id);
  assert.equal((await transactions.get('a2', spent._id)).financeAccountId, null);
});

test('mailbox links are suggested from stored bank mail, with the reason; a rejected one stays rejected (C2)', { skip }, async () => {
  const a = await accounts.create('a3', input());
  await db.collection('email_accounts').insertMany([{ _id: 'm1', userId: 'a3', email: 'abc@example.com', status: 'connected' }, { _id: 'm2', userId: 'a3', email: 'shop@example.com', status: 'disconnected' }] as never[]);
  const mail = (i: number, accountId: string, fromEmail: string, mailType: string) => ({ _id: `a3-${i}`, userId: 'a3', accountId, gmailId: String(i), fromEmail, mailType, match: { v: 2, last4: ['2222'] } });
  await db.collection('mail_messages').insertMany([
    mail(1, 'm1', 'alerts@hdfcbank.net', 'bank_alert'), mail(2, 'm1', 'alerts@hdfcbank.bank.in', 'bank_alert'),
    mail(3, 'm2', 'orders@shop.in', 'receipt'), mail(4, 'm2', 'alerts@axisbank.com', 'bank_alert'),
  ] as never[]);
  const boxes = async () => (await accounts.listForApi('a3'))[0].mailboxes;
  assert.deepEqual(await boxes(), [{ mailboxId: 'm1', email: 'abc@example.com', status: 'suggested', reason: '2 HDFC emails for ··2222 in abc@example.com' }]);
  await accounts.decideMailbox('a3', a._id, 'm1', 'rejected');
  assert.deepEqual((await boxes()).map((m) => m.status), ['rejected']);
  await assert.rejects(accounts.decideMailbox('a3', a._id, 'nope', 'confirmed'), /Mailbox not found/);
});

test('statement passwords belong to the account and are tried first; gaps name what to fix (C6, C7)', { skip }, async () => {
  assert.deepEqual(monthsCovered('2026-06-18', '2026-07-17'), ['2026-07']);
  assert.deepEqual(monthsCovered('2026-04-01', '2026-06-30'), ['2026-04', '2026-05', '2026-06']);
  const a = await accounts.create('a4', input());
  const other = await accounts.create('a4', input({ institution: 'ICICI', last4: '5555' }));
  await accounts.setPassword('a4', other._id, 'other-pass');
  await accounts.keepPassword(await statement('a4', 's-apr', { periodFrom: '2026-04-01', periodTo: '2026-04-30' }, { password: crypto.encryptJson('typed-pass') }));
  assert.deepEqual(await accounts.passwords('a4', a._id), ['typed-pass', 'other-pass']);
  assert.ok(!JSON.stringify(await accounts.userData.export('a4')).includes('ciphertext'));

  await statement('a4', 's-jun', { periodFrom: '2026-06-01', periodTo: '2026-06-30' });
  await statement('a4', 's-shut', {}, { extraction: { ...freshExtraction(), status: 'needs_password' } });
  const gaps = await accounts.gaps('a4', Date.parse('2026-07-25T00:00:00Z'));
  assert.deepEqual(gaps.filter((g) => g.type === 'missing_statement').map((g) => g.month), ['2026-05']);
  assert.deepEqual(gaps.filter((g) => g.type === 'locked_statement').map((g) => g.statementId), ['s-shut']);
  assert.equal(gaps.filter((g) => g.type === 'no_mailbox').length, 2);
});
