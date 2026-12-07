import assert from 'node:assert/strict';
import test from 'node:test';
import { AUTO_MATCH_SCORE, type StatementTxn } from '../../src/itr/statement.types.js';
import { assignMatches, dateOffset, domainLabel, merchantSignal, paymentFor, scorePair, statementLabel,
  type MatchBill, type MatchContext, type MatchTxn } from '../../src/itr/services/match-rules.js';

let seq = 0;

function txn(overrides: Partial<MatchTxn> & { matchStatus?: StatementTxn['match']['status']; expenseIds?: string[]; rejected?: string[] } = {}): MatchTxn {
  const { matchStatus, expenseIds, rejected, ...rest } = overrides;
  seq++;
  return {
    _id: `t${seq}`,
    statementId: 's1',
    rowIndex: seq,
    date: '2025-06-14',
    narration: 'POS 416021XXXXXX1234 SOMETHING',
    direction: 'debit',
    amountPaise: 100000,
    kind: 'purchase',
    grounded: true,
    match: {
      status: matchStatus ?? 'unmatched',
      expenseIds: expenseIds ?? [],
      reasons: [],
      candidates: [],
      rejectedExpenseIds: rejected ?? [],
    },
    ...rest,
  };
}

function bill(overrides: Partial<MatchBill> = {}): MatchBill {
  return {
    _id: `b${++seq}`,
    date: '2025-06-14',
    emailDate: '2025-06-14',
    amountPaise: 100000,
    amountMinor: 100000,
    currency: 'INR',
    vendor: 'Vendor',
    domain: 'vendor.example',
    invoiceNumber: null,
    paymentMethod: null,
    text: '',
    ...overrides,
  };
}

function ctx(txns: MatchTxn[], bills: MatchBill[], extra: Partial<MatchContext> = {}): MatchContext {
  return { txns, bills, takenBillIds: new Set(), unverifiedStatementIds: new Set(), ...extra };
}

function decisionFor(decisions: ReturnType<typeof assignMatches>, txnId: string) {
  const found = decisions.find(d => d.txnId === txnId);
  assert.ok(found, `no decision for ${txnId}`);
  return found;
}

// ---------------------------------------------------------------------------
// Signals
// ---------------------------------------------------------------------------

test('signals: domain labels, aliases and the date window', () => {
  assert.equal(domainLabel('billing.anthropic.com'), 'anthropic');
  assert.equal(domainLabel('amazon.co.in'), 'amazon');
  assert.equal(merchantSignal({ narration: 'POS GOOGLE*CLOUD', merchant: 'GOOGLE CLOUD' }, { vendor: 'Google Cloud India Pvt Ltd', domain: 'google.com' }).reason.code, 'merchant_alias');
  assert.equal(merchantSignal({ narration: 'BOOKMYSHOW MUMBAI' }, { vendor: 'BigTree Entertainment Pvt Ltd', domain: 'bookmyshow.com' }).score, 1);
  assert.equal(merchantSignal({ narration: 'UPI-IJSR PUBLICATION' }, { vendor: 'IJSR', domain: 'ijsr.net' }).reason.code, 'merchant_match');
  assert.equal(merchantSignal({ narration: 'UPI-CHAI POINT' }, { vendor: 'Anthropic, PBC', domain: 'anthropic.com' }).score, 0);

  const b = bill({ date: '2025-06-20', emailDate: '2025-06-21' });
  assert.equal(dateOffset('2025-06-14', b), 6);
  assert.equal(dateOffset('2025-06-26', b), -5);
  assert.equal(dateOffset('2025-06-27', b), undefined); // bill more than 5 days before the payment
  assert.equal(dateOffset('2025-05-06', b), 45);
  assert.equal(dateOffset('2025-05-05', b), undefined);
});

test('score: exact amount, same day and a known merchant clears the auto threshold', () => {
  const t = txn({ narration: 'POS 416021XXXXXX1234 GOOGLE CLOUD', merchant: 'GOOGLE CLOUD', amountPaise: 203305 });
  const pair = scorePair(t, bill({ vendor: 'Google Cloud India', domain: 'google.com', amountPaise: 203305 }));
  assert.ok(pair);
  assert.ok(pair.score >= AUTO_MATCH_SCORE);
  assert.deepEqual(pair.reasons.map(r => r.code), ['amount_exact', 'date_same', 'merchant_alias']);
  assert.equal(scorePair(t, bill({ amountPaise: 9900 })), undefined, 'no amount or reference tie → not a candidate');
  assert.equal(scorePair({ ...t, direction: 'credit' }, bill({ amountPaise: 203305 })), undefined);
});

test('invoice references suggest a mismatch and make an exact amount decisive', () => {
  const txnRow = txn({ narration: 'NEFT IJSR INV2025SR2611', amountPaise: 590000 });
  const mismatch = scorePair(txnRow, bill({ invoiceNumber: 'INV2025/SR2611', amountPaise: 500000 }));
  assert.ok(mismatch && mismatch.score < AUTO_MATCH_SCORE);
  assert.equal(mismatch.reasons[0].code, 'ref_in_narration');
  const exact = scorePair(txnRow, bill({ invoiceNumber: 'INV2025/SR2611', amountPaise: 590000 }));
  assert.ok(exact && exact.score >= AUTO_MATCH_SCORE);
});

