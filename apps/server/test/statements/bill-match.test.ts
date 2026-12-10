import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import { amountsIn, invoiceLinks, last4In, MATCH_VERSION, refsIn, senderDomain } from '../../src/mail/match-index.js';
import { BillMatcher, billCollections, merchantHit, merchantTokens, rowKeys, rowRefs, type BillCollections } from '../../src/statements/bill-matcher.js';
import type { BillVerifier, VerifyAnswer, VerifyInput } from '../../src/statements/bill-verify.js';
import { freshExtraction, statementCollections, type StatementCollections, type StatementDoc, type StoredRow } from '../../src/statements/extractor.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;
const skip = !uri && 'set FINOBIX_TEST_MONGODB_URI to run';

test('mail keys: amounts, references, card digits, sender domain, invoice links', () => {
  assert.deepEqual(amountsIn('Total ₹3,540.00 incl GST 540.00 · Rs 1,200 · INR 942.82').sort((a, b) => a - b), [54000, 94282, 120000, 354000]);
  assert.ok(refsIn('UPI Ref No 628709907888 Order #OD12345678').includes('628709907888'));
  assert.ok(refsIn('Order ID: 408-1234567-1234567').some((r) => r.startsWith('408')));
  assert.deepEqual(last4In('Card ending 1234 and XX5678'), ['1234', '5678']);
  assert.equal(senderDomain('noreply@alerts.hdfcbank.net'), 'hdfcbank.net');
  assert.equal(senderDomain('auto-confirm@mail.amazon.co.in'), 'amazon.co.in');
  assert.deepEqual(invoiceLinks('<a href="https://x.in/inv/1?a=1&amp;b=2">Download invoice</a> <a href="https://x.in/home">Home</a>', ''), ['https://x.in/inv/1?a=1&b=2']);
});

test('row helpers: merchant words without gateways, refs from narration, stable keys for identical rows', () => {
  assert.deepEqual(merchantTokens('EMI RAZ*Hashlabs India PriGurgaon'), ['hashlabs', 'prigurgaon']);
  assert.deepEqual(merchantTokens('WWW AIRTEL IN SINEW DELHI'), ['airtel', 'sinew']);
  // Glued statement words still match the sender: BSNLLANDLI (BSNL landline autopay) ↔ ebill@bsnl.co.in.
  assert.deepEqual(merchantTokens('AUTO/BSNLLANDLI/631710376799/131126 UTILITIES'), ['bsnllandli']);
  assert.equal(merchantHit(['bsnllandli'], 'bsnl.co.in ebill@bsnl.co.in BSNL Bill'), 'bsnllandli');
  assert.equal(merchantHit(['bsnllandli'], 'airtel.in noreply@airtel.in'), undefined);
  assert.equal(merchantHit(['airtel'], 'noreply@info.india.com'), undefined, 'generic mailbox words never match');
  assert.deepEqual(rowRefs({ ref: null, narration: 'AUTO/BSNLLANDLI/628709907888/141026 UTILITIES' }), ['628709907888']);
  const r = { date: '2026-10-14', direction: 'debit' as const, amountPaise: 235900 };
  assert.deepEqual(rowKeys([r, r]), ['2026-10-14|debit|235900|0', '2026-10-14|debit|235900|1']);
});

let client: MongoClient;
let db: Db;
let c: StatementCollections & BillCollections;
const DAY = 86_400_000;
const at = (date: string, days = 0) => new Date(Date.parse(`${date}T10:00:00Z`) + days * DAY);

before(async () => {
  if (!uri) return;
  client = await MongoClient.connect(uri);
  db = client.db(`finobix_bills_${process.pid}_${Date.now()}`);
  c = { ...await statementCollections(db), ...await billCollections(db) };
});
after(async () => { if (client) { await db.dropDatabase(); await client.close(); } });

