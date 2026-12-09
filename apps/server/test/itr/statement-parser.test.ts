import assert from 'node:assert/strict';
import test from 'node:test';
import { utils, write } from 'xlsx';
import { BrainerError, type Brainer } from '../../src/brainer/index.js';
import type { ColumnMapping, StatementChunkExtraction } from '../../src/itr/statement.types.js';
import {
  StatementParser,
  analyzeNarration,
  balanceChain,
  chunkRows,
  computeChecks,
  dedupeKeys,
  detectColumns,
  detectStatementFormat,
  isStatementVerified,
  parseStatementAmount,
  parseStatementDate,
  type ParsedTxn,
  type StatementParseInput,
} from '../../src/itr/services/statement-parser.service.js';
import { buildPdf } from './pdf.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** HDFC-style export: account details above the header, a wrapped narration line and a summary block below. */
const HDFC_CSV = [
  'HDFC BANK Ltd.,,,,,,',
  'Account No :,50100123451234,,,,,',
  'Statement From : 01/04/2025 To : 30/04/2025,,,,,,',
  ',,,,,,',
  'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
  '01/04/25,UPI-SWIGGY-SWIGGY.STORES@AXB-UTIB0000553-509112345678-PAYMENT,0000509112345678,01/04/25,412.00,,"9,588.00"',
  '05/04/25,NEFT CR-HDFC0000001-ACME PVT LTD-SALARY APR,,05/04/25,,"50,000.00","59,588.00"',
  '06/04/25,POS 416021XXXXXX1234 GOOGLE CLOUD,,06/04/25,"2,033.05",,"57,554.95"',
  ',INDIA PVT LTD,,,,,',
  '10/04/25,ATM WDL 1234 MG ROAD,,10/04/25,"2,000.00",,"55,554.95"',
  'STATEMENT SUMMARY :-,,,,,,',
  'Opening Balance,Dr Count,Cr Count,Debits,Credits,Closing Bal',
  '"10,000.00",3,1,"4,445.05","50,000.00","55,554.95"',
].join('\n');

/** Kotak-style workbook: one Amount column with a Dr/Cr marker and Excel serial dates. */
function kotakWorkbook(): Buffer {
  const sheet = utils.aoa_to_sheet([
    ['Kotak Mahindra Bank', '', '', '', '', '', ''],
    ['Account No. XXXXXX9876', '', '', '', '', '', ''],
    ['Sl. No.', 'Date', 'Description', 'Chq / Ref No.', 'Amount', 'Dr / Cr', 'Balance', 'Dr / Cr'],
    [1, 45748, 'OPENING BALANCE', '', '', '', 1000, 'CR'],
    [2, 45749, 'NACH-STAR HEALTH INSURANCE', 'NACH123', 1500, 'DR', 500, 'CR'],
    [3, 45750, 'REFUND AMAZON SELLER', '', 250, 'CR', 750, 'CR'],
  ]);
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, 'Statement');
  return write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

type Call = { method: string; input: unknown };

function fakeBrainer(handlers: Partial<Record<'decisions.low' | 'decisions.medium' | 'text.high' | 'vision.medium', (input: unknown) => unknown>>) {
  const calls: Call[] = [];
  const handler = (method: keyof typeof handlers) => async (request: { input: unknown }) => {
    calls.push({ method, input: request.input });
    const fn = handlers[method];
    if (!fn) throw new BrainerError('NO_ROUTE');
    return fn(request.input);
  };
  const brainer = {
    decisions: { low: handler('decisions.low'), medium: handler('decisions.medium') },
    text: { high: handler('text.high') },
    vision: { medium: handler('vision.medium') },
  } as unknown as Brainer;
  return { brainer, calls };
}

const usage = { inputTokens: 500, outputTokens: 100, estimatedUsd: 0.0001 };