test('foreign bills match native minor units without FX conversion', () => {
  const usdBill = bill({ currency: 'USD', amountMinor: 2000, amountPaise: null, vendor: 'OpenAI', domain: 'openai.com' });
  const exact = scorePair(txn({ narration: 'POS OPENAI', amountPaise: 180100, originalMinor: 2000, originalCurrency: 'USD' }), usdBill);
  assert.ok(exact && exact.score >= AUTO_MATCH_SCORE);
  assert.equal(scorePair(txn({ narration: 'POS OPENAI', amountPaise: 250000 }), usdBill), undefined);
});

// ---------------------------------------------------------------------------
// Assignment
// ---------------------------------------------------------------------------

test('assign: clear match is auto-matched; a failed statement check only suggests it', () => {
  const t = txn({ narration: 'POS ANTHROPIC CLAUDE.AI', amountPaise: 203305 });
  const b = bill({ vendor: 'Anthropic, PBC', domain: 'mail.anthropic.com', amountPaise: 203305 });
  const auto = decisionFor(assignMatches(ctx([t], [b])), t._id);
  assert.equal(auto.status, 'auto_matched');
  assert.deepEqual(auto.expenseIds, [b._id]);

  const unverified = decisionFor(assignMatches(ctx([t], [b], { unverifiedStatementIds: new Set(['s1']) })), t._id);
  assert.equal(unverified.status, 'suggested');
  assert.ok(unverified.reasons.some(r => r.code === 'statement_unverified'));

  const ungrounded = decisionFor(assignMatches(ctx([{ ...t, grounded: false }], [b])), t._id);
  assert.equal(ungrounded.status, 'suggested');
});

test('assign: greedy one-to-one, near ties go to the tie-break and stay suggested', () => {
  const t1 = txn({ narration: 'NETFLIX.COM', amountPaise: 19900, date: '2025-06-01' });
  const t2 = txn({ narration: 'NETFLIX.COM', amountPaise: 19900, date: '2025-07-01' });
  const b1 = bill({ vendor: 'Netflix', domain: 'netflix.com', amountPaise: 19900, date: '2025-06-01', emailDate: '2025-06-01' });
  const b2 = bill({ vendor: 'Netflix', domain: 'netflix.com', amountPaise: 19900, date: '2025-07-01', emailDate: '2025-07-01' });
  const decisions = assignMatches(ctx([t1, t2], [b1, b2]));
  assert.deepEqual(decisionFor(decisions, t1._id).expenseIds, [b1._id]);
  assert.deepEqual(decisionFor(decisions, t2._id).expenseIds, [b2._id]);

  const tied = txn({ narration: 'SWIGGY', amountPaise: 41200 });
  const s1 = bill({ vendor: 'Swiggy', domain: 'swiggy.in', amountPaise: 41200 });
  const s2 = bill({ vendor: 'Swiggy', domain: 'swiggy.in', amountPaise: 41200 });
  const tie = decisionFor(assignMatches(ctx([tied], [s1, s2])), tied._id);
  assert.equal(tie.status, 'suggested');
  assert.equal(tie.tie?.length, 2);
  assert.equal(tie.candidates.length, 2);
});

test('assign: matches across the 31 March boundary', () => {
  const t = txn({ narration: 'POS GITHUB INC', amountPaise: 84000, date: '2026-03-31' });
  const b = bill({ vendor: 'GitHub', domain: 'github.com', amountPaise: 84000, date: '2026-04-01', emailDate: '2026-04-01' });
  const decision = decisionFor(assignMatches(ctx([t], [b])), t._id);
  assert.equal(decision.status, 'auto_matched');
  assert.equal(decisionFor(assignMatches(ctx([t], [{ ...b, date: '2026-06-01', emailDate: '2026-06-01' }])), t._id).status, 'unmatched');
});

test('assign: confirmed, rejected and ignored decisions are never overwritten', () => {
  const b = bill({ vendor: 'Uber', domain: 'uber.com', amountPaise: 35000 });
  const confirmed = txn({ narration: 'UBER TRIP', amountPaise: 35000, matchStatus: 'confirmed', expenseIds: [b._id] });
  const other = txn({ narration: 'UBER TRIP', amountPaise: 35000 });
  const rejectedOnce = txn({ narration: 'UBER TRIP', amountPaise: 35000, rejected: [b._id] });
  const ignored = txn({ narration: 'UBER TRIP', amountPaise: 35000, matchStatus: 'ignored' });
  const decisions = assignMatches(ctx([confirmed, other, rejectedOnce, ignored], [b]));
  assert.equal(decisions.length, 2, 'locked rows get no decision');
  assert.equal(decisionFor(decisions, other._id).status, 'unmatched', 'the confirmed bill is taken');
  assert.equal(decisionFor(decisions, rejectedOnce._id).status, 'unmatched');

  const free = assignMatches(ctx([rejectedOnce], [b]));
  assert.equal(decisionFor(free, rejectedOnce._id).status, 'unmatched', 'a rejected pair is never proposed again');
  const taken = assignMatches(ctx([other], [b], { takenBillIds: new Set([b._id]) }));
  assert.equal(decisionFor(taken, other._id).status, 'unmatched');
});