let n = 0;
function mail(userId: string, fields: { date: Date; from: string; subject: string; type?: string; body?: string; pdfAmounts?: number[]; text?: string }) {
  const body = fields.body ?? '';
  return {
    _id: `m${++n}`, userId, accountId: 'a', gmailId: `g${n}`, from: fields.from, fromEmail: fields.from, subject: fields.subject, date: fields.date,
    mailType: fields.type ?? 'receipt', textHead: fields.text ?? body, summary: null, extract: null,
    attachments: fields.pdfAmounts ? [{ id: `att${n}`, filename: 'invoice.pdf', mimeType: 'application/pdf', size: 1000, status: 'stored', storageKey: 'k' }] : [],
    match: {
      v: MATCH_VERSION, amounts: [...amountsIn(`${fields.subject} ${body}`), ...(fields.pdfAmounts ?? [])], refs: refsIn(body),
      attachmentAmounts: fields.pdfAmounts ? [{ id: `att${n}`, amounts: fields.pdfAmounts }] : [], last4: last4In(body),
      domain: senderDomain(fields.from), links: [], indexedAt: new Date(),
    },
  };
}

class FakeVerifier implements BillVerifier {
  calls: VerifyInput[] = [];
  constructor(private readonly answer: (input: VerifyInput) => Partial<VerifyAnswer>[]) {}
  async verify(_u: string, _s: string, input: VerifyInput): Promise<VerifyAnswer[]> {
    this.calls.push(input);
    return this.answer(input).map((a, i) => ({
      key: String(i), verdict: 'different', proofKind: 'other', amountShown: null, invoiceDate: null, invoiceNo: null, gstin: null, seller: null, itrSection: null, reason: 'x', ...a,
    }));
  }
}

async function statement(userId: string, rows: Omit<StoredRow, '_id' | 'userId' | 'statementId' | 'index' | 'page' | 'balancePaise' | 'flags'>[]) {
  const id = `s${++n}-`.padEnd(64, '0');
  const doc: StatementDoc = {
    _id: id, userId, filename: 'x.pdf', sizeBytes: 1, saved: true, createdAt: new Date(),
    extraction: { ...freshExtraction(), status: 'verified', meta: { institution: 'X', accountLast4: '1111', kind: 'credit_card', periodFrom: null, periodTo: null, openingPaise: null, closingPaise: null } },
  };
  await c.documents.insertOne(doc);
  await c.rows.insertMany(rows.map((r, index) => ({ _id: `${id}:${index}`, userId, statementId: id, index, page: 1, balancePaise: null, flags: [], ...r })));
  return doc;
}
const billsOf = (statementId: string) => c.bills.find({ statementId }).sort({ score: -1 }).toArray();

test('a receipt before the charge is excluded, a bill weeks before is kept, other users never match', { skip }, async () => {
  const doc = await statement('u1', [{ date: '2026-10-14', narration: 'SAMPLESHOP MUMBAI', ref: null, direction: 'debit', amountPaise: 271300 }]);
  await db.collection('mail_messages').insertMany([
    mail('u1', { date: at('2026-10-14', -3), from: 'orders@sampleshop.in', subject: 'Your receipt', body: 'Paid ₹2,713.00' }),
    mail('u1', { date: at('2026-10-14', -20), from: 'billing@sampleshop.in', subject: 'Bill for October, due soon', type: 'bill', body: 'Amount due ₹2,713.00' }),
    mail('u1', { date: at('2026-10-14', 2), from: 'orders@sampleshop.in', subject: 'Invoice', type: 'invoice', body: 'Total 2,713.00', pdfAmounts: [271300] }),
    mail('u2', { date: at('2026-10-14', 1), from: 'orders@sampleshop.in', subject: 'Invoice', body: 'Total 2,713.00' }),
  ] as never[]);
  const matcher = new BillMatcher(db, c, null);
  await matcher.matchStatement(doc);
  const bills = await billsOf(doc._id);
  assert.deepEqual(bills.map((b) => b.mail.subject), ['Invoice', 'Bill for October, due soon']);
  assert.equal(bills[0].proof, 'invoice_pdf');
  assert.notEqual(bills[0].band, 'low');
  assert.ok(bills[0].reasons.includes('Same amount in the attached PDF'));
  assert.ok(bills.every((b) => b.status === 'candidate'), 'no AI and no reference: suggestions only');
  const row = await c.rows.findOne({ statementId: doc._id }) as never as { billMatch: { funnel: { kept: number } } };
  assert.equal(row.billMatch.funnel.kept, 2);
});