function parseInput(bytes: Buffer, filename: string, overrides: Partial<StatementParseInput> = {}): StatementParseInput {
  return {
    statement: { _id: 'st_1', filename },
    bytes,
    passwords: [],
    signal: new AbortController().signal,
    findSavedMapping: async () => undefined,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Cells
// ---------------------------------------------------------------------------

test('amounts: Indian grouping, brackets, Dr/Cr suffixes and dashes', () => {
  assert.deepEqual(parseStatementAmount('1,23,456.00'), { value: 123456 });
  assert.deepEqual(parseStatementAmount('(500.00)'), { value: -500 });
  assert.deepEqual(parseStatementAmount('1,234.00 Cr'), { value: 1234, side: 'cr' });
  assert.deepEqual(parseStatementAmount('99.50Dr'), { value: 99.5, side: 'dr' });
  assert.deepEqual(parseStatementAmount('₹ 99'), { value: 99 });
  assert.deepEqual(parseStatementAmount('-12.5'), { value: -12.5 });
  assert.deepEqual(parseStatementAmount(42), { value: 42 });
  assert.equal(parseStatementAmount('-'), undefined);
  assert.equal(parseStatementAmount(''), undefined);
  assert.equal(parseStatementAmount('Debits'), undefined);
});

test('dates are day-first, including Excel serials and month names', () => {
  assert.equal(parseStatementDate('05/04/25'), '2025-04-05');
  assert.equal(parseStatementDate('05-04-2025'), '2025-04-05');
  assert.equal(parseStatementDate('05-Apr-2025'), '2025-04-05');
  assert.equal(parseStatementDate('5 Apr 25'), '2025-04-05');
  assert.equal(parseStatementDate('Apr 5, 2025'), '2025-04-05');
  assert.equal(parseStatementDate('2025-04-05'), '2025-04-05');
  assert.equal(parseStatementDate(45748), '2025-04-01');
  assert.equal(parseStatementDate(12), undefined);
  assert.equal(parseStatementDate('31/02/25'), undefined);
  assert.equal(parseStatementDate('Opening Balance'), undefined);
});

test('file formats are sniffed from bytes first', () => {
  assert.equal(detectStatementFormat(Buffer.from('%PDF-1.4'), 'x.csv'), 'pdf');
  assert.equal(detectStatementFormat(kotakWorkbook(), 'statement'), 'xlsx');
  assert.equal(detectStatementFormat(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1]), 'a.bin'), 'xls');
  assert.equal(detectStatementFormat(Buffer.from('<table></table>'), 'SBI.xls'), 'xls');
  assert.equal(detectStatementFormat(Buffer.from('a,b'), 'export.CSV'), 'csv');
  assert.equal(detectStatementFormat(Buffer.from('hello'), 'notes.docx'), undefined);
});

test('header detection maps common bank column names', () => {
  const hdfc = detectColumns(['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance']);
  assert.deepEqual(hdfc.roles, { date: 0, narration: 1, ref: 2, valueDate: 3, debit: 4, credit: 5, balance: 6 });
  assert.equal(hdfc.valid, true);
  const axis = detectColumns(['Tran Date', 'CHQNO', 'PARTICULARS', 'DR', 'CR', 'BAL', 'SOL']);
  assert.deepEqual(axis.roles, { date: 0, ref: 1, narration: 2, debit: 3, credit: 4, balance: 5 });
  const kotak = detectColumns(['Sl. No.', 'Date', 'Description', 'Chq / Ref No.', 'Amount', 'Dr / Cr', 'Balance', 'Dr / Cr']);
  assert.equal(kotak.roles.drCr, 5);
  assert.equal(kotak.roles.amount, 4);
  assert.equal(detectColumns(['Name', 'Email']).valid, false);
});

// ---------------------------------------------------------------------------
// Narration cleanup
// ---------------------------------------------------------------------------