test('assign: one payment for several bills from the same vendor', () => {
  const t = txn({ narration: 'RAZ*IJSR PUBLICATION', amountPaise: 150000, date: '2025-06-14' });
  const a = bill({ vendor: 'IJSR', domain: 'ijsr.net', amountPaise: 100000, date: '2025-06-12', emailDate: '2025-06-12' });
  const b = bill({ vendor: 'IJSR', domain: 'ijsr.net', amountPaise: 50000, date: '2025-06-13', emailDate: '2025-06-13' });
  const c = bill({ vendor: 'IJSR', domain: 'ijsr.net', amountPaise: 70000, date: '2025-06-13', emailDate: '2025-06-13' });
  const decision = decisionFor(assignMatches(ctx([t], [a, b, c])), t._id);
  assert.equal(decision.status, 'suggested');
  assert.deepEqual(decision.expenseIds.sort(), [a._id, b._id].sort());
  assert.equal(decision.reasons[0].code, 'amount_sum');
});

test('assign: refunds point at the original purchase and forex fees follow their purchase', () => {
  const purchase = txn({ narration: 'AMAZON PAY INDIA', merchant: 'AMAZON PAY INDIA', amountPaise: 49900, date: '2025-05-01' });
  const refund = txn({ narration: 'REFUND AMAZON PAY INDIA', direction: 'credit', kind: 'refund', amountPaise: 49900, date: '2025-05-10' });
  const amazon = bill({ vendor: 'Amazon', domain: 'amazon.in', amountPaise: 49900, date: '2025-05-01', emailDate: '2025-05-01' });
  const decisions = assignMatches(ctx([purchase, refund], [amazon]));
  assert.equal(decisionFor(decisions, purchase._id).status, 'auto_matched');
  const refundDecision = decisionFor(decisions, refund._id);
  assert.equal(refundDecision.status, 'suggested');
  assert.deepEqual(refundDecision.expenseIds, [amazon._id]);
  assert.equal(refundDecision.reasons[0].code, 'refund_of');

  const foreign = txn({ narration: 'POS ANTHROPIC USD 24.00', amountPaise: 203305, originalMinor: 2400, originalCurrency: 'USD', rowIndex: 10 });
  const fee = txn({ narration: 'GST ON MARKUP FEE', kind: 'fee', amountPaise: 1312, rowIndex: 11 });
  const anthropic = bill({ vendor: 'Anthropic', domain: 'anthropic.com', currency: 'USD', amountMinor: 2400, amountPaise: null });
  const fx = assignMatches(ctx([foreign, fee], [anthropic]));
  assert.equal(decisionFor(fx, foreign._id).status, 'auto_matched');
  const feeDecision = decisionFor(fx, fee._id);
  assert.deepEqual(feeDecision.expenseIds, [anthropic._id]);
  assert.equal(feeDecision.reasons[0].code, 'fx_fee_of');
});

test('payments and labels', () => {
  const labels = new Map([['s1', 'HDFC Bank XX1234']]);
  const base = { statementId: 's1', direction: 'debit' as const };
  const m = (status: StatementTxn['match']['status']) => ({ status, expenseIds: ['b'], reasons: [], candidates: [], rejectedExpenseIds: [] });
  assert.deepEqual(paymentFor([], labels), { status: 'none', txnIds: [] });
  assert.deepEqual(
    paymentFor([{ ...base, _id: 't2', date: '2025-06-20', match: m('confirmed') }, { ...base, _id: 't1', date: '2025-06-14', match: m('auto_matched') }, { ...base, _id: 't3', date: '2025-06-01', match: m('suggested') }], labels),
    { status: 'found', txnIds: ['t2', 't1'], paidOn: '2025-06-14', via: 'HDFC Bank XX1234' }
  );
  assert.equal(paymentFor([{ ...base, _id: 't3', date: '2025-06-01', match: m('suggested') }], labels).status, 'suggested');

  assert.equal(statementLabel({ institution: 'HDFC Bank', accountMask: 'XX1234', kind: 'bank', filename: 'a.csv' }), 'HDFC Bank XX1234');
  assert.equal(statementLabel({ institution: 'ICICI Bank', accountMask: 'XX9876', kind: 'credit_card', filename: 'a.pdf' }), 'ICICI Bank Card XX9876');
  assert.equal(statementLabel({ kind: 'unknown', filename: 'export.csv' }), 'export.csv');
});

// ---------------------------------------------------------------------------
// HTTP surface (real Express router, fake service)
// ---------------------------------------------------------------------------