test('the AI confirms only what its checks pass; a reference match confirms; the user wins over a recheck', { skip }, async () => {
  const doc = await statement('u3', [
    { date: '2026-10-01', narration: 'BSNL 628709907000 UTILITIES', ref: null, direction: 'debit', amountPaise: 483700 },
    { date: '2026-10-05', narration: 'GOODSTORE', ref: null, direction: 'debit', amountPaise: 100000 },
    { date: '2026-10-05', narration: 'PAYMENT RECEIVED', ref: null, direction: 'credit', amountPaise: 100000 },
  ]);
  await db.collection('mail_messages').insertMany([
    mail('u3', { date: at('2026-10-01'), from: 'ebill@bsnl.co.in', subject: 'Payment receipt', body: 'Ref 628709907000 Rs 4,837.00 card XX1111', pdfAmounts: [483700] }),
    mail('u3', { date: at('2026-10-05', 1), from: 'shop@goodstore.in', subject: 'Order invoice', type: 'invoice', body: 'Total ₹1,000.00', pdfAmounts: [100000] }),
    mail('u3', { date: at('2026-10-05', 2), from: 'shop@goodstore.in', subject: 'Another order', body: 'Total ₹1,000.00 card XX9999' }),
  ] as never[]);
  const verifier = new FakeVerifier((input) => input.candidates.map((cand) => (
    cand.subject === 'Order invoice' ? { verdict: 'same_payment', proofKind: 'invoice', amountShown: 1000 }
      : cand.subject === 'Another order' ? { verdict: 'same_payment', proofKind: 'invoice', amountShown: 999 }
        : { verdict: 'same_payment', proofKind: 'receipt', amountShown: 4837 })));
  const matcher = new BillMatcher(db, c, verifier);
  await matcher.matchStatement(doc);
  const bills = await billsOf(doc._id);
  const bsnl = bills.find((b) => b.mail.subject === 'Payment receipt')!;
  assert.equal(bsnl.status, 'confirmed');
  const good = bills.find((b) => b.mail.subject === 'Order invoice')!;
  // The AI's single pick, backed by the mail, is the final bill whatever the rules score.
  assert.equal(good.status, 'confirmed');
  assert.equal(good.decidedBy, 'ai');
  assert.deepEqual(good.ai?.checks, []);
  assert.equal(bills.find((b) => b.mail.subject === 'Another order'), undefined, 'a different card number drops it below 30');
  assert.ok(verifier.calls.every((call) => !/PAYMENT RECEIVED/.test(call.row.narration)), 'credits are never matched');

  // The user rejects the AI's choice; a recheck keeps it rejected and does not ask the AI again for an unchanged set.
  await c.bills.updateOne({ _id: good._id }, { $set: { status: 'rejected', decidedBy: 'user' } });
  const calls = verifier.calls.length;
  await matcher.matchStatement(doc);
  assert.equal((await c.bills.findOne({ _id: good._id }))!.status, 'rejected');
  assert.equal(verifier.calls.length, calls);
});

test('research: a word search finds mail the automatic match could not, scored the same way', { skip }, async () => {
  const doc = await statement('u4', [{ date: '2026-09-26', narration: 'NAS.COM* MARKETING SCHMIDDLETOWN', ref: null, direction: 'debit', amountPaise: 137056 }]);
  await db.collection('mail_messages').createIndex({ userId: 1, subject: 'text', textHead: 'text' });
  await db.collection('mail_messages').insertOne(mail('u4', { date: at('2026-09-26'), from: 'billing@registrar.example', subject: 'Domain renewal receipt', text: 'USD 15.98 paid', body: '' }) as never);
  const matcher = new BillMatcher(db, c, null);
  const rows = await c.rows.find({ statementId: doc._id }).toArray();
  assert.equal((await matcher.candidates(doc, rows[0], rows)).scored.length, 0);
  const found = await matcher.candidates(doc, rows[0], rows, { q: 'domain renewal', from: '2026-09-20', to: '2026-10-05' });
  assert.equal(found.scored.length, 1);
  assert.equal(found.scored[0].mail.subject, 'Domain renewal receipt');
});