test('narration cleanup finds merchant, refs, VPA, card and kind', () => {
  const upi = analyzeNarration('UPI/509112345678/SWIGGY/swiggy@axisb/ICICI Bank', 'debit');
  assert.equal(upi.merchant, 'SWIGGY');
  assert.equal(upi.ref, '509112345678');
  assert.equal(upi.upiVpa, 'swiggy@axisb');
  assert.equal(upi.kind, 'purchase');

  const hdfcUpi = analyzeNarration('UPI-SWIGGY-SWIGGY.STORES@AXB-UTIB0000553-509112345678-PAYMENT', 'debit');
  assert.equal(hdfcUpi.merchant, 'SWIGGY');
  assert.equal(hdfcUpi.upiVpa, 'swiggy.stores@axb');

  const pos = analyzeNarration('POS 416021XXXXXX1234 GOOGLE CLOUD', 'debit');
  assert.equal(pos.cardLast4, '1234');
  assert.equal(pos.merchant, 'GOOGLE CLOUD');

  assert.equal(analyzeNarration('ATM WDL 1234 MG ROAD', 'debit').kind, 'atm');
  assert.equal(analyzeNarration('ATM WDL 1234 MG ROAD', 'debit').ignoredReason, 'ATM cash withdrawal');
  assert.equal(analyzeNarration('NEFT CR-HDFC0000001-ACME PVT LTD-SALARY APR', 'credit').kind, 'salary');
  assert.equal(analyzeNarration('INT.PD:01-04-2025 TO 30-06-2025', 'credit').kind, 'interest');
  assert.equal(analyzeNarration('REFUND AMAZON SELLER', 'credit').kind, 'refund');
  assert.equal(analyzeNarration('GST ON MARKUP FEE', 'debit').kind, 'fee');
  const card = analyzeNarration('CC PAYMENT 4375XXXXXXXX1234 BILLDESK', 'debit');
  assert.equal(card.kind, 'transfer');
  assert.ok(card.ignoredReason);
  // A NEFT to a third party can pay a bill: it stays matchable.
  const neft = analyzeNarration('NEFT DR-ICIC0000001-IJSR PUBLICATIONS-N123456789012', 'debit');
  assert.equal(neft.kind, 'purchase');
  assert.equal(neft.ignoredReason, undefined);
});

// ---------------------------------------------------------------------------
// Checks and dedupe
// ---------------------------------------------------------------------------

const row = (overrides: Partial<ParsedTxn>): ParsedTxn => ({
  rowIndex: 0, date: '2025-04-01', narration: 'X', direction: 'debit', amount: 100, grounded: true, ...overrides,
});

test('checks: balance reconciliation, running breaks and newest-first statements', () => {
  const txns = [
    row({ date: '2025-04-01', direction: 'debit', amount: 100, balance: 900 }),
    row({ date: '2025-04-02', direction: 'credit', amount: 50, balance: 950 }),
    row({ date: '2025-04-03', direction: 'debit', amount: 25, balance: 925 }),
  ];
  const ok = computeChecks(txns, { kind: 'bank', openingBalance: 1000, closingBalance: 925 });
  assert.deepEqual(ok, { balanceReconciles: true, runningBalanceBreaks: 0, ungroundedRows: 0 });
  assert.equal(isStatementVerified(ok), true);

  assert.deepEqual(computeChecks([...txns].reverse(), { kind: 'bank', openingBalance: 1000, closingBalance: 925 }).runningBalanceBreaks, 0);

  const broken = computeChecks([txns[0], { ...txns[1], amount: 60 }, txns[2]], { kind: 'bank', openingBalance: 1000, closingBalance: 925 });
  assert.equal(broken.balanceReconciles, false);
  assert.equal(broken.runningBalanceBreaks, 1);
  assert.equal(isStatementVerified(broken), false);

  // Card statements: the balance is what is owed, so debits add to it.
  const card = computeChecks([row({ direction: 'debit', amount: 500 }), row({ direction: 'credit', amount: 200 })], { kind: 'credit_card', openingBalance: 1000, closingBalance: 1300 });
  assert.equal(card.balanceReconciles, true);
  assert.equal(computeChecks([row({ grounded: false })], { kind: 'bank' }).balanceReconciles, null);
  assert.equal(computeChecks([row({ grounded: false })], { kind: 'bank' }).ungroundedRows, 1);

  assert.deepEqual(balanceChain(txns, 'bank'), [true, true, true]);
  assert.deepEqual(balanceChain([txns[0], { ...txns[1], balance: 999 }, txns[2]], 'bank'), [false, false, false]);
});

test('dedupe keys: overlapping statements agree, identical rows are numbered', () => {
  const a = [row({ narration: 'NETFLIX', amount: 199 }), row({ narration: 'NETFLIX', amount: 199 }), row({ date: '2025-04-02', narration: 'UBER' })];
  const keysA = dedupeKeys('HDFC|XX1234', a);
  assert.equal(new Set(keysA).size, 3);
  assert.deepEqual(dedupeKeys('HDFC|XX1234', a.slice(0, 2)), keysA.slice(0, 2));
  assert.notDeepEqual(dedupeKeys('HDFC|XX9999', a), keysA);
});

