import assert from 'node:assert/strict';
import test from 'node:test';
import { ZipArchive } from 'archiver';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { fromBufferPromise } from 'yauzl';
import type { TransactionDoc } from '../../src/finance/models.js';
import type { Match, StatementRow } from '../../src/itr/models.js';
import { expandUploads } from '../../src/itr/services/document-upload.js';
import { classifyDocumentText } from '../../src/itr/services/documents.service.js';
import { indianGrouping, invoiceEmailTerms, mentionsAmount, withoutGateways } from '../../src/itr/services/invoice-search.service.js';
import { invoicePageRanges, sliceInvoicePdf } from '../../src/itr/services/invoice-pdf.js';
import { corroborateRows } from '../../src/itr/services/statement-corroboration.js';
import { confidenceBand } from '../../src/itr/services/statement-review-data.js';
import { compareStatementReads, printedSummary, verifyStatement, verificationStatus } from '../../src/itr/services/statement-verification.js';

const signal = new AbortController().signal;
const date = '2025-04-10';
const txn = (narration: string, amount: number, balance?: number) => ({
  date, direction: 'debit' as const, narration, amount, balance, grounded: true, rowIndex: 0,
});

function zip(files: [string, Buffer][]) {
  const archive = new ZipArchive();
  const chunks: Buffer[] = [];
  return new Promise<Buffer>((resolve, reject) => {
    archive.on('data', chunk => chunks.push(chunk));
    archive.once('error', reject);
    archive.once('end', () => resolve(Buffer.concat(chunks)));
    for (const [name, bytes] of files) archive.append(bytes, { name });
    void archive.finalize().catch(reject);
  });
}

test('upload classifies invoice evidence and statement tables and bounds archive expansion', async () => {
  assert.equal(classifyDocumentText('Statement Period\nAccount No. 1234\nDate Narration Debit Credit Balance'), 'statement');
  assert.equal(classifyDocumentText('Tax Invoice No. A-2026\nTotal amount paid 100.50'), 'bill');
  assert.equal(classifyDocumentText('Some ambiguous content'), undefined);
  assert.equal(classifyDocumentText('Transaction Statement for 98XXXXXX42\nDate Transaction Details Type Amount\nApr 10, 2026 Paid to merchant DEBIT ₹250\nTransaction ID T2604101234567890123456'), 'statement');
  // Bills that print a Date / Description / Amount / Balance table stay bills.
  assert.equal(classifyDocumentText('Electricity Bill\nConsumer No 1234\nBill Date 05-04-2026  Due Date 20-04-2026\nDescription  Units  Amount\nEnergy charges 120 900.00\nPrevious Balance 0.00\nTotal Amount Payable 1,020.00'), 'bill');
  assert.equal(classifyDocumentText('Fiber broadband\nAccount No 1100\nStatement Date 01-04-2026\nTransactions\nDate Description Amount\n01-04 Plan rental 999.00\nBalance due 1,178.82\nTax Invoice No INV-22'), 'bill');
  // Card statements carry bill-like words (due date, GSTIN) but list many dated rows.
  assert.equal(classifyDocumentText('Credit Card Statement\nCard No XXXX 1234\nStatement Date 05/04/2026 Payment Due Date 25/04/2026\nGSTIN 27AAACH2702H1Z1\nDate Description Amount\n01/03/2026 AMAZON 499.00\n03/03/2026 SWIGGY 250.00\n10/03/2026 APOLLO 800.00'), 'statement');
  assert.equal(classifyDocumentText('Credit Card Statement\nCard No XXXX 1234\nStatement Date 05/04/2026\nGSTIN 27AAACH2702H1Z1\n01/03/2026 AMAZON 499.00'), 'statement');
  const bytes = await zip([['folder/invoice.txt', Buffer.from('Tax Invoice No. A-2026')], ['bank.csv', Buffer.from('Date,Narration,Debit,Balance')]]);
  const files = await expandUploads([{ filename: 'batch.zip', bytes, mimeType: 'application/zip' }]);
  assert.deepEqual(files.map(file => file.filename), ['invoice.txt', 'bank.csv']);
  assert.equal((await fromBufferPromise(bytes)).entryCount, 2);
  const big = await zip([['invoice.txt', Buffer.alloc(25 * 1024 * 1024 + 1)]]);
  await assert.rejects(expandUploads([{ filename: 'batch.zip', bytes: big, mimeType: 'application/zip' }]), { code: 'PAYLOAD_TOO_LARGE' });
});

test('multi-invoice PDF boundaries retain continuation pages and slice to separate originals', async () => {
  const pageText = ['Tax Invoice No. INV-123 Page 1 of 2', 'Tax Invoice No. INV-123 Page 2 of 2', 'Tax Invoice No. INV-456 Page 1 of 1'];
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const text of pageText) pdf.addPage().drawText(text, { x: 24, y: 750, font });
  const ranges = invoicePageRanges(pageText);
  assert.deepEqual(ranges, [{ from: 1, to: 2 }, { from: 3, to: 3 }]);
  const parts = await sliceInvoicePdf(Buffer.from(await pdf.save()), ranges, [], signal);
  assert.deepEqual(await Promise.all(parts.map(async part => (await PDFDocument.load(part)).getPageCount())), [2, 1]);
});

