import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import { amountsIn, invoiceLinks, last4In, MATCH_VERSION, refsIn, senderDomain } from '../../src/mail/match-index.js';
import { BillMatcher, billCollections, merchantKeyOf, rowKeys, rowRefs, type BillCollections } from '../../src/statements/bill-matcher.js';
import { mailCollections } from '../../src/mail/models.js';
import { MailSearch } from '../../src/mail/search.service.js';
import { AccountsService } from '../../src/accounts/service.js';
import { CryptoService } from '../../src/email/services/crypto.service.js';
import { merchantHit, merchantTokens } from '../../src/shared/merchant.js';
import { assignBills } from '../../src/statements/assign.js';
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

test('card digits: masked phone and customer numbers are not cards; common account formats are read (B5)', () => {
  assert.deepEqual(last4In('Registered mobile XXXXXX4321'), []);
  assert.deepEqual(last4In('Customer ID: XXXX9999, consumer no. ****8888, phone no XXXXXX7777'), []);
  assert.deepEqual(last4In('Registered mobile XXXXXX4321. Paid with card ending 1111'), ['1111']);
  assert.deepEqual(last4In('A/c X9876 debited'), ['9876']);
  assert.deepEqual(last4In('A/c no. 1234 debited'), ['1234']);
  assert.deepEqual(last4In('your account ...1234 was debited'), ['1234']);
});

test('amounts: whole rupees before punctuation, one decimal, currency after, and amount labels', () => {
  for (const [text, paise] of [
    ['Total ₹499.', 49900], ['Total ₹499, paid by UPI', 49900], ['1499 INR', 149900], ['₹ 2,500.5', 250050], ['Amount paid: 499', 49900],
    ['Rs. 499/-', 49900], ['Total ₹1,23,456.78.', 12345678],
  ] as const) assert.deepEqual(amountsIn(text), [paise], text);
  for (const text of ['Win ₹1.5 lakh', '₹499.567', 'Amount paid: 499 USD', 'Amount: 499 points', 'Total: 3 items']) assert.deepEqual(amountsIn(text), [], text);
  assert.deepEqual(amountsIn('Qty 2 INR 500'), [50000], 'the quantity is not an amount');
});

test('card digits: dotted cards are read, a year after "account" is not a card', () => {
  assert.deepEqual(last4In('Mastercard •••• 1234'), ['1234']);
  assert.deepEqual(last4In('Your account 2026 summary. Credit card 2025 offers'), []);
  assert.deepEqual(last4In('Card ending 2026, A/c XX2025'), ['2026', '2025'], 'a real card can look like a year');
});

