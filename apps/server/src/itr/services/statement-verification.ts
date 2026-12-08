import { randomUUID } from 'node:crypto';
import type { ItrRowVerification, ItrStatementVerification } from '@finobix/contracts';
import { minorUnits } from './money.js';
import {
  balanceDelta, cellText, computeChecks, parseStatementAmount, parseStatementDate,
  type ParsedTxn, type SheetRows, type StatementMeta,
} from './statement-parser.service.js';

type RowRead = NonNullable<ItrRowVerification['secondRead']>;
type Reading = Pick<ParsedTxn, 'date' | 'direction' | 'amount' | 'ref' | 'narration'>;
export type PrintedSummary = Pick<ItrStatementVerification['check1'], 'printedDebitTotalPaise' | 'printedCreditTotalPaise' | 'printedTransactionCount'>;

function asRow(row: Reading): RowRead {
  return { date: row.date, direction: row.direction, amountPaise: minorUnits(row.amount) };
}

function readKey(row: Reading) {
  return `${row.date}:${row.direction}:${minorUnits(row.amount)}`;
}

function identity(row: Reading) {
  const value = (row.ref || row.narration).toLowerCase().replace(/[^a-z0-9]/g, '');
  return value.length >= 4 ? value : '';
}

export function compareStatementReads(primary: Reading[], second: Reading[]) {
  const results: Pick<ItrRowVerification, 'check2' | 'secondRead'>[] = primary.map(() => ({ check2: 'missing_in_second' }));
  const used = new Set<number>();
  const matched = new Set<number>();
  function pairBy(primaryKey: (row: Reading) => string, accept: (row: Reading) => boolean) {
    const pools = new Map<string, { indices: number[]; next: number }>();
    second.forEach((row, index) => {
      const key = primaryKey(row);
      if (!key || used.has(index) || !accept(row)) return;
      const pool = pools.get(key) ?? { indices: [], next: 0 };
      pool.indices.push(index);
      pools.set(key, pool);
    });
    primary.forEach((row, index) => {
      if (matched.has(index) || !accept(row)) return;
      const pool = pools.get(primaryKey(row));
      const other = pool && pool.indices[pool.next++];
      if (other === undefined) return;
      matched.add(index);
      used.add(other);
      results[index] = readKey(row) === readKey(second[other])
        ? { check2: 'agree' } : { check2: 'differs', secondRead: asRow(second[other]) };
    });
  }
  pairBy(row => identity(row) + ':' + readKey(row), row => !!identity(row));
  pairBy(identity, row => !!identity(row));
  pairBy(readKey, () => true);
  // With no stable identity, pair only unique residual rows on the same date
  // and side. This distinguishes amount differences from absent repeated rows.
  const residualKey = (row: Reading) => row.date + ':' + row.direction;
  const primaryCounts = new Map<string, number>();
  const secondCounts = new Map<string, number>();
  primary.forEach((row, i) => { if (!matched.has(i)) primaryCounts.set(residualKey(row), (primaryCounts.get(residualKey(row)) ?? 0) + 1); });
  second.forEach((row, i) => { if (!used.has(i)) secondCounts.set(residualKey(row), (secondCounts.get(residualKey(row)) ?? 0) + 1); });
  pairBy(residualKey, row => primaryCounts.get(residualKey(row)) === 1 && secondCounts.get(residualKey(row)) === 1);
  return { rows: results, extraRows: second.flatMap((row, i) => used.has(i) ? [] : [{ id: `second_only:${i + 1}`, ...asRow(row) }]) };
}

const DEBIT = /^(?:(?:grand\s+)?total\s+(?:debits?|withdrawals?)|debits?\s+total|withdrawals?\s+total)$/i;
const CREDIT = /^(?:(?:grand\s+)?total\s+(?:credits?|deposits?)|credits?\s+total|deposits?\s+total)$/i;
const COUNT = /^(?:(?:no\.?\s+of|number\s+of|total)\s+(?:transactions?|txns?)|(?:transaction|txn)\s+count)$/i;
const DR_COUNT = /^(?:dr|debits?|withdrawals?)\s+count$/i;
const CR_COUNT = /^(?:cr|credits?|deposits?)\s+count$/i;