test('independent read diffs retain omitted, changed and extra rows and gate until accepted', () => {
  const primary = [txn('first vendor', 10, 90), txn('second vendor', 20, 70), { ...txn('third vendor', 25, 45), date: '2025-04-12' }];
  const alternate = [txn('first vendor', 10), txn('second vendor', 22), { ...txn('unrelated vendor', 30), date: '2025-04-11' }];
  const diff = compareStatementReads(primary, alternate);
  assert.deepEqual(diff.rows.map(row => row.check2), ['agree', 'differs', 'missing_in_second']);
  assert.equal(diff.rows[1].secondRead?.amountPaise, 2200);
  assert.equal(diff.extraRows[0].amountPaise, 3000);
  const summary = printedSummary([[['Total debits', '55.00'], ['Total credits 0.00'], ['Transaction count', 4]]]);
  assert.deepEqual(summary, { printedDebitTotalPaise: 5500, printedCreditTotalPaise: 0, printedTransactionCount: 4 });
  const result = verifyStatement(primary, alternate, { kind: 'bank', openingBalance: 100, closingBalance: 45 }, summary, 'layout');
  assert.equal(result.verification.status, 'needs_review');
  assert.deepEqual(result.verification.check1.issues, ['printed_transaction_count']);
  result.rows[1].acceptedChecks = ['check2'];
  result.rows[2].acceptedChecks = ['check2'];
  result.verification.acceptedIssues = ['printed_transaction_count', diff.extraRows[0].id];
  assert.equal(verificationStatus(result.verification, result.rows), 'verified');
});

test('corroboration flags same-reference amount conflicts and lists absent SMS', () => {
  const row = {
    _id: 'row', date, direction: 'debit', ref: '00123987', amountPaise: 14950,
    verification: { check1: 'pass', check2: 'agree', corroboration: 'none' },
  } as StatementRow;
  const alert = (id: string, reference: string, amountPaise: number) => ({
    _id: id, source: 'sms', reference, amountPaise, direction: 'debit', accountLast4: '1234', status: 'confirmed',
    occurredAt: new Date('2025-04-11T00:10:00+05:30'), institution: 'HDFC Bank',
  } as TransactionDoc);
  const statement = { accountMask: 'XX1234', institution: 'HDFC Bank', periodFrom: '2025-04-01', periodTo: '2025-04-30' };
  const result = corroborateRows(statement, [row], [alert('conflict', '123987', 15950), alert('missing', '55555', 1000)]);
  assert.equal(result.decisions.get('row')?.status, 'conflict');
  assert.deepEqual(result.missingSms.map(sms => sms.transactionId), ['missing']);
  assert.deepEqual(corroborateRows(statement, [row], [alert('exact', '123987', 14950)]).decisions.get('row'),
    { status: 'sms', transactionId: 'exact' });
});

test('confidence bands honor thresholds, ties, conflicts and the verification gate', () => {
  const row = { direction: 'debit', verification: { check1: 'pass', check2: 'agree', corroboration: 'none' } } as const;
  const match = (score: number, rival?: number) => ({
    status: 'auto_matched', score, billIds: ['a'], candidates: rival === undefined ? [] : [{ billId: 'b', score: rival }],
  } as Match);
  assert.equal(confidenceBand(row, match(0.85), true), 'high');
  assert.equal(confidenceBand(row, match(0.95, 0.94), true), 'medium');
  assert.equal(confidenceBand(row, match(0.95), false), 'medium');
  assert.equal(confidenceBand(row, match(0.6), true), 'medium');
  assert.equal(confidenceBand(row, match(0.59), true), 'low');
  assert.equal(confidenceBand(row, undefined, true), 'not_found');
});

test('invoice email search tries the Indian digit grouping for large amounts', () => {
  assert.equal(indianGrouping('123456.00'), '1,23,456.00');
  assert.equal(indianGrouping('12345678.50'), '1,23,45,678.50');
  assert.equal(indianGrouping('999.00'), '999.00');
  assert.equal(indianGrouping('1000'), '1,000');
  const { query } = invoiceEmailTerms({ date: '2026-04-03', merchant: 'APOLLO HOSPITALS', narration: 'APOLLO', amountPaise: 12345600 }, {});
  assert.match(query, /"1,23,456\.00"/);
  assert.match(query, /"1,23,456"/);
  assert.match(query, /"123,456\.00"/);
});

test('a bill email shows the statement amount however the amount is written', () => {
  // "Rs." puts a dot right before the figure; it used to hide the amount.
  for (const content of ['paid rs.499 to swiggy', 'total: rs.499.00', 'amount ₹499', 'inr 499.', 'rs. 499,', '(499)', '499']) {
    assert.equal(mentionsAmount(content, '499') || mentionsAmount(content, '499.00'), true, content);
  }
  assert.equal(mentionsAmount('rs.1,23,456.00 paid', '1,23,456.00'), true);
  assert.equal(mentionsAmount('total rs.1,499.00', '1,499.00'), true);
  // Never part of a bigger or different number.
  for (const content of ['rs.1,499', 'total 1499', 'rs 4.99', 'rs.499,000', '499.50 due', '2499.00', 'v1.499']) {
    assert.equal(mentionsAmount(content, '499'), false, content);
  }
  assert.equal(mentionsAmount('total 1499.00', '499.00'), false);
});

test('email search leaves out payment companies when the narration names the merchant', () => {
  assert.deepEqual(withoutGateways(['razorpay', 'zomato']), ['zomato']);
  assert.deepEqual(withoutGateways(['paytm']), [], 'the gateway alone does not identify the merchant');
  const { words } = invoiceEmailTerms({ date: '2026-04-03', merchant: undefined, narration: 'UPI/123456789012/RAZORPAY/ZOMATO LTD', amountPaise: 49900 }, {});
  assert.ok(words.includes('zomato'), words.join());
  assert.ok(!words.some(word => word.includes('razorpay')), words.join());
});