test('rules results are saved for every charge before the AI runs, and a failing AI never leaves rows unchecked', { skip }, async () => {
  const doc = await statement('u5', [
    { date: '2026-10-05', narration: 'GOODSTORE', ref: null, direction: 'debit', amountPaise: 100000 },
    { date: '2026-10-06', narration: 'NOTHING HERE', ref: null, direction: 'debit', amountPaise: 777700 },
  ]);
  await db.collection('mail_messages').insertOne(mail('u5', { date: at('2026-10-05', 1), from: 'shop@goodstore.in', subject: 'Order invoice', type: 'invoice', body: 'Total ₹1,000.00', pdfAmounts: [100000] }) as never);
  let rowsSavedBeforeAi = -1;
  const verifier: BillVerifier = {
    async verify() {
      rowsSavedBeforeAi = await c.rows.countDocuments({ statementId: doc._id, billMatch: { $exists: true } });
      throw new Error('AI unavailable');
    },
  };
  await new BillMatcher(db, c, verifier).matchStatement(doc);
  assert.equal(rowsSavedBeforeAi, 2, 'both charges were saved by the rules pass before the first AI call');
  const rows = await c.rows.find({ statementId: doc._id }).sort({ index: 1 }).toArray() as never as { billMatch?: { aiError: string | null } }[];
  assert.ok(rows.every((r) => r.billMatch), 'no row is left unchecked');
  assert.equal(rows[0].billMatch!.aiError, 'AI unavailable');
  assert.equal((await billsOf(doc._id)).length, 1);
});

test('many candidates: rounds of 5, then a final round picks exactly one; the rest are not the bill', { skip }, async () => {
  const doc = await statement('u6', [{ date: '2026-10-10', narration: 'GOODSTORE ORDER', ref: null, direction: 'debit', amountPaise: 50000 }]);
  await db.collection('mail_messages').insertMany(Array.from({ length: 12 }, (_, i) =>
    mail('u6', { date: at('2026-10-10', i % 5), from: 'shop@goodstore.in', subject: `Order ${i}`, type: 'invoice', body: 'Total ₹500.00', pdfAmounts: [50000] })) as never[]);
  const finals: string[][] = [];
  const verifier = new FakeVerifier((input) => {
    if (input.finalRound) {
      finals.push(input.candidates.map((x) => x.subject));
      return input.candidates.map((x) => (x.subject === 'Order 7' ? { verdict: 'same_payment', proofKind: 'invoice', amountShown: 500 } : { verdict: 'related' }));
    }
    // Round answers: three mails look like this payment.
    return input.candidates.map((x) => (['Order 2', 'Order 7', 'Order 11'].includes(x.subject) ? { verdict: 'same_payment', proofKind: 'invoice', amountShown: 500 } : { verdict: 'different' }));
  });
  await new BillMatcher(db, c, verifier).matchStatement(doc);
  assert.equal(verifier.calls.filter((x) => !x.finalRound).length, 3, '12 candidates in rounds of 5');
  assert.deepEqual(finals.map((f) => f.sort()), [['Order 11', 'Order 2', 'Order 7']]);
  const bills = await billsOf(doc._id);
  const confirmed = bills.filter((b) => b.status === 'confirmed');
  assert.deepEqual(confirmed.map((b) => b.mail.subject), ['Order 7']);
  assert.equal(confirmed[0].attachmentId !== null, true, 'the bill PDF is the download');
  assert.ok(bills.filter((b) => b.mail.subject !== 'Order 7').every((b) => b.ai && b.ai.verdict !== 'same_payment'));
});