test('chunk rows: amounts must appear in the page text', () => {
  const chunk: StatementChunkExtraction = {
    institution: 'HDFC Bank', accountMask: 'XX1234', kind: 'bank', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null,
    transactions: [
      { page: 1, date: '2025-04-01', narration: 'UPI SWIGGY', ref: null, debit: 412, credit: null, balance: 9588, originalAmount: null, originalCurrency: null },
      { page: 1, date: '2025-04-02', narration: 'POS GOOGLE', ref: null, debit: 999.99, credit: null, balance: null, originalAmount: 20, originalCurrency: 'usd' },
      { page: 1, date: 'yesterday', narration: 'BROKEN', ref: null, debit: 5, credit: null, balance: null, originalAmount: null, originalCurrency: null },
    ],
  };
  const { txns, problems } = chunkRows(chunk, new Map([[1, '01/04/2025 UPI SWIGGY 412.00 9,588.00\nTransaction ID T2504011234567890123456\n02/04/2025 POS GOOGLE 1,999.99']]));
  assert.equal(txns.length, 2);
  assert.equal(txns[0].grounded, true);
  assert.equal(txns[1].grounded, false);
  assert.equal(txns[1].originalCurrency, 'USD');
  assert.equal(problems.length, 2);
});

// ---------------------------------------------------------------------------
// Parser end to end (fake Brainer)
// ---------------------------------------------------------------------------

test('parser: HDFC CSV with metadata rows needs no AI and passes its checks', async () => {
  const { brainer, calls } = fakeBrainer({});
  const result = await new StatementParser(brainer).parse(parseInput(Buffer.from(HDFC_CSV), 'Acct_Statement.csv'));
  assert.equal(result.status, 'parsed');
  if (result.status !== 'parsed') return;
  assert.equal(calls.length, 0);
  assert.equal(result.method, 'csv_mapped');
  assert.equal(result.columnMapping?.headerRow, 3); // blank rows are dropped
  assert.equal(result.txns.length, 4);
  assert.deepEqual(result.txns.map(t => [t.date, t.direction, t.amount, t.balance]), [
    ['2025-04-01', 'debit', 412, 9588],
    ['2025-04-05', 'credit', 50000, 59588],
    ['2025-04-06', 'debit', 2033.05, 57554.95],
    ['2025-04-10', 'debit', 2000, 55554.95],
  ]);
  assert.equal(result.txns[2].narration, 'POS 416021XXXXXX1234 GOOGLE CLOUD INDIA PVT LTD');
  assert.equal(result.txns[0].ref, '0000509112345678');
  assert.equal(result.meta.institution, 'HDFC Bank');
  assert.equal(result.meta.accountMask, 'XX1234');
  assert.equal(result.meta.kind, 'bank');
  assert.equal(result.meta.openingBalance, 10000);
  assert.equal(result.meta.closingBalance, 55554.95);
  assert.equal(result.meta.periodFrom, '2025-04-01');
  assert.deepEqual(computeChecks(result.txns, result.meta), { balanceReconciles: true, runningBalanceBreaks: 0, ungroundedRows: 0 });
});

test('parser: XLSX with one amount column, Dr/Cr marker and serial dates', async () => {
  const { brainer } = fakeBrainer({});
  const result = await new StatementParser(brainer).parse(parseInput(kotakWorkbook(), 'kotak.xlsx'));
  assert.equal(result.status, 'parsed');
  if (result.status !== 'parsed') return;
  assert.equal(result.method, 'xlsx_mapped');
  assert.deepEqual(result.txns.map(t => [t.date, t.direction, t.amount, t.narration]), [
    ['2025-04-02', 'debit', 1500, 'NACH-STAR HEALTH INSURANCE'],
    ['2025-04-03', 'credit', 250, 'REFUND AMAZON SELLER'],
  ]);
  assert.equal(result.meta.institution, 'Kotak Mahindra Bank');
  assert.equal(result.meta.accountMask, 'XX9876');
  assert.equal(result.txns[0].ref, 'NACH123');
});

const ODD_CSV = 'When,What,Out,In\n01/04/2025,Coffee,120.00,\n02/04/2025,Refund,,40.00\n';

