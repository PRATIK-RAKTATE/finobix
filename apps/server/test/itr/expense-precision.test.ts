import assert from 'node:assert/strict';
import test from 'node:test';
import type { ExpenseExtraction } from '../../src/itr/extraction.types.js';
import { isNonFinancial, shouldEscalate, skipReasonForExtraction, skipReasonForNotice, validateExpense } from '../../src/itr/services/expense-validation.js';

import { minorUnits, storedFields } from '../../src/itr/services/money.js';
import { redactSensitive } from '../../src/itr/services/ai.service.js';

const base: ExpenseExtraction = {
  documentType: 'other', title: 'x', description: 'x', purpose: 'x', vendorName: 'GitHub',
  vendorGstin: null, invoiceNumber: null, invoiceDate: null, currency: 'INR',
  subtotal: null, cgst: null, sgst: null, igst: null, taxTotal: null, total: null,
  paymentMethod: null, lineItems: [], itrSection: 'unknown', evidence: [], confidence: 0.1,
};

test('non-financial documents are skipped and never escalated', () => {
  assert.equal(isNonFinancial(base), true);
  assert.equal(shouldEscalate(base, [{ code: 'missing_total', message: '' }]), false);
  assert.equal(isNonFinancial({ ...base, documentType: 'receipt' }), false);
  assert.equal(isNonFinancial({ ...base, total: 100 }), false);
});

test('escalation only for financial documents with uncertain or ungrounded numbers', () => {
  const bill: ExpenseExtraction = { ...base, documentType: 'invoice', total: 1180, confidence: 0.95 };
  assert.equal(shouldEscalate(bill, []), false);
  assert.equal(shouldEscalate({ ...bill, confidence: 0.4 }, []), true);
  assert.equal(shouldEscalate({ ...bill, confidence: 0.6 }, []), false);
  assert.equal(shouldEscalate(bill, [{ code: 'total_not_grounded', message: '' }]), true);
  assert.equal(shouldEscalate({ ...bill, total: null }, [{ code: 'missing_total', message: '' }]), false);
});

test('failed payments and charge reminders are skipped; real receipts are not', () => {
  assert.match(skipReasonForNotice('Your ChatGPT Plus payment was declined') ?? '', /failed or declined/);
  assert.match(skipReasonForNotice('Google Play', 'There was a problem with your payment. Update your payment method') ?? '', /failed or declined/);
  assert.match(skipReasonForNotice('Transaction failed for order #123') ?? '', /failed or declined/);
  assert.match(skipReasonForNotice('Your EX File Manager trial ends on 25 Sep') ?? '', /upcoming charge/);
  assert.equal(skipReasonForNotice('Your receipt from Anthropic, PBC #2933-1231', 'Amount paid ₹2,033.00. Your subscription will renew on 28 Dec.'), undefined);
  assert.equal(skipReasonForNotice('Payment successful', 'Rs. 1,061 paid to Hostinger'), undefined);
});

test('clear receipts pass with advisory issues; real problems stay blocking', () => {
  const emailDate = Date.parse('2026-11-05T10:00:00+05:30');
  const receipt: ExpenseExtraction = { ...base, documentType: 'receipt', vendorName: 'Hostinger', total: 1061, confidence: 0.7 };
  const text = 'Hostinger receipt. Domain renewal .IN. Total paid: ₹1,061.00';

  const missingDate = validateExpense(receipt, text, '2026-27', { emailDate });
  assert.equal(missingDate.passed, true);
  assert.deepEqual(missingDate.issues.map(i => `${i.code}:${i.severity}`), ['missing_date:advisory', 'low_confidence:advisory']);

  assert.equal(validateExpense(receipt, text, '2026-27').passed, false, 'no email date → missing date stays blocking');
  assert.equal(validateExpense({ ...receipt, confidence: 0.3 }, text, '2026-27', { emailDate }).passed, false);
  assert.equal(validateExpense({ ...receipt, total: 9999 }, text, '2026-27', { emailDate }).passed, false, 'ungrounded total blocks');
  assert.equal(validateExpense({ ...receipt, currency: 'USD' }, text, '2026-27', { emailDate }).passed, false, 'foreign currency blocks');

  const foreignTaxId = validateExpense({ ...receipt, vendorGstin: 'EU372045196', confidence: 0.9 }, text, '2026-27', { emailDate });
  assert.equal(foreignTaxId.passed, true);
  const badGstin = validateExpense({ ...receipt, vendorGstin: '27AAAAA0000A1Z0', confidence: 0.9 }, text, '2026-27', { emailDate });
  assert.equal(badGstin.passed, false);

  const ungroundedDate = validateExpense({ ...receipt, invoiceDate: '2026-11-04', confidence: 0.9 }, text, '2026-27', { emailDate });
  assert.equal(ungroundedDate.passed, true, 'date near the email date is advisory');
  const farDate = validateExpense({ ...receipt, invoiceDate: '2026-05-01', confidence: 0.9 }, text, '2026-27', { emailDate });
  assert.equal(farDate.passed, false, 'ungrounded date far from the email date blocks');
});

test('trial reminders with words in between and zero-amount documents are skipped', () => {
  assert.match(skipReasonForNotice('Your trial for EX File Manager will end on 21 Sept 2026') ?? '', /upcoming charge/);
  assert.match(skipReasonForExtraction({ documentType: 'invoice', total: 0 }) ?? '', /zero-amount/);
  assert.equal(skipReasonForExtraction({ documentType: 'invoice', total: 249 }), undefined);
});


test('decimal rounding and persistence use integers with native foreign minor units', () => {
  assert.equal(minorUnits(1.005), 101);
  assert.equal(minorUnits(-1.005), -101);
  assert.equal(minorUnits(0.0005, 3), 1);
  assert.throws(() => minorUnits(Number.MAX_SAFE_INTEGER), RangeError);
  const inr = storedFields({ ...base, total: 123456.75, cgst: 12.35, lineItems: [{ description: 'Item', amount: 10.19 }] });
  assert.equal(inr.totalPaise, 12345675);
  assert.equal(inr.cgstPaise, 1235);
  assert.equal(inr.lineItems[0].amountPaise, 1019);
  const usd = storedFields({ ...base, total: 6.45, currency: 'USD' });
  assert.equal(usd.totalPaise, null);
  assert.deepEqual(usd.foreignAmount, { currency: 'USD', amountMinor: 645, decimals: 2 });
  assert.deepEqual(storedFields({ ...base, total: 500, currency: 'JPY' }).foreignAmount, { currency: 'JPY', amountMinor: 500, decimals: 0 });
});

test('redaction removes secrets, standalone PAN, embedded PAN and access tokens', () => {
  const safe = redactSensitive('Total Rs 1180.25\nPAN ABCDE1234F\nGSTIN 27ABCDE1234F1Z0\nRef fbx_MYTOKEN\nPassword: random-pass\nDoc secret invoice', ['secret']);
  for (const secret of ['ABCDE1234F', '27ABCDE1234F1Z0', 'fbx_MYTOKEN', 'random-pass', 'Doc secret']) assert.ok(!safe.includes(secret));
  assert.match(safe, /1180.25/);
});