test('company names on statements match the brand in the mail; short brands match only as whole words', () => {
  for (const [narration, sender] of [
    ['RAZ*BUNDL TECHNOLOGIES BANGALORE', 'swiggy.in noreply@swiggy.in Swiggy'],
    ['ANI TECHNOLOGIES PVT LTD', 'olacabs.com noreply@olacabs.com'],
    ['UPI-OLA-OLAMONEY@AXIS', 'noreply@olacabs.com Ola'],
    ['AMZN MKTP IN', 'auto-confirm@amazon.in'],
    ['IND*ONE97 COMMUNICATIONS', 'noreply@paytm.com'],
    ['JIO PREPAID RECHARGE', 'donotreply@jio.com'],
    ['SWIGGY', 'Bundl Technologies Pvt Ltd'],
  ]) assert.ok(merchantHit(merchantTokens(narration), sender), `${narration} ↔ ${sender}`);
  assert.equal(merchantHit(merchantTokens('OLA'), 'offers@cocacola.com'), undefined);
  assert.equal(merchantHit(merchantTokens('COLABS'), 'noreply@ola.com Ola'), undefined);
  assert.equal(merchantHit(merchantTokens('ANI TECHNOLOGIES'), 'Zeta Technologies'), undefined);
  // Saved with the user's confirmed senders: must not change.
  assert.equal(merchantKeyOf('RAZ*BUNDL TECHNOLOGIES BANGALORE'), 'bundl technologies');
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
let search: MailSearch;
let c: StatementCollections & BillCollections;
const DAY = 86_400_000;
const at = (date: string, days = 0) => new Date(Date.parse(`${date}T10:00:00Z`) + days * DAY);

before(async () => {
  if (!uri) return;
  client = await MongoClient.connect(uri);
  db = client.db(`finobix_bills_${process.pid}_${Date.now()}`);
  c = { ...await statementCollections(db), ...await billCollections(db) };
  search = new MailSearch(await mailCollections(db));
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

test('another card number never hides a bill of the same shop and amount; a short brand finds only its own mail', { skip }, async () => {
  const doc = await statement('u-brand', [
    { date: '2026-10-14', narration: 'RAZ*BUNDL TECHNOLOGIES', ref: null, direction: 'debit', amountPaise: 49900 },
    { date: '2026-10-14', narration: 'OLA', ref: null, direction: 'debit', amountPaise: 24900 },
  ]);
  await db.collection('mail_messages').insertMany([
    mail('u-brand', { date: at('2026-10-14'), from: 'noreply@swiggy.in', subject: 'Your order', body: 'Total ₹499. Card XX9999' }),
    mail('u-brand', { date: at('2026-10-14'), from: 'news@othershop.in', subject: 'Your order', body: 'Total ₹499. Card XX9999' }),
    mail('u-brand', { date: at('2026-10-14'), from: 'noreply@olacabs.com', subject: 'Your ride', body: 'Fare ₹249.' }),
  ] as never[]);
  await new BillMatcher(db, c, null).matchStatement(doc);
  const bills = await billsOf(doc._id);
  assert.deepEqual(bills.map((b) => [b.rowIndex, b.mail.fromEmail, b.status]).sort(), [[0, 'noreply@swiggy.in', 'candidate'], [1, 'noreply@olacabs.com', 'candidate']]);
  const rows = await c.rows.find({ statementId: doc._id }).sort({ index: 1 }).toArray() as never as { billMatch: { funnel: { amountOrRef: number } } }[];
  assert.equal(rows[1].billMatch.funnel.amountOrRef, 1, 'a short name does not pull in every mail near the date');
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
  const other = bills.find((b) => b.mail.subject === 'Another order')!;
  assert.deepEqual([other.band, other.status], ['low', 'candidate'], 'a different card number keeps it low, but same shop and amount stay visible');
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
  await db.collection('mail_messages').insertOne(mail('u4', { date: at('2026-09-26'), from: 'billing@registrar.example', subject: 'Domain renewal receipt', text: 'USD 15.98 paid', body: '' }) as never);
  const matcher = new BillMatcher(db, c, null);
  const rows = await c.rows.find({ statementId: doc._id }).toArray();
  assert.equal((await matcher.candidates(doc, rows[0], rows)).scored.length, 0);
  const found = await matcher.candidates(doc, rows[0], rows, { q: 'domain renewal', from: '2026-09-20', to: '2026-10-05' });
  assert.equal(found.scored.length, 1);
  assert.equal(found.scored[0].mail.subject, 'Domain renewal receipt');
});

/** What the indexer keeps of a mail for text search. */
const indexText = (m: { _id: string; userId: string; subject: string }, text: { body?: string; pdf?: string }) =>
  db.collection('mail_search').insertOne({ _id: m._id, userId: m.userId, pdf: text.pdf ?? '', body: `${m.subject}\n${text.body ?? ''}` } as never);

test('typed search: every word, the dates and the amount must hold; PDF text counts; only the own mail', { skip }, async () => {
  const user = 'typed';
  const doc = await statement(user, [{ date: '2026-10-14', narration: 'POS 1234 SOMEWHERE', ref: '628709911111', direction: 'debit', amountPaise: 59900 }]);
  const day = at('2026-10-14');
  const add = async (owner: string, subject: string, body: string, text: { pdf?: string } = {}, date = day, type = 'receipt') => {
    const m = mail(owner, { date, from: 'x@shop.example', subject, body, type });
    await db.collection('mail_messages').insertOne(m as never);
    await indexText(m, { body, ...text });
  };
  await add(user, 'In the PDF', 'Rs 599.00', { pdf: 'Airtel broadband zebra' });
  await add(user, 'Airtel broadband', 'Rs 599.00');
  await add(user, 'Airtel only', 'Rs 599.00');
  await add(user, 'Airtel broadband dearer', 'Rs 799.00');
  await add(user, 'Airtel broadband old', 'Rs 599.00', {}, at('2026-10-14', -90));
  await add(user, 'Airtel broadband code', 'Rs 599.00', {}, day, 'otp_security');
  await add(user, 'Same reference', 'Ref 628709911111');
  await add('typed-other', 'Airtel broadband zebra', 'Rs 599.00', { pdf: 'zebra' });
  const matcher = new BillMatcher(db, c, null);
  matcher.mailSearch = search;
  const rows = await c.rows.find({ statementId: doc._id }).toArray();
  const look = async (q: string, over = {}) => {
    const { scored, foundInPdf } = await matcher.candidates(doc, rows[0], rows, { q, from: '2026-09-09', to: '2026-10-24', amountPaise: 59900, ...over });
    return scored.map((s) => s.mail.subject + (foundInPdf.has(s.mailId) ? ' (pdf)' : ''));
  };
  assert.deepEqual(await look('zebra'), ['In the PDF (pdf)']);
  assert.deepEqual(await look('airtel broadband'), ['In the PDF (pdf)', 'Airtel broadband'], 'equal scores: PDF first');
  assert.deepEqual((await look('airtel broadband', { amountPaise: undefined })).sort(), ['Airtel broadband', 'Airtel broadband dearer', 'In the PDF (pdf)']);
  assert.deepEqual(await look('799'), [], 'another amount needs "Any amount"');
  assert.deepEqual(await look('airtel 799', { amountPaise: undefined }), ['Airtel broadband dearer']);
  assert.deepEqual(await look('airtel broadband', { from: '2026-07-01', to: '2026-07-31' }), ['Airtel broadband old']);
  matcher.mailSearch = undefined;
  assert.deepEqual(await look('airtel broadband'), ['Airtel broadband'], 'mail store off: subject and sender');
});

test('typed search: a foreign charge finds its exact foreign bill', { skip }, async () => {
  const doc = await statement('typed-usd', [{ date: '2026-10-14', narration: 'CLOUDCO', ref: null, direction: 'debit', amountPaise: 168000, foreignAmount: { currency: 'USD', amountMinor: 2000, decimals: 2 } }]);
  for (const amountMinor of [2000, 3000]) {
    const m = { ...mail('typed-usd', { date: at('2026-10-14'), from: 'x@cloudco.example', subject: `Cloudco ${amountMinor}` }), extract: { amountPaise: null, foreignAmount: { currency: 'USD', amountMinor, decimals: 2 } } };
    await db.collection('mail_messages').insertOne(m as never);
    await indexText(m, {});
  }
  const matcher = new BillMatcher(db, c, null);
  matcher.mailSearch = search;
  const rows = await c.rows.find({ statementId: doc._id }).toArray();
  const { scored } = await matcher.candidates(doc, rows[0], rows, { q: 'cloudco', amountPaise: 168000 });
  assert.deepEqual(scored.map((s) => s.mail.subject), ['Cloudco 2000']);
});

test('typed search: a common word in a large mailbox does not push the right mail out', { skip }, async () => {
  const doc = await statement('big-box', [{ date: '2026-10-14', narration: 'SHOP', ref: null, direction: 'debit', amountPaise: 45600 }]);
  const old = Array.from({ length: 2500 }, () => mail('big-box', { date: at('2026-10-14', -400), from: 'x@shop.example', subject: 'order order order' }));
  const right = mail('big-box', { date: at('2026-10-14'), from: 'x@shop.example', subject: 'Receipt', body: 'Rs 456.00' });
  await db.collection('mail_messages').insertMany([...old, right] as never[]);
  await db.collection('mail_search').insertMany([...old.map((m) => ({ _id: m._id, userId: m.userId, pdf: 'order order', body: 'order order order' })),
    { _id: right._id, userId: 'big-box', pdf: '', body: `your order ${'and other words '.repeat(50)}` }] as never[]);
  const matcher = new BillMatcher(db, c, null);
  matcher.mailSearch = search;
  const rows = await c.rows.find({ statementId: doc._id }).toArray();
  for (const amountPaise of [45600, undefined]) {
    const { scored } = await matcher.candidates(doc, rows[0], rows, { q: 'order', amountPaise });
    assert.deepEqual(scored.map((s) => s.mailId), [right._id]);
  }
});

test('mail that only names the merchant is suggested when nothing better exists, and never reaches the AI or a confirmation', { skip }, async () => {
  const user = 'named';
  const doc = await statement(user, [
    { date: '2026-12-14', narration: 'POS ZEBRAMART', ref: null, direction: 'debit', amountPaise: 77700 },
    { date: '2026-12-14', narration: 'POS LIONSHOP', ref: null, direction: 'debit', amountPaise: 88800 },
    { date: '2026-12-14', narration: 'UPI 1234', ref: null, direction: 'debit', amountPaise: 99900 },
  ]);
  const add = async (subject: string, text: { body?: string; pdf?: string }, over: { date?: Date; from?: string; body?: string } = {}) => {
    const m = mail(user, { date: at('2026-12-14', 1), from: `pay@gateway${n}.example`, subject, ...over });
    await db.collection('mail_messages').insertOne(m as never);
    await indexText(m, text);
  };
  await add('Order one', { pdf: 'Sold by Zebramart' });
  await add('Order two', { body: 'Thanks for shopping at Zebramart' });
  await add('Order late', { body: 'Zebramart' }, { date: at('2026-12-14', 20) });
  await add('Lion news', { body: 'Lionshop' });
  await add('Lion receipt', { body: 'Lionshop' }, { from: 'bill@lionshop.example', body: 'Rs 888.00' });
  const verifier = new FakeVerifier((input) => input.candidates.map(() => ({ verdict: 'same_payment', proofKind: 'receipt', amountShown: 888 })));
  const matcher = new BillMatcher(db, c, verifier);
  matcher.mailSearch = search;
  await matcher.matchStatement(doc);
  assert.deepEqual((await billsOf(doc._id)).map((b) => b.mail.subject), ['Lion receipt'], 'off by default');
  matcher.textSuggestions = true;
  const coverage = await matcher.matchStatement(doc, { forceAi: true });
  const bills = await billsOf(doc._id);
  const of = (rowIndex: number) => bills.filter((b) => b.rowIndex === rowIndex).map((b) => [b.mail.subject, b.status, !!b.textOnly, b.reasons[0]]).sort();
  assert.deepEqual(of(0), [['Order one', 'candidate', true, 'Merchant named in a PDF'], ['Order two', 'candidate', true, 'Merchant named in the mail']]);
  assert.deepEqual(bills.filter((b) => b.rowIndex === 1).map((b) => [b.mail.subject, b.status, b.textOnly]), [['Lion receipt', 'confirmed', false]]);
  assert.deepEqual(of(2), [], 'no merchant word: nothing to search for');
  assert.ok(verifier.calls.every((call) => call.candidates.every((x) => x.subject === 'Lion receipt')));
  assert.deepEqual([coverage.withBill, coverage.withCandidates], [1, 1]);
  // The user's pick is kept; the better candidate that arrives later replaces the other suggestion.
  await c.bills.updateOne({ statementId: doc._id, 'mail.subject': 'Order two' }, { $set: { status: 'confirmed', decidedBy: 'user' } });
  await add('Zebra receipt', {}, { from: 'bill@zebramart.example', body: 'Rs 777.00' });
  await matcher.matchStatement(doc);
  const now = (await billsOf(doc._id)).filter((b) => b.rowIndex === 0).map((b) => [b.mail.subject, b.status]).sort();
  assert.deepEqual(now, [['Order two', 'confirmed'], ['Zebra receipt', 'candidate']]);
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

test('phone numbers are not references; a payment reference still is (B4)', () => {
  const refs = (narration: string) => rowRefs({ ref: null, narration });
  assert.deepEqual(refs('UPI-SHOP-9876543210@ybl-628709907888'), ['628709907888']);
  assert.deepEqual(refs('UPI/919876543210@okaxis/PAYMENT'), []);
  assert.deepEqual(refs('PAID TO 9876543210'), []);
});

test('rules confirm only when reference, amount and date agree; the wrong month never confirms (B4)', { skip }, async () => {
  const row = { date: '2026-10-14', narration: 'BSNL 631710376799 UTILITIES', ref: null, direction: 'debit' as const, amountPaise: 58900 };
  const old = (u: string) => mail(u, { date: at('2026-10-14', -117), from: 'ebill@bsnl.co.in', subject: 'BSNL June bill', type: 'bill', body: 'Account 631710376799 Rs 612.00' });
  // Only the old bill exists: it stays a suggestion.
  const only = await statement('b4a', [row]);
  await db.collection('mail_messages').insertOne(old('b4a') as never);
  await new BillMatcher(db, c, null).matchStatement(only);
  assert.ok((await billsOf(only._id)).every((b) => b.status === 'candidate'));
  // With this month's bill of the right amount, that one is confirmed and the old one is not offered.
  const both = await statement('b4b', [row]);
  await db.collection('mail_messages').insertMany([
    old('b4b'), mail('b4b', { date: at('2026-10-14', -6), from: 'ebill@bsnl.co.in', subject: 'BSNL October bill', type: 'bill', body: 'Account 631710376799 Rs 589.00' }),
  ] as never[]);
  await new BillMatcher(db, c, null).matchStatement(both);
  assert.deepEqual((await billsOf(both._id)).map((b) => [b.mail.subject, b.status, b.decidedBy]), [['BSNL October bill', 'confirmed', 'rules']]);
});

test('a dollar charge confirms against its dollar invoice, and a dollar bill never counts as the same rupees (B9)', { skip }, async () => {
  const usd = (amountMinor: number) => ({ currency: 'USD', amountMinor, decimals: 2 });
  const doc = await statement('b9', [
    { date: '2026-10-05', narration: 'CLOUDHOST SAN FRANCISCO', ref: null, direction: 'debit', amountPaise: 55712, foreignAmount: usd(645) },
    { date: '2026-10-05', narration: 'CLOUDHOST ADDON', ref: null, direction: 'debit', amountPaise: 50000 },
  ]);
  const invoice = (subject: string, amount: number) => ({
    ...mail('b9', { date: at('2026-10-05'), from: 'billing@cloudhost.io', subject, type: 'invoice', body: `Total $${(amount / 100).toFixed(2)}`, pdfAmounts: [amount] }),
    extract: { amountPaise: null, foreignAmount: usd(amount), reference: null, invoiceNo: null, merchant: 'Cloudhost' },
  });
  await db.collection('mail_messages').insertMany([invoice('Invoice 6.45', 645), invoice('Invoice 7.45', 745), invoice('Invoice 500', 50000)] as never[]);
  const verifier = new FakeVerifier((input) => input.candidates.map((x) => ({ verdict: 'same_payment', proofKind: 'invoice', amountShown: Number(x.subject.split(' ')[1]) })));
  await new BillMatcher(db, c, verifier).matchStatement(doc);
  const bills = await billsOf(doc._id);
  assert.deepEqual(bills.filter((b) => b.status === 'confirmed').map((b) => [b.rowIndex, b.mail.subject]), [[0, 'Invoice 6.45']]);
  assert.ok(!bills.some((b) => b.rowIndex === 1 && b.reasons.some((r) => r.startsWith('Same amount'))), 'USD 500.00 is not Rs 500.00');
  assert.equal(verifier.calls[0].row.foreignAmount, 'USD 6.45');
});

test('assignment: the best total for the whole statement; near-equal swaps are left open (D2)', () => {
  const greedy = assignBills([{ row: 'a', mail: '1', score: 80 }, { row: 'a', mail: '2', score: 75 }, { row: 'b', mail: '1', score: 78 }]);
  assert.deepEqual([...greedy.assigned].sort(), [['a', '2'], ['b', '1']]);
  assert.equal(greedy.contested.size, 0);
  const tie = assignBills([{ row: 'a', mail: '1', score: 50 }, { row: 'a', mail: '2', score: 50 }, { row: 'b', mail: '1', score: 50 }, { row: 'b', mail: '2', score: 50 }]);
  assert.deepEqual([...tie.contested.get('a')!].sort(), ['1', '2']);
  // Same answer as trying every combination.
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let round = 0; round < 200; round++) {
    const rows = ['a', 'b', 'c', 'd'].slice(0, 1 + Math.floor(random() * 4));
    const mails = ['1', '2', '3', '4'].slice(0, 1 + Math.floor(random() * 4));
    const edges = rows.flatMap((row) => mails.filter(() => random() < 0.7).map((m) => ({ row, mail: m, score: 30 + Math.floor(random() * 70) })));
    const score = (row: string, m: string) => edges.find((e) => e.row === row && e.mail === m)!.score;
    const best = (i: number, free: string[]): number => (i === rows.length ? 0 : Math.max(best(i + 1, free),
      ...edges.filter((e) => e.row === rows[i] && free.includes(e.mail)).map((e) => e.score + best(i + 1, free.filter((m) => m !== e.mail)))));
    const { assigned } = assignBills(edges);
    assert.equal(new Set(assigned.values()).size, assigned.size);
    assert.equal([...assigned].reduce((sum, [r, m]) => sum + score(r, m), 0), best(0, mails));
  }
});

const sameForAll = new FakeVerifier((input) => input.candidates.map(() => ({ verdict: 'same_payment', proofKind: 'receipt', amountShown: Number(input.row.amountRupees) })));

test('two equal charges in one month each get their own bill, in any row order (D2)', { skip }, async () => {
  const rows = [{ date: '2026-10-04', narration: 'STREAMBOX', ref: null, direction: 'debit' as const, amountPaise: 19900 }, { date: '2026-10-08', narration: 'STREAMBOX', ref: null, direction: 'debit' as const, amountPaise: 19900 }];
  for (const [user, order] of [['d2a', rows], ['d2b', [...rows].reverse()]] as const) {
    const doc = await statement(user, [...order]);
    await db.collection('mail_messages').insertMany(['2026-10-04', '2026-10-08'].map((d) => mail(user, { date: at(d), from: 'billing@streambox.com', subject: `Receipt ${d}`, type: 'receipt', body: 'Paid Rs 199.00' })) as never[]);
    await new BillMatcher(db, c, sameForAll).matchStatement(doc);
    const confirmed = (await billsOf(doc._id)).filter((b) => b.status === 'confirmed').map((b) => [order[b.rowIndex].date, b.mail.subject]).sort();
    assert.deepEqual(confirmed, [['2026-10-04', 'Receipt 2026-10-04'], ['2026-10-08', 'Receipt 2026-10-08']]);
  }
  // On the same day nothing tells them apart: both stay suggestions.
  const twin = await statement('d2c', [rows[0], rows[0]]);
  await db.collection('mail_messages').insertMany(['A', 'B'].map((x) => mail('d2c', { date: at('2026-10-04'), from: 'billing@streambox.com', subject: x, type: 'receipt', body: 'Paid Rs 199.00' })) as never[]);
  await new BillMatcher(db, c, sameForAll).matchStatement(twin);
  assert.ok((await billsOf(twin._id)).length && (await billsOf(twin._id)).every((b) => b.status === 'candidate'));
});

test('a linked mailbox and account add points but never confirm or exclude (D1)', { skip }, async () => {
  const accounts = await AccountsService.create(db, new CryptoService('0123456789abcdef0123456789abcdef'));
  await db.collection('email_accounts').insertOne({ _id: 'box1', userId: 'd1', email: 'a@example.com', status: 'connected' } as never);
  const saved = await accounts.create('d1', { institution: 'HDFC', kind: 'credit_card', last4: '1111', name: null, parentAccountId: null, olderLast4: ['1000'], upiIds: [] });
  await accounts.decideMailbox('d1', saved._id, 'box1', 'confirmed');
  const doc = await statement('d1', [{ date: '2026-10-05', narration: 'GOODSTORE', ref: null, direction: 'debit', amountPaise: 90000 }]);
  await accounts.chooseForStatement('d1', doc._id, saved._id);
  const linked = (await c.documents.findOne({ _id: doc._id }))!;
  const m = (subject: string, accountId: string, body: string) => ({ ...mail('d1', { date: at('2026-10-05'), from: 'shop@goodstore.in', subject, type: 'receipt', body }), accountId });
  await db.collection('mail_messages').insertMany([m('linked', 'box1', 'Rs 900.00 card ending 1000'), m('other', 'box2', 'Rs 900.00 card ending 1000')] as never[]);
  await new BillMatcher(db, c, null, accounts).matchStatement(linked);
  const [first, second] = await billsOf(doc._id);
  assert.deepEqual([first.mail.subject, second.mail.subject, first.score - second.score], ['linked', 'other', 5]);
  assert.ok(second.reasons.includes('Mentions card ··1000'), 'a replaced card is not a different card');
  assert.ok([first, second].every((b) => b.status === 'candidate'));
});

test('a confirmed sender is remembered for that merchant and user; a rejection undoes it (D4)', { skip }, async () => {
  const row = (date: string) => ({ date, narration: 'RAZ*Hashlabs', ref: null, direction: 'debit' as const, amountPaise: 354000 });
  const key = merchantKeyOf('RAZ*Hashlabs')!;
  const decision = (id: string, userId: string, status: 'confirmed' | 'rejected') => ({ _id: id, userId, statementId: 'old', rowKey: id, merchantKey: key, decidedBy: 'user', status, mailId: id, mail: { fromEmail: 'Pay@Ledgerly.io' } });
  const run = async (user: string) => {
    const doc = await statement(user, [row('2026-10-05')]);
    await db.collection('mail_messages').insertMany([
      mail(user, { date: at('2026-10-05'), from: 'news@other.in', subject: 'other', type: 'receipt', body: 'Rs 3,540.00' }),
      mail(user, { date: at('2026-10-06'), from: 'pay@ledgerly.io', subject: 'learned', type: 'receipt', body: 'Rs 3,540.00' }),
    ] as never[]);
    await new BillMatcher(db, c, null).matchStatement(doc);
    return billsOf(doc._id);
  };
  await c.bills.insertMany([decision('l1', 'd4a', 'confirmed'), decision('l2', 'd4c', 'confirmed'), decision('l3', 'd4c', 'rejected')] as never[]);
  const [first] = await run('d4a');
  assert.equal(first.mail.subject, 'learned');
  assert.equal(first.status, 'candidate', 'never confirmed on this alone');
  const reason = 'You confirmed this sender for this merchant before';
  for (const user of ['d4b', 'd4c']) assert.ok(!(await run(user)).some((b) => b.reasons.includes(reason)), user);
});

test('one bill for two charges, and two bills for one charge, only when the amounts add up (D6)', { skip }, async () => {
  const pay = (date: string, amountPaise: number) => ({ date, narration: 'HOMENEEDS', ref: null, direction: 'debit' as const, amountPaise });
  const doc = await statement('d6', [pay('2026-10-05', 100000), pay('2026-10-09', 200000), pay('2026-10-12', 50000)]);
  const m = (subject: string, body: string) => mail('d6', { date: at('2026-10-04'), from: 'bills@homeneeds.in', subject, type: 'bill', body });
  const [big, a, b] = [m('big', 'Total Rs 3,000.00'), m('a', 'Rs 200.00'), m('b', 'Rs 300.00')];
  await db.collection('mail_messages').insertMany([big, a, b] as never[]);
  const matcher = new BillMatcher(db, c, null);
  const rows = await c.rows.find({ statementId: doc._id }).sort({ index: 1 }).toArray();
  assert.deepEqual((await matcher.splitSuggestions(doc, rows)).map((x) => [x.mailId, x.rowIndexes]), [[big._id, [0, 1]]]);
  await assert.rejects(matcher.confirmSplit(doc, rows, [0, 2], big._id as string), /do not add up/);
  await matcher.confirmSplit(doc, rows, [0, 1], big._id as string);
  await assert.rejects(matcher.confirmCombined(doc, rows[0], rowKeys(rows)[0], [a._id, b._id] as string[]), /do not add up/);
  await matcher.confirmCombined(doc, rows[2], rowKeys(rows)[2], [a._id, b._id] as string[]);
  // Matching again keeps the user's groups.
  await matcher.matchStatement(doc);
  const confirmed = (await billsOf(doc._id)).filter((x) => x.status === 'confirmed');
  assert.deepEqual(confirmed.map((x) => [x.rowIndex, x.mail.subject, x.group]).sort(), [[0, 'big', 'split'], [1, 'big', 'split'], [2, 'a', 'combined'], [2, 'b', 'combined']]);
});

test('charges no stored mail can cover are left out of the coverage (E6)', { skip }, async () => {
  const row = (date: string) => ({ date, narration: 'GOODSTORE', ref: null, direction: 'debit' as const, amountPaise: 90000 });
  const doc = await statement('e6', [row('2026-01-10'), row('2026-12-05')]);
  await db.collection('mail_messages').insertOne(mail('e6', { date: at('2026-12-05'), from: 'shop@goodstore.in', subject: 's', type: 'receipt', body: 'Rs 900.00' }) as never);
  const matcher = new BillMatcher(db, c, null);
  const cov = await matcher.matchStatement(doc);
  assert.deepEqual([cov.debitRows, cov.noEmail], [1, 1]);
  const none = await matcher.matchStatement(await statement('e6-nobody', [row('2026-12-05')]));
  assert.deepEqual([none.debitRows, none.noEmail], [0, 1]);
});

test('no AI credits: matching waits; running out halfway keeps the statement queued for the AI checks', { skip }, async () => {
  const { AiPausedError } = await import('../../src/shared/ai-credits.js');
  const doc = await statement('paused', [{ date: '2026-10-05', narration: 'GOODSTORE', ref: null, direction: 'debit', amountPaise: 100000 }]);
  await db.collection('mail_messages').insertOne(mail('paused', { date: at('2026-10-05', 1), from: 'shop@goodstore.in', subject: 'Order invoice', type: 'invoice', body: 'Total ₹1,000.00', pdfAmounts: [100000] }) as never);
  let paused = true;
  let out = true;
  const answer = new FakeVerifier((input) => input.candidates.map(() => ({ verdict: 'same_payment', proofKind: 'invoice', amountShown: 1000 })));
  const matcher = new BillMatcher(db, c, { verify: async (...a) => { if (out) throw new AiPausedError(); return answer.verify(...a); } }, undefined, async () => paused);
  await c.documents.updateOne({ _id: doc._id }, { $set: { 'extraction.status': 'verified', saved: true } as never });
  const state = async () => (await c.documents.findOne({ _id: doc._id }) as never as { billMatch?: { status: string; claimUntil: Date | null } }).billMatch;
  const before = await state();
  assert.equal(await matcher.runOnce(['paused']), false);
  assert.deepEqual(await state(), before, 'not claimed');
  paused = false;
  assert.equal(await matcher.runOnce(['paused']), false);
  assert.deepEqual([(await state())!.status, (await state())!.claimUntil], ['queued', null]);
  out = false;
  assert.equal(await matcher.runOnce(['paused']), true);
  assert.equal((await state())!.status, 'done');
  assert.equal((await billsOf(doc._id))[0].status, 'confirmed');
});