export function printedSummary(tables: unknown[][][]): PrintedSummary {
  const result: PrintedSummary = {};
  let drCount: number | undefined;
  let crCount: number | undefined;
  for (const rows of tables) for (let i = 0; i < rows.length; i++) {
    const cells = rows[i].map(cellText);
    const grid = cells.some(value => DR_COUNT.test(value) || CR_COUNT.test(value) || /^opening balance$/i.test(value)) &&
      cells.filter(value => value && !parseStatementAmount(value)).length >= 3;
    for (let j = 0; j < cells.length; j++) {
      const cell = cells[j];
      const inline = /^(.+?)\s*[:=]?\s+([+\d,(₹-][\d,.()\s]*(?:\s*(?:dr|cr))?)$/i.exec(cell);
      const label = (inline?.[1] ?? cell).replace(/[:=]\s*$/, '').trim();
      const debit = DEBIT.test(label) || (grid && /^debits?$/i.test(label));
      const credit = CREDIT.test(label) || (grid && /^credits?$/i.test(label));
      if (!debit && !credit && !COUNT.test(label) && !DR_COUNT.test(label) && !CR_COUNT.test(label)) continue;
      const value = parseStatementAmount(inline?.[2] ?? (grid ? rows[i + 1]?.[j] : cells[j + 1]))?.value;
      if (value === undefined) continue;
      if (debit) result.printedDebitTotalPaise = Math.abs(minorUnits(value));
      if (credit) result.printedCreditTotalPaise = Math.abs(minorUnits(value));
      if (Number.isSafeInteger(value) && value >= 0) {
        if (COUNT.test(label)) result.printedTransactionCount = value;
        if (DR_COUNT.test(label)) drCount = value;
        if (CR_COUNT.test(label)) crCount = value;
      }
    }
  }
  if (result.printedTransactionCount === undefined && drCount !== undefined && crCount !== undefined) result.printedTransactionCount = drCount + crCount;
  return result;
}

const alternateHeadings = {
  date: /^(?:(?:transaction|txn|tran|posting|post|booking)\s*)?(?:date|dt)$/,
  narration: /narration|particulars|description|merchant|remarks|details/,
  ref: /ref|cheque|chq|utr|instrument/,
  debit: /withdrawal|debit|^dr$|money out|paid out/,
  credit: /deposit|credit|^cr$|money in|paid in/,
  marker: /^(?:d\s*r\s*c\s*r|dr cr|cr dr|type|transaction type|txn type|debit credit|credit debit|dr cr indicator)$/,
  amount: /^(?:(?:txn|transaction|signed|net|inr)\s+)?(?:amount|amt)(?:\s+inr)?$/,
  balance: /balance|^bal$/,
};

export function alternateSpreadsheetRead(sheets: SheetRows[], preferredSheet: string, kind: StatementMeta['kind'], primaryHeader: number): ParsedTxn[] {
  const candidates = [...sheets].sort((a, b) => Number(a.name === preferredSheet) - Number(b.name === preferredSheet));
  for (const sheet of candidates) {
    const headerOptions = [...new Set([...(sheet.name === preferredSheet ? [primaryHeader] : []), ...sheet.rows.slice(0, 60).map((_, index) => index)])];
    for (const index of headerOptions) {
      const header = sheet.rows[index]?.map(cell => cellText(cell).toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim());
      if (!header) continue;
      const col = (role: keyof typeof alternateHeadings) => header.findIndex(label =>
        (role === 'marker' || !alternateHeadings.marker.test(label)) && alternateHeadings[role].test(label));
      const dateCol = col('date');
      const messageCol = col('narration');
      const debitCol = col('debit');
      const creditCol = col('credit');
      const amountCol = col('amount');
      const markerCol = col('marker');
      const balanceCol = col('balance');
      const refCol = col('ref');
      if (dateCol < 0 || messageCol < 0 || (debitCol < 0 && creditCol < 0 && amountCol < 0)) continue;
      const txns: ParsedTxn[] = [];
      for (let rowIndex = index + 1; rowIndex < sheet.rows.length; rowIndex++) {
        const row = sheet.rows[rowIndex];
        const date = parseStatementDate(row[dateCol]);
        if (!date) continue;
        const debit = parseStatementAmount(row[debitCol])?.value || 0;
        const credit = parseStatementAmount(row[creditCol])?.value || 0;
        const amount = parseStatementAmount(row[amountCol]);
        const balance = parseStatementAmount(row[balanceCol]);
        const priorBalance = parseStatementAmount(sheet.rows[rowIndex - 1]?.[balanceCol]);
        const marker = cellText(row[markerCol]).toLowerCase();
        const side = /^(?:cr|credit|c)$/.test(marker) ? 'cr' : /^(?:dr|debit|d)$/.test(marker) ? 'dr' : amount?.side;
        if ((debit && credit) || (!debit && !credit && !amount?.value)) continue;
        const amountAbs = Math.abs(debit || credit || amount!.value);
        let direction: ParsedTxn['direction'] | undefined = debit || side === 'dr' ? 'debit' : credit || side === 'cr' ? 'credit' : undefined;
        if (!direction && priorBalance && balance && Math.abs(minorUnits(balance.value) - minorUnits(priorBalance.value)) === minorUnits(amountAbs)) {
          const increased = balance.value > priorBalance.value;
          direction = increased === (kind === 'credit_card') ? 'debit' : 'credit';
        }
        direction ??= amount && amount.value < 0 ? 'debit' : kind === 'credit_card' ? 'debit' : 'credit';
        txns.push({ date, direction, amount: amountAbs, narration: cellText(row[messageCol]), ref: cellText(row[refCol]) || undefined,
          balance: balance?.value, rowIndex: txns.length, sheetRow: rowIndex, grounded: true });
      }
      if (txns.length) return txns;
    }
  }
  return [];
}

/** Structured PDF text preserves the x position of gaps using tabs. */
export function layoutStatementRead(pages: string[], kind: StatementMeta['kind'], opening?: number): ParsedTxn[] {
  let prior = opening;
  const result: ParsedTxn[] = [];
  for (const [i, page] of pages.entries()) {
    let columns: string[] = [];
    for (const line of page.split('\n')) {
      const cells = line.split(/\t+| {2,}/).map(value => value.trim()).filter(Boolean);
      if (cells.length >= 3 && /\bdate\b/i.test(line) && /\b(?:debit|credit|withdrawal|deposit|amount)\b/i.test(line)) {
        columns = cells.map(value => value.toLowerCase());
        continue;
      }
      const dateText = /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.][\da-z]{1,3}[-/.]\d{2,4})(?=\s)/i.exec(line.trim())?.[1];
      const date = parseStatementDate(dateText);
      if (!date) continue;
      const rest = line.trim().slice(dateText!.length);
      const explicit = /([₹\d][\d,]*\.\d{2})\s*(DR|CR)\b/i.exec(rest);
      const labelled = /\b(?:debit|withdrawal|credit|deposit)\s*[:=]?\s*[₹ ]*([\d,]+\.\d{2})/i.exec(rest);
      let amount = explicit && parseStatementAmount(explicit[1])?.value || labelled && parseStatementAmount(labelled[1])?.value || 0;
      let direction: ParsedTxn['direction'] | undefined = explicit
        ? (explicit[2].toLowerCase() === 'dr' ? 'debit' : 'credit')
        : labelled ? (/^(debit|withdrawal)/i.test(labelled[0]) ? 'debit' : 'credit') : undefined;
      const debit = columns.findIndex(col => /debit|withdrawal|^dr$/.test(col));
      const credit = columns.findIndex(col => /credit|deposit|^cr$/.test(col));
      const balanceCol = columns.findIndex(col => /balance|^bal$/.test(col));
      const amountCol = columns.findIndex(col => /amount|^amt$/.test(col));
      if (columns.length === cells.length) {
        const d = parseStatementAmount(cells[debit])?.value || 0;
        const c = parseStatementAmount(cells[credit])?.value || 0;
        const a = parseStatementAmount(cells[amountCol]);
        if (Boolean(d) !== Boolean(c)) { amount = d || c; direction = d ? 'debit' : 'credit'; }
        else if (!direction && a?.value && kind === 'credit_card' && debit < 0 && credit < 0) {
          amount = a.value;
          direction = a.value < 0 || a.side === 'cr' ? 'credit' : 'debit';
        }
      }
      const tail = /(?:^|\s)([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s*$/.exec(rest);
      const printedBalance = tail && parseStatementAmount(tail[2])?.value;
      if (!direction && tail && typeof printedBalance === 'number' && prior !== undefined) {
        const delta = minorUnits(printedBalance) - minorUnits(prior);
        const printedAmount = parseStatementAmount(tail[1])?.value;
        if (printedAmount && Math.abs(delta) === minorUnits(Math.abs(printedAmount))) {
          amount = printedAmount;
          direction = (delta > 0) === (kind === 'credit_card') ? 'debit' : 'credit';
        }
      }
      prior = typeof printedBalance === 'number' ? printedBalance : undefined;
      if (!direction && kind === 'credit_card') {
        const signed = /(?:^|\s)(-?[\d,]+\.\d{2})\s*$/.exec(rest);
        const value = signed && parseStatementAmount(signed[1])?.value;
        if (value) { amount = value; direction = value < 0 ? 'credit' : 'debit'; }
      }
      if (!amount || !direction) continue;
      const narration = cells.length > 1 ? cells[1] : rest.replace(explicit?.[0] ?? labelled?.[0] ?? tail?.[0] ?? /[\d,]+\.\d{2}\s*$/, '').trim();
      const balance = cells.length === columns.length ? parseStatementAmount(cells[balanceCol])?.value : typeof printedBalance === 'number' ? printedBalance : undefined;
      result.push({ date, amount: Math.abs(amount), direction, narration, balance, page: i + 1, rowIndex: result.length, grounded: true });
    }
  }
  return result;
}

export const rowChecksPassed = (row?: ItrRowVerification) => !!row &&
  (row.check1 === 'pass' || !!row.acceptedChecks?.includes('check1')) &&
  (row.check2 === 'agree' || !!row.acceptedChecks?.includes('check2'));

export function verificationStatus(verification: ItrStatementVerification, rows: (ItrRowVerification | undefined)[]) {
  const accepted = new Set(verification.acceptedIssues);
  return verification.check1.issues.every(issue => accepted.has(issue))
    && verification.check2.extraRows.every(row => accepted.has(row.id))
    && rows.length > 0 && rows.every(rowChecksPassed) ? 'verified' : 'needs_review';
}

export function verifyStatement(primary: ParsedTxn[], second: Reading[], meta: StatementMeta, summary: PrintedSummary,
  method: ItrStatementVerification['check2']['method']) {
  const baseline = computeChecks(primary, meta);
  const issues: string[] = [];
  const math = primary.map(row => row.grounded ? 'n/a' as const : 'fail' as const) as ItrRowVerification['check1'][];
  const reversed = primary.length > 1 && primary[0].date > primary.at(-1)!.date;
  const indices = primary.map((_, i) => i);
  if (reversed) indices.reverse();
  let previous = meta.openingBalance === undefined ? undefined : minorUnits(meta.openingBalance);
  let previousIndex: number | undefined;
  for (const i of indices) {
    const row = primary[i];
    if (row.balance === undefined) continue;
    const balance = minorUnits(row.balance);
    if (previous !== undefined) {
      const pass = Math.abs(previous + minorUnits(balanceDelta(meta.kind, row)) - balance) <= 50;
      if (math[i] !== 'fail') math[i] = pass ? 'pass' : 'fail';
      if (pass && previousIndex !== undefined && math[previousIndex] === 'n/a') math[previousIndex] = 'pass';
    }
    previous = balance;
    previousIndex = i;
  }
  if (baseline.balanceReconciles === false) issues.push('opening_closing_balance');
  const debit = primary.reduce((sum, row) => sum + (row.direction === 'debit' ? minorUnits(row.amount) : 0), 0);
  const credit = primary.reduce((sum, row) => sum + (row.direction === 'credit' ? minorUnits(row.amount) : 0), 0);
  if (summary.printedDebitTotalPaise !== undefined && summary.printedDebitTotalPaise !== debit) issues.push('printed_debit_total');
  if (summary.printedCreditTotalPaise !== undefined && summary.printedCreditTotalPaise !== credit) issues.push('printed_credit_total');
  if (summary.printedTransactionCount !== undefined && summary.printedTransactionCount !== primary.length) issues.push('printed_transaction_count');
  const printedEvidence = Object.values(summary).some(value => value !== undefined);
  const hasEvidence = baseline.balanceReconciles !== null || math.some(result => result === 'pass') || printedEvidence;
  if (!hasEvidence && !math.some(result => result === 'fail')) issues.push('check1_unavailable');
  const diff = compareStatementReads(primary, second);
  const rows = diff.rows.map((row, i): ItrRowVerification => ({
    ...row, check1: math[i] === 'n/a' && (baseline.balanceReconciles === true || (printedEvidence && !issues.length)) ? 'pass' : math[i],
    corroboration: 'none',
  }));
  const differences = rows.filter(row => row.check2 !== 'agree').length + diff.extraRows.length;
  const verification: ItrStatementVerification = {
    status: 'needs_review', revision: randomUUID(),
    check1: { ...summary, issues, result: issues.some(issue => issue !== 'check1_unavailable') || math.includes('fail')
      ? 'fail' : hasEvidence ? 'pass' : 'n/a' },
    check2: { result: !second.length ? 'unavailable' : differences ? 'differs' : 'agree', method, differences, extraRows: diff.extraRows },
    acceptedIssues: [],
  };
  verification.status = verificationStatus(verification, rows);
  return { verification, rows, baseline };
}