test('parser: unknown headers use a saved mapping, then decisions.low, then ask the user', async () => {
  const mapping: ColumnMapping = { sheet: 'Sheet1', headerRow: 0, date: 0, valueDate: null, narration: 1, ref: null, debit: 2, credit: 3, amount: null, drCr: null, balance: null };

  const saved = await new StatementParser(fakeBrainer({}).brainer).parse(parseInput(Buffer.from(ODD_CSV), 'odd.csv', { findSavedMapping: async () => mapping }));
  assert.equal(saved.status, 'parsed');

  const ai = fakeBrainer({
    'decisions.low': () => ({
      output: { decision: { isTransactionTable: true, date: 0, valueDate: null, narration: 1, ref: null, debit: 2, credit: 3, amount: null, drCr: null, balance: null }, text: null },
      model: 'cheap',
      usage,
    }),
  });
  const viaAi = await new StatementParser(ai.brainer).parse(parseInput(Buffer.from(ODD_CSV), 'odd.csv'));
  assert.equal(viaAi.status, 'parsed');
  if (viaAi.status !== 'parsed') return;
  assert.equal(viaAi.txns.length, 2);
  assert.equal(viaAi.usage.length, 1);
  const sent = (ai.calls[0].input as { messages: { content: string }[] }).messages[1].content;
  assert.ok(sent.includes('Coffee'));
  assert.ok(viaAi.headerFingerprint);

  const manual = await new StatementParser(fakeBrainer({}).brainer).parse(parseInput(Buffer.from(ODD_CSV), 'odd.csv'));
  assert.equal(manual.status, 'needs_mapping');
  if (manual.status !== 'needs_mapping') return;
  assert.deepEqual(manual.mappingPreview.rows[0], ['When', 'What', 'Out', 'In']);

  const userMapped = await new StatementParser(fakeBrainer({}).brainer).parse(parseInput(Buffer.from(ODD_CSV), 'odd.csv', { statement: { _id: 'st_1', filename: 'odd.csv', columnMapping: mapping } }));
  assert.equal(userMapped.status, 'parsed');
});

const PDF_TEXT = [
  'BT /F1 8 Tf 10 280 Td (HDFC Bank Statement of account XX1234 for April 2025) Tj',
  '0 -12 Td (01/04/2025 UPI-SWIGGY-509112345678 412.00 9,588.00) Tj',
  '0 -12 Td (06/04/2025 POS GOOGLE CLOUD 2,033.05 7,554.95) Tj ET',
].join(' ');

const pdfChunk = (googleAmount: number): StatementChunkExtraction => ({
  institution: 'HDFC Bank', accountMask: 'XX1234', kind: 'bank', periodFrom: '2025-04-01', periodTo: '2025-04-30', openingBalance: 10000, closingBalance: 7554.95,
  transactions: [
    { page: 1, date: '2025-04-01', narration: 'UPI-SWIGGY-509112345678', ref: null, debit: 412, credit: null, balance: 9588, originalAmount: null, originalCurrency: null },
    { page: 1, date: '2025-04-06', narration: 'POS GOOGLE CLOUD', ref: null, debit: googleAmount, credit: null, balance: 7554.95, originalAmount: null, originalCurrency: null },
  ],
});

test('parser: PDF text is read in chunks and an ungrounded chunk escalates once to text.high', async () => {
  const { brainer, calls } = fakeBrainer({
    'decisions.medium': () => ({ output: { decision: pdfChunk(2033.5), text: null }, model: 'haiku', usage }),
    'text.high': () => ({ output: { text: JSON.stringify(pdfChunk(2033.05)) }, model: 'sonnet', usage }),
  });
  const result = await new StatementParser(brainer).parse(parseInput(buildPdf(PDF_TEXT), 'statement.pdf'));
  assert.equal(result.status, 'parsed');
  if (result.status !== 'parsed') return;
  assert.deepEqual(calls.map(c => c.method), ['decisions.medium', 'text.high']);
  assert.equal(result.method, 'pdf_text_ai');
  assert.equal(result.pages, 1);
  assert.deepEqual(result.txns.map(t => [t.rowIndex, t.amount, t.grounded, t.page]), [[0, 412, true, 1], [1, 2033.05, true, 1]]);
  assert.equal(result.meta.accountMask, 'XX1234');
  assert.equal(result.meta.closingBalance, 7554.95);
  assert.deepEqual(result.usage.map(u => u.tier), ['primary', 'escalation']);
});

