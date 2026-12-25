import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  amountsInText, checkTotals, disagreements, groundForeign, normaliseRows, readingProblems, transactionLikeLines, type ChunkRead, type Row, type StatementMeta,
} from '../../src/statements/reader.js';

// Made-up rows in the layouts of real Indian card statements (HDFC, Axis, AMEX).
const HDFC = [
  '16/09/2026| 00:56 EMI RAZ*SAMPLE STORE Gurgaon + 115 C 3,540.00 l',
  '17/09/2026| 00:00 IGST-VPS1234-RATE 18.0 -27 (Ref#',
  'ST2626100830000) C 86.03 l',
  '24/10/2026| 10:00 PETRO SURCHARGE WAIVER + C 80.14 l',
].join('\n');
const AXIS = [
  '20/09/2026 - 18/10/2026 07/11/2026 18/10/202636,141.07 Dr 830.00 Dr',
  '25/09/2026 GST 16.57 Dr',
  '04/10/2026 NEFT PAYMENT RECEIVED 230,717.02 Cr',
  '14/10/2026 AUTO/BSNLLANDLI/628709907888/141026 UTILITIES 2,713.00 Dr',
].join('\n');
const AMEX = ['October 17 PayU*Sample Payments New Delhi 942.82', 'September 30 SAMPLE* SUB SAN FRANCISCO 20.00 2,001.48'].join('\n');

const row = (r: Partial<Row>): Row => ({ page: 1, date: '2026-10-01', narration: 'X', ref: null, direction: 'debit', amountPaise: 100, balancePaise: null, ...r });
const meta = (m: Partial<StatementMeta>): StatementMeta => ({
  institution: null, accountLast4: null, kind: 'credit_card', periodFrom: null, periodTo: null, openingPaise: null, closingPaise: null, ...m,
});

test('amounts are read from Indian, comma and HDFC "C" layouts', () => {
  const amounts = amountsInText(`${HDFC}\n${AXIS}\n${AMEX}`);
  for (const paise of [354000, 8603, 8014, 1657, 23071702, 271300, 94282, 200148, 3614107]) assert.ok(amounts.has(paise), String(paise));
});

test('transaction-like lines skip the statement period header', () => {
  assert.equal(transactionLikeLines(AXIS), 3);
  assert.equal(transactionLikeLines(AMEX), 2);
  // The wrapped HDFC row has its amount on the next line, so it is not counted: the count is a lower bound.
  assert.equal(transactionLikeLines(HDFC), 2);
});

test('rows without an amount are reported, never dropped silently', () => {
  const read: ChunkRead = {
    institution: 'HDFC Bank', accountLast4: '2222', kind: 'credit_card', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null,
    rows: [
      { page: 1, date: '2026-09-16', narration: 'EMI  STORE', ref: null, debit: 3540, credit: null, balance: null },
      { page: 1, date: '2026-09-17', narration: 'NO AMOUNT', ref: null, debit: null, credit: null, balance: null },
      { page: 1, date: '2026-10-24', narration: 'WAIVER', ref: null, debit: null, credit: 80.14, balance: null },
    ],
  };
  const { rows, problems } = normaliseRows(read, [1]);
  assert.deepEqual(rows.map((r) => [r.direction, r.amountPaise, r.narration]), [['debit', 354000, 'EMI STORE'], ['credit', 8014, 'WAIVER']]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /no amount/);
});

test('a made-up amount and a missed row are both caught', () => {
  const pages = new Map([[1, AXIS]]);
  const rows = [row({ amountPaise: 1657, date: '2026-09-25' }), row({ amountPaise: 99999, narration: 'INVENTED' })];
  const problems = readingProblems(rows, pages);
  assert.ok(problems.some((p) => /₹999\.99.*not printed/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => /3 lines.*only 2 rows/.test(p)), problems.join('\n'));
});

test('card totals: previous balance + charges − credits = total due', () => {
  const rows = [row({ amountPaise: 3614107 }), row({ direction: 'credit', amountPaise: 23071702 })];
  const ok = checkTotals(rows, meta({ openingPaise: 23071702, closingPaise: 3614107 }));
  assert.equal(ok.reconciled, true);
  assert.equal(ok.differencePaise, 0);
  const swapped = checkTotals([row({ amountPaise: 3614107 }), row({ amountPaise: 23071702 })], meta({ openingPaise: 23071702, closingPaise: 3614107 }));
  assert.equal(swapped.reconciled, false);
  assert.match(swapped.problems[0], /debit and credit swapped/);
});

test('a total due printed rounded to the rupee (HDFC) still reconciles; a real gap does not', () => {
  const rows = [row({ amountPaise: 7118603 }), row({ direction: 'credit', amountPaise: 53752214 })];
  assert.equal(checkTotals(rows, meta({ openingPaise: 53744157, closingPaise: 7110500 })).reconciled, true);
  assert.equal(checkTotals(rows, meta({ openingPaise: 53744157, closingPaise: 7110700 })).reconciled, false);
  assert.equal(checkTotals(rows, meta({ openingPaise: 53744157, closingPaise: 7110510 })).reconciled, false);
});

test('bank running balance flags the row where the chain breaks', () => {
  const rows = [
    row({ date: '2026-10-01', direction: 'credit', amountPaise: 10000, balancePaise: 110000 }),
    row({ date: '2026-10-02', amountPaise: 5000, balancePaise: 105000 }),
    row({ date: '2026-10-03', amountPaise: 5000, balancePaise: 90000 }),
  ];
  const totals = checkTotals(rows, meta({ kind: 'bank', openingPaise: 100000, closingPaise: 90000 }));
  assert.equal(totals.reconciled, false);
  assert.ok(totals.problems.some((p) => /balance/i.test(p)), totals.problems.join('\n'));
});

test('two readings that disagree name the row', () => {
  const a = [row({ amountPaise: 1657 }), row({ amountPaise: 271300 })];
  const b = [row({ amountPaise: 1657 })];
  const found = disagreements(a, b);
  assert.equal(found.length, 1);
  assert.match(found[0], /₹2,713\.00/);
});

test('a foreign amount is kept only when its currency is known and it is printed on the page (B9)', () => {
  const r = { page: 1, date: '2026-09-30', narration: 'SAMPLE SUB', ref: null, debit: 2001.48, credit: null, balance: null };
  const read = (foreignCurrency: string | null, foreignAmount: number | null): ChunkRead => ({
    institution: null, accountLast4: null, kind: 'credit_card', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, rows: [{ ...r, foreignCurrency, foreignAmount }],
  });
  const foreign = (currency: string | null, amount: number | null) => groundForeign(normaliseRows(read(currency, amount), [1]).rows, new Map([[1, AMEX]]))[0].foreignAmount;
  assert.deepEqual(foreign('usd', 20), { currency: 'USD', amountMinor: 2000, decimals: 2 });
  assert.equal(foreign('USD', 21), null, 'not printed');
  assert.equal(foreign('INR', 2001.48), null);
  assert.equal(foreign('dollars', 20), null);
  assert.equal(foreign(null, null), null);
});