test('parser: PDF keeps the primary reading when no escalation route exists, and reports passwords', async () => {
  const { brainer } = fakeBrainer({ 'decisions.medium': () => ({ output: { decision: pdfChunk(2033.5), text: null }, model: 'haiku', usage }) });
  const result = await new StatementParser(brainer).parse(parseInput(buildPdf(PDF_TEXT), 'statement.pdf'));
  assert.equal(result.status, 'parsed');
  if (result.status === 'parsed') assert.deepEqual(result.txns.map(t => t.grounded), [true, false]);

  const locked = await new StatementParser(brainer).parse(parseInput(buildPdf(PDF_TEXT, 'PAN1234'), 'locked.pdf'));
  assert.equal(locked.status, 'needs_password');
  const unlocked = await new StatementParser(brainer).parse(parseInput(buildPdf(PDF_TEXT, 'PAN1234'), 'locked.pdf', { passwords: ['wrong', 'PAN1234'] }));
  assert.equal(unlocked.status, 'parsed');
});

test('parser: unsupported files and model outages', async () => {
  const { brainer } = fakeBrainer({});
  const bad = await new StatementParser(brainer).parse(parseInput(Buffer.from('hello'), 'notes.docx'));
  assert.equal(bad.status, 'error');
  await assert.rejects(new StatementParser(brainer).parse(parseInput(buildPdf(PDF_TEXT), 'statement.pdf')), (error: unknown) => error instanceof BrainerError && error.code === 'NO_ROUTE');
});


test('parser: HDFC and ICICI legacy XLS layouts reconcile in paise', async () => {
  const samples = [
    {
      bank: 'HDFC BANK',
      header: ['Date', 'Narration', 'Chq./Ref.No.', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'],
      row: ['01/04/25', 'UPI COFFEE', 'ABC1234', 12.25, '', 87.75],
    },
    {
      bank: 'ICICI BANK',
      header: ['Transaction Date', 'Transaction Remarks', 'Cheque Number', 'Withdrawal Amount', 'Deposit Amount', 'Balance'],
      row: ['01/04/25', 'UPI COFFEE', 'ABC1234', 12.25, '', 87.75],
    },
  ];
  for (const sample of samples) {
    const book = utils.book_new();
    utils.book_append_sheet(book, utils.aoa_to_sheet([
      [sample.bank], ['Account No. XX1234'],
      sample.header, sample.row,
    ]), 'Statement');
    const bytes = write(book, { type: 'buffer', bookType: 'biff8' }) as Buffer;
    const parsed = await new StatementParser(fakeBrainer({}).brainer).parse(parseInput(bytes, sample.bank + '.xls'));
    assert.equal(parsed.status, 'parsed', sample.bank);
    if (parsed.status !== 'parsed') return;
    assert.equal(parsed.txns[0].amount, 12.25);
    assert.equal(parsed.txns[0].balance, 87.75);
    assert.deepEqual(computeChecks(parsed.txns, { kind: 'bank', openingBalance: 100, closingBalance: 87.75 }),
      { balanceReconciles: true, runningBalanceBreaks: 0, ungroundedRows: 0 });
  }
});

test('parser: locked credit card PDF unlocks and passes grounded balance checks', async () => {
  const bytes = buildPdf([
    'BT /F1 10 Tf 10 250 Td (Credit Card Statement Opening Balance Rs 100.00) Tj',
    '0 -12 Td (2025-06-14 GOOGLE CLOUD 18.25) Tj',
    '0 -12 Td (Closing Balance 118.25) Tj ET',
  ].join(' '), 'secret');
  const output = {
    institution: 'HDFC Bank', accountMask: 'XX1234', kind: 'credit_card', periodFrom: '2025-06-14', periodTo: '2025-06-14',
    openingBalance: 100, closingBalance: 118.25, transactions: [{
      page: 1, date: '2025-06-14', narration: 'GOOGLE CLOUD', ref: null,
      debit: 18.25, credit: null, balance: 118.25, originalAmount: null, originalCurrency: null,
    }],
  };
  const ai = fakeBrainer({ 'decisions.medium': () => ({ output: { decision: output, text: null }, usage }) });
  const parser = new StatementParser(ai.brainer);
  assert.equal((await parser.parse(parseInput(bytes, 'card-statement.pdf'))).status, 'needs_password');
  const parsed = await parser.parse(parseInput(bytes, 'card-statement.pdf', { passwords: ['secret'] }));
  assert.equal(parsed.status, 'parsed');
  if (parsed.status !== 'parsed') return;
  assert.deepEqual(computeChecks(parsed.txns, parsed.meta), { balanceReconciles: true, runningBalanceBreaks: 0, ungroundedRows: 0 });
});
