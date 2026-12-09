import { createHash, randomUUID } from 'node:crypto';
import { extractText, getDocumentProxy } from 'unpdf';
import { read, utils, type WorkBook } from 'xlsx';
import { BrainerError } from '../../brainer/index.js';
import { ItrVisionUnavailable, localOcr, type ItrAi } from './ai.service.js';
import type { ModelUsage } from '../extraction.types.js';
import {
  columnMappingSchema,
  statementChunkSchema,
  type BankStatement,
  type ColumnMapping,
  type StatementChunkExtraction,
  type StatementKind,
  type StatementParseMethod,
  type StatementTxn,
  type TxnKind,
} from '../statement.types.js';
import {
  COLUMN_MAPPING_JSON_SCHEMA,
  COLUMN_MAPPING_SCHEMA_NAME,
  STATEMENT_CHUNK_JSON_SCHEMA,
  STATEMENT_CHUNK_SCHEMA_NAME,
  aiColumnMappingSchema,
  buildColumnMappingMessages,
  buildStatementChunkEscalationMessages,
  buildStatementChunkMessages,
  buildStatementVisionMessages,
} from '../prompts/statement.js';
import { MIN_TEXT_CHARS_PER_PAGE, extractDocumentText, fileExtension, openWithPasswords, renderPdfPage } from './document.service.js';
import { parseJsonLoose, usageEntry } from './expense-extractor.service.js';
import { alternateSpreadsheetRead, layoutStatementRead, printedSummary, type PrintedSummary } from './statement-verification.js';
import { minorUnits, minorUnitsIfSafe } from './money.js';
import { amountsInText, normalizeIsoDate, roundMoney, toIsoDate } from './expense-validation.js';

export const PDF_CHUNK_PAGES = 3;
export const VISION_CHUNK_PAGES = 2;
export const MAX_VISION_PAGES = 12;
export const CHUNK_CONCURRENCY = 3;
export const CHUNK_MAX_TOKENS = 8000;
export const BALANCE_TOLERANCE = 1;
const ROW_BALANCE_TOLERANCE = 0.5;
const MAX_HEADER_SCAN_ROWS = 60;
const PREVIEW_ROWS = 40;
const PREVIEW_COLS = 20;
const PREVIEW_CELL_CHARS = 60;

// ---------------------------------------------------------------------------
// Formats
// ---------------------------------------------------------------------------

export type StatementFormat = 'pdf' | 'xlsx' | 'xls' | 'csv';

export const STATEMENT_MIME: Record<StatementFormat, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
};

/** Sniff the upload. `.xls` exports that are really HTML or TSV (SBI and others) stay 'xls': SheetJS reads both. */
export function detectStatementFormat(bytes: Buffer, filename: string): StatementFormat | undefined {
  const ext = fileExtension(filename);
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && (ext === 'xlsx' || bytes.includes('xl/workbook.xml'))) return 'xlsx';
  if (bytes.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) return 'xls';
  if (ext === 'xls' || ext === 'xlsx') return 'xls';
  if (ext === 'csv' || ext === 'tsv' || ext === 'txt') return 'csv';
  return undefined;
}

// ---------------------------------------------------------------------------
// Cell values
// ---------------------------------------------------------------------------

export function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).replace(/\s+/g, ' ').trim();
}

/** "1,23,456.00", "(500.00)", "₹ 99", "1,234.00 Cr", "-12" → value (+ Dr/Cr suffix when printed). */
export function parseStatementAmount(value: unknown): { value: number; side?: 'dr' | 'cr' } | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? { value } : undefined;
  let text = cellText(value);
  if (!text || /^[-–—]+$/.test(text)) return undefined;
  let side: 'dr' | 'cr' | undefined;
  const suffix = /(?<=[\d\s])(dr|cr)\.?$/i.exec(text);
  if (suffix) {
    side = suffix[1].toLowerCase() as 'dr' | 'cr';
    text = text.slice(0, suffix.index).trim();
  }
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  text = text.replace(/(?:₹|rs\.?|inr)/gi, '').replace(/[\s,]/g, '');
  if (text.startsWith('-') || text.endsWith('-')) {
    negative = !negative;
    text = text.replace(/^-|-$/g, '');
  }
  text = text.replace(/^\+/, '');
  if (!/^\d+(?:\.\d+)?$/.test(text)) return undefined;
  const parsed = Number(text);
  return { value: negative ? -parsed : parsed, ...(side ? { side } : {}) };
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);

function fullYear(raw: string) {
  return raw.length === 2 ? 2000 + Number(raw) : Number(raw);
}

/** Day-first statement dates: Excel serials, yyyy-mm-dd, dd/mm/yy(yy), dd-MMM-yy(yy), "MMM dd, yyyy". */
export function parseStatementDate(value: unknown): string | undefined {
  if (typeof value === 'number') {
    if (value < 20000 || value > 80000) return undefined;
    return new Date(EXCEL_EPOCH + Math.floor(value) * 86_400_000).toISOString().slice(0, 10);
  }
  const text = cellText(value);
  if (!text) return undefined;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(text);
  if (m) return toIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(text);
  if (m) return toIsoDate(fullYear(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{1,2})(?:st|nd|rd|th)?[\s\-/.]*([a-z]{3,9})\.?[\s\-/.,']*(\d{4}|\d{2})(?!\d)/i.exec(text);
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) return toIsoDate(fullYear(m[3]), MONTHS[m[2].slice(0, 3).toLowerCase()], Number(m[1]));
  m = /^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?!\d)/i.exec(text);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) return toIsoDate(Number(m[3]), MONTHS[m[1].slice(0, 3).toLowerCase()], Number(m[2]));
  return undefined;
}

// ---------------------------------------------------------------------------
// Header detection and column mapping
// ---------------------------------------------------------------------------

export type ColumnRole = 'date' | 'valueDate' | 'narration' | 'ref' | 'debit' | 'credit' | 'amount' | 'drCr' | 'balance';

/** Checked in order: the first role whose pattern matches a header cell claims it. */
const ROLE_PATTERNS: [ColumnRole, RegExp][] = [
  ['valueDate', /value\s*(date|dt)/],
  ['drCr', /^(dr\s*\/?\s*cr|cr\s*\/?\s*dr|debit\s*\/\s*credit|credit\s*\/\s*debit|type|txn type|transaction type|dr cr indicator)$/],
  ['balance', /balance|^bal$/],
  ['debit', /withdrawal|debit|^dr$|paid out|money out/],
  ['credit', /deposit|credit|^cr$|paid in|money in/],
  ['date', /date|^dt$|txn dt|tran dt/],
  ['narration', /narration|description|particulars|details|remarks|transaction info|^merchant/],
  ['ref', /\bref\b|reference|chq|cheque|utr|instrument/],
  ['amount', /amount|amt/],
];

function normalizeHeader(cell: string): string {
  return cell.toLowerCase().replace(/\((?:inr|rs\.?|₹|in rs\.?)\)/g, '').replace(/[.:#_]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function detectColumns(row: string[]): { roles: Partial<Record<ColumnRole, number>>; score: number; valid: boolean } {
  const roles: Partial<Record<ColumnRole, number>> = {};
  row.forEach((raw, index) => {
    const cell = normalizeHeader(raw);
    if (!cell || cell.length > 40) return;
    for (const [role, pattern] of ROLE_PATTERNS) {
      if (!pattern.test(cell)) continue;
      if (roles[role] === undefined) roles[role] = index;
      return;
    }
  });
  const valid = roles.date !== undefined && roles.narration !== undefined
    && (roles.debit !== undefined || roles.credit !== undefined || roles.amount !== undefined);
  return { roles, score: Object.keys(roles).length, valid };
}

export function headerFingerprint(header: string[]): string {
  return createHash('sha256').update(header.map(normalizeHeader).join('|')).digest('hex').slice(0, 32);
}

export function rolesToMapping(sheet: string, headerRow: number, roles: Partial<Record<ColumnRole, number>>): ColumnMapping {
  const pick = (role: ColumnRole) => roles[role] ?? null;
  return {
    sheet,
    headerRow,
    date: roles.date ?? 0,
    valueDate: pick('valueDate'),
    narration: roles.narration ?? 0,
    ref: pick('ref'),
    debit: pick('debit'),
    credit: pick('credit'),
    amount: roles.debit !== undefined || roles.credit !== undefined ? null : pick('amount'),
    drCr: pick('drCr'),
    balance: pick('balance'),
  };
}

export type SheetRows = { name: string; rows: unknown[][] };

/** Best header row across sheets (at least two recognised columns): valid keyword mappings first, then the highest score. */
export function findHeader(sheets: SheetRows[]): { sheet: SheetRows; headerRow: number; roles: Partial<Record<ColumnRole, number>>; valid: boolean } | undefined {
  let best: { sheet: SheetRows; headerRow: number; roles: Partial<Record<ColumnRole, number>>; valid: boolean; score: number } | undefined;
  for (const sheet of sheets) {
    const limit = Math.min(sheet.rows.length, MAX_HEADER_SCAN_ROWS);
    for (let r = 0; r < limit; r++) {
      const detected = detectColumns(sheet.rows[r].map(cellText));
      if (detected.score < 2) continue;
      const better = !best
        || (detected.valid && !best.valid)
        || (detected.valid === best.valid && detected.score > best.score);
      if (better) best = { sheet, headerRow: r, ...detected };
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Parsed rows
// ---------------------------------------------------------------------------

export type ParsedTxn = {
  rowIndex: number;
  page?: number;
  sheetRow?: number;
  date: string;
  valueDate?: string;
  narration: string;
  ref?: string;
  direction: 'debit' | 'credit';
  amount: number;
  originalAmount?: number;
  originalCurrency?: string;
  balance?: number;
  grounded: boolean;
};

const SUMMARY_ROW = /opening\s*bal|closing\s*bal|balance\s*(b\/f|c\/f|brought|carried)|brought\s*forward|carried\s*forward|^total\b|statement\s*summary/i;

function sideFromMarker(text: string): 'dr' | 'cr' | undefined {
  const value = text.trim().toLowerCase();
  if (/^(d|dr|debit|withdrawal)\.?$/.test(value)) return 'dr';
  if (/^(c|cr|credit|deposit)\.?$/.test(value)) return 'cr';
  return undefined;
}

function cleanRef(value: unknown): string | undefined {
  const text = cellText(value);
  return text && !/^[-–—0]+$/.test(text) ? text : undefined;
}

/** Turn sheet rows into transactions with a mapping. Rows without a date but with text continue the previous narration. */
export function rowsFromMapping(rows: unknown[][], mapping: ColumnMapping, kind: StatementKind): ParsedTxn[] {
  const txns: ParsedTxn[] = [];
  for (let r = mapping.headerRow + 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const narration = cellText(row[mapping.narration]);
    const date = parseStatementDate(row[mapping.date]);

    let debit: number | undefined;
    let credit: number | undefined;
    if (mapping.debit !== null || mapping.credit !== null) {
      const d = mapping.debit !== null ? parseStatementAmount(row[mapping.debit]) : undefined;
      const c = mapping.credit !== null ? parseStatementAmount(row[mapping.credit]) : undefined;
      if (d && Math.abs(d.value) > 0) debit = Math.abs(d.value);
      else if (c && Math.abs(c.value) > 0) credit = Math.abs(c.value);
    } else if (mapping.amount !== null) {
      const a = parseStatementAmount(row[mapping.amount]);
      if (a && Math.abs(a.value) > 0) {
        const side = (mapping.drCr !== null ? sideFromMarker(cellText(row[mapping.drCr])) : undefined) ?? a.side
          ?? (kind === 'credit_card' ? (a.value < 0 ? 'cr' : 'dr') : (a.value < 0 ? 'dr' : 'cr'));
        if (side === 'dr') debit = Math.abs(a.value);
        else credit = Math.abs(a.value);
      }
    }

    if (!date) {
      // A wrapped narration line: only the narration cell has text.
      const previous = txns.at(-1);
      const onlyNarration = row.every((cell, c) => c === mapping.narration || !cellText(cell));
      if (previous && narration && onlyNarration && !SUMMARY_ROW.test(narration)) {
        previous.narration = `${previous.narration} ${narration}`.trim();
      }
      continue;
    }
    if (debit === undefined && credit === undefined) continue;
    if (SUMMARY_ROW.test(narration)) continue;

    const balanceCell = mapping.balance !== null ? parseStatementAmount(row[mapping.balance]) : undefined;
    const balance = balanceCell
      ? (balanceCell.side === 'dr' && kind !== 'credit_card' ? -Math.abs(balanceCell.value) : balanceCell.value)
      : undefined;
    const valueDate = mapping.valueDate !== null ? parseStatementDate(row[mapping.valueDate]) : undefined;
    const ref = mapping.ref !== null ? cleanRef(row[mapping.ref]) : undefined;

    txns.push({
      rowIndex: txns.length,
      sheetRow: r,
      date,
      ...(valueDate ? { valueDate } : {}),
      narration,
      ...(ref ? { ref } : {}),
      direction: debit !== undefined ? 'debit' : 'credit',
      amount: roundMoney(debit ?? credit ?? 0),
      ...(balance !== undefined ? { balance: roundMoney(balance) } : {}),
      grounded: true,
    });
  }
  return txns;
}

// ---------------------------------------------------------------------------
// Statement metadata
// ---------------------------------------------------------------------------

const INSTITUTIONS: [RegExp, string][] = [
  [/hdfc\s*bank|\bhdfc\b/i, 'HDFC Bank'],
  [/icici\s*bank|\bicici\b/i, 'ICICI Bank'],
  [/state\s*bank\s*of\s*india|\bsbi\b/i, 'State Bank of India'],
  [/axis\s*bank|\baxis\b/i, 'Axis Bank'],
  [/kotak/i, 'Kotak Mahindra Bank'],
  [/yes\s*bank/i, 'Yes Bank'],
  [/indusind/i, 'IndusInd Bank'],
  [/idfc\s*first|\bidfc\b/i, 'IDFC FIRST Bank'],
  [/bank\s*of\s*baroda|\bbob\b/i, 'Bank of Baroda'],
  [/punjab\s*national|\bpnb\b/i, 'Punjab National Bank'],
  [/canara/i, 'Canara Bank'],
  [/union\s*bank/i, 'Union Bank of India'],
  [/federal\s*bank/i, 'Federal Bank'],
  [/\brbl\b/i, 'RBL Bank'],
  [/au\s*small\s*finance/i, 'AU Small Finance Bank'],
  [/standard\s*chartered/i, 'Standard Chartered'],
  [/\bhsbc\b/i, 'HSBC'],
  [/american\s*express|\bamex\b/i, 'American Express'],
  [/onecard/i, 'OneCard'],
  [/paytm\s*payments\s*bank/i, 'Paytm Payments Bank'],
  [/airtel\s*payments\s*bank/i, 'Airtel Payments Bank'],
];

export type StatementMeta = {
  institution?: string;
  accountMask?: string;
  kind: StatementKind;
  periodFrom?: string;
  periodTo?: string;
  openingBalance?: number;
  closingBalance?: number;
};

export function detectInstitution(text: string): string | undefined {
  return INSTITUTIONS.find(([pattern]) => pattern.test(text))?.[1];
}

export function detectAccountMask(text: string): string | undefined {
  const m = /(?:a\/c|account|acct|card)\s*(?:no|number|num)?\.?\s*:?\s*([x*\d][x*\d\s-]{3,})/i.exec(text);
  const digits = m?.[1].replace(/[^\d]/g, '');
  return digits && digits.length >= 4 ? `XX${digits.slice(-4)}` : undefined;
}

export function detectKind(text: string): StatementKind {
  if (/credit\s*card|card\s*statement|card\s*no|card\s*number/i.test(text)) return 'credit_card';
  if (/upi\s*statement|phonepe|google\s*pay|gpay/i.test(text)) return 'upi';
  if (/wallet/i.test(text)) return 'wallet';
  if (/account|a\/c|savings|current|bank/i.test(text)) return 'bank';
  return 'unknown';
}

/** Find a labelled number ("Opening Balance: 1,234.00", or the value under the label in a summary table). */
function labelledAmount(rows: unknown[][], label: RegExp, headerRow: number): number | undefined {
  for (let r = 0; r < rows.length; r++) {
    if (r === headerRow) continue;
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      const text = cellText(row[c]);
      if (!label.test(text)) continue;
      const inline = /[:\s]([-(]?[\d,]+\.\d{2}\)?(?:\s*(?:dr|cr))?)\s*$/i.exec(text);
      const fromInline = inline ? parseStatementAmount(inline[1]) : undefined;
      if (fromInline) return fromInline.value;
      for (let k = c + 1; k < row.length; k++) {
        const right = parseStatementAmount(row[k]);
        if (right) return right.value;
      }
      const below = parseStatementAmount(rows[r + 1]?.[c]);
      if (below) return below.value;
    }
  }
  return undefined;
}

function printedPeriod(text: string) {
  const date = '(\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{2,4}|\\d{1,2}[- ]?[a-z]{3}[- ]?\\d{2,4})';
  const match = new RegExp('(?:statement\\s+(?:period|from)|period\\s+from|date\\s+range)\\s*[:=]?\\s*(?:from\\s*[:=]?\\s*)?' + date +
    '\\s*(?:to|through|until|–|—)\\s*[:=]?\\s*' + date, 'i').exec(text);
  const periodFrom = parseStatementDate(match?.[1]);
  const periodTo = parseStatementDate(match?.[2]);
  return periodFrom && periodTo && periodFrom <= periodTo ? { periodFrom, periodTo } : {};
}

export function sheetMeta(rows: unknown[][], filename: string, headerRow: number): StatementMeta {
  const top = rows.slice(0, Math.max(headerRow, 0)).map(row => row.map(cellText).join(' ')).join('\n');
  const text = `${filename}\n${top}`;
  const institution = detectInstitution(text);
  const accountMask = detectAccountMask(top);
  const opening = labelledAmount(rows, /opening\s*bal/i, headerRow);
  const closing = labelledAmount(rows, /closing\s*bal/i, headerRow);
  return {
    ...(institution ? { institution } : {}),
    ...(accountMask ? { accountMask } : {}),
    kind: detectKind(text), ...printedPeriod(top),
    ...(opening !== undefined ? { openingBalance: opening } : {}),
    ...(closing !== undefined ? { closingBalance: closing } : {}),
  };
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

type CheckTxn = Pick<ParsedTxn, 'date' | 'direction' | 'amount' | 'balance' | 'grounded'>;

/** Balance effect of a row: banks add credits, cards (balance = amount owed) add debits. */
export function balanceDelta(kind: StatementKind, txn: Pick<ParsedTxn, 'direction' | 'amount'>): number {
  const positive = kind === 'credit_card' ? txn.direction === 'debit' : txn.direction === 'credit';
  return positive ? txn.amount : -txn.amount;
}

/** Statements printed newest-first are walked oldest-first. */
function chronological<T extends { date: string }>(txns: T[]): { list: T[] } {
  const reversed = txns.length > 1 && txns[0].date > txns[txns.length - 1].date;
  return { list: reversed ? [...txns].reverse() : txns };
}

/** Per row (in input order): does the printed balance follow from the previous row (or the opening balance)? */
export function balanceChain(txns: CheckTxn[], kind: StatementKind, openingBalance?: number): boolean[] {
  const { list } = chronological(txns.map((txn, index) => ({ ...txn, index })));
  const ok = new Array<boolean>(txns.length).fill(false);
  let previous: number | undefined = openingBalance;
  for (const txn of list) {
    if (txn.balance === undefined) {
      previous = undefined;
      continue;
    }
    ok[txn.index] = previous !== undefined && Math.abs(minorUnits(previous) + minorUnits(balanceDelta(kind, txn)) - minorUnits(txn.balance)) <= minorUnits(ROW_BALANCE_TOLERANCE);
    previous = txn.balance;
  }
  // The first row in a chain without an opening balance is confirmed by the next row continuing from it.
  for (let i = 0; i < list.length - 1; i++) {
    if (!ok[list[i].index] && list[i].balance !== undefined && ok[list[i + 1].index]) ok[list[i].index] = true;
  }
  return ok;
}

export function computeChecks(txns: CheckTxn[], meta: Pick<StatementMeta, 'kind' | 'openingBalance' | 'closingBalance'>): NonNullable<BankStatement['checks']> {
  const { list } = chronological(txns);
  let breaks = 0;
  let previous = meta.openingBalance;
  for (const txn of list) {
    if (txn.balance === undefined) continue;
    if (previous !== undefined && Math.abs(minorUnits(previous) + minorUnits(balanceDelta(meta.kind, txn)) - minorUnits(txn.balance)) > minorUnits(ROW_BALANCE_TOLERANCE)) breaks++;
    previous = txn.balance;
  }
  let balanceReconciles: boolean | null = null;
  if (meta.openingBalance !== undefined && meta.closingBalance !== undefined) {
    const net = txns.reduce((sum, txn) => sum + minorUnits(balanceDelta(meta.kind, txn)), 0);
    balanceReconciles = Math.abs(minorUnits(meta.openingBalance) + net - minorUnits(meta.closingBalance)) <= minorUnits(BALANCE_TOLERANCE);
  }
  return { balanceReconciles, runningBalanceBreaks: breaks, ungroundedRows: txns.filter(txn => !txn.grounded).length };
}

/** A statement whose checks failed may still be matched, but never auto-matched. */
export function isStatementVerified(checks: BankStatement['checks']): boolean {
  return !!checks && checks.balanceReconciles !== false && checks.runningBalanceBreaks === 0;
}

// ---------------------------------------------------------------------------
// Narration cleanup
// ---------------------------------------------------------------------------

export type NarrationInfo = Pick<StatementTxn, 'merchant' | 'ref' | 'upiVpa' | 'cardLast4' | 'kind'> & { ignoredReason?: string };

const NOISE_SEGMENT = /^(upi|pos|ecom|neft|imps|rtgs|ach|nach|mmt|dr|cr|p2m|p2a|collect|pay|payment|payment from phone|sent using.*|na|ref|ok|bank|ib|mob|inb|billpay|vps|vin|ref no)$/i;
const IGNORE: Partial<Record<TxnKind, string>> = {
  transfer: 'Own account transfer or card bill payment',
  salary: 'Salary credit',
  atm: 'ATM cash withdrawal',
};

function firstMeaningfulSegment(segments: string[]): string | undefined {
  return segments
    .map(s => s.trim())
    .find(s => s.length >= 3 && /[a-z]/i.test(s) && !s.includes('@') && !NOISE_SEGMENT.test(s) && !/^[a-z]{4}0[a-z0-9]{6}$/i.test(s));
}

function tidyMerchant(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const cleaned = value
    .replace(/\b(?:x{2,}|\*{2,})\d{2,4}\b/gi, ' ')
    .replace(/\b\d{5,}\b/g, ' ')
    .replace(/[^a-z0-9&.' ]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
  return cleaned.length >= 2 ? cleaned.split(' ').slice(0, 5).join(' ') : undefined;
}

export function analyzeNarration(narration: string, direction: 'debit' | 'credit'): NarrationInfo {
  const text = narration.replace(/\s+/g, ' ').trim();
  const info: NarrationInfo = { kind: direction === 'debit' ? 'purchase' : 'other' };

  const vpa = /([a-z0-9._]{2,}@[a-z][a-z0-9]{1,})\b/i.exec(text)?.[1];
  if (vpa) info.upiVpa = vpa.toLowerCase();
  const card = /(?:x{2,}|\*{2,})(\d{4})\b/i.exec(text) ?? /\b\d{4,6}[x*]{2,}(\d{4})\b/i.exec(text);
  if (card) info.cardLast4 = card[1];
  const ref = /\b(\d{12})\b/.exec(text)?.[1] ?? /\b([A-Z]{4}[RHN]?\d{9,})\b/.exec(text)?.[1] ?? /\b(\d{9,})\b/.exec(text)?.[1];
  if (ref) info.ref = ref;

  const upper = text.toUpperCase();
  if (/^UPI[/\-: ]/i.test(text) || /\bUPI\b/i.test(text)) {
    info.merchant = tidyMerchant(firstMeaningfulSegment(text.split(/[/\-:]/).slice(1)) ?? vpa?.split('@')[0]);
  } else if (/\b(POS|ECOM|PCD|VPS|VIN)\b/.test(upper) || card) {
    info.merchant = tidyMerchant(text.replace(/\b(POS|ECOM|PCD|VPS|VIN)\b/gi, ' ').replace(/\b\d{4,6}[x*]{2,}\d{4}\b/gi, ' ').replace(/\d{2}[/-]\d{2}[/-]\d{2,4}/g, ' '));
  } else if (/\b(NEFT|IMPS|RTGS|ACH|NACH|MMT)\b/.test(upper)) {
    info.merchant = tidyMerchant(firstMeaningfulSegment(text.split(/[/\-:]/)));
  } else {
    info.merchant = tidyMerchant(text);
  }

  if (/\b(ATM|NWD|ATW|CWDR)\b|CASH\s*WITHDRAWAL/.test(upper) && direction === 'debit') info.kind = 'atm';
  else if (/\bSAL(ARY)?\b/.test(upper) && direction === 'credit') info.kind = 'salary';
  else if (/\bINT(EREST)?\.?\s*(PD|PAID|CR|CREDIT)\b|\bSB\s*INT\b|INTEREST/.test(upper) && direction === 'credit') info.kind = 'interest';
  else if (/REFUND|REVERSAL|\bREV\b|\bRVSL\b|CHARGEBACK|CASHBACK/.test(upper) && direction === 'credit') info.kind = 'refund';
  else if (/MARKUP|\bDCC\b|CROSS\s*CURRENCY|FOREX|FX\s*FEE|GST\s*ON/.test(upper) && direction === 'debit') info.kind = 'fee';
  else if (/\b(TDS|CBDT|CHALLAN)\b|INCOME\s*TAX|ADVANCE\s*TAX/.test(upper)) info.kind = 'tax';
  else if (/\b(EMI|LOAN)\b/.test(upper) && direction === 'debit') info.kind = 'emi';
  else if (
    /\bSELF\b|OWN\s*A\/?C|OWN\s*ACCOUNT|SWEEP|FIXED\s*DEPOSIT|\bFD\b|\bRD\s*INST/.test(upper)
    || (direction === 'debit' && /CREDIT\s*CARD|\bCC\s*(PAYMENT|PMT|BILL)|CARD\s*BILL|\bCRED\b/.test(upper))
    || (direction === 'credit' && /PAYMENT\s*RECEIVED|THANK\s*YOU|BBPS\s*PAYMENT|AUTOPAY\s*PAYMENT/.test(upper))
  ) info.kind = 'transfer';
  else if (/\b(CHARGES?|CHRG|CHG|ANNUAL\s*FEE|SMS\s*ALERT|MIN\s*BAL)\b/.test(upper) && direction === 'debit') info.kind = 'fee';

  const ignored = IGNORE[info.kind];
  if (ignored) info.ignoredReason = ignored;
  return info;
}

// ---------------------------------------------------------------------------
// Dedupe keys
// ---------------------------------------------------------------------------

function narrationKey(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Stable per account: overlapping statements produce the same keys; identical rows are numbered. */
export function dedupeKeys(accountKey: string, txns: Pick<ParsedTxn, 'date' | 'direction' | 'amount' | 'ref' | 'narration' | 'balance'>[]): string[] {
  const seen = new Map<string, number>();
  return txns.map(txn => {
    const base = [accountKey, txn.date, txn.direction, txn.amount.toFixed(2), txn.ref ? narrationKey(txn.ref) : narrationKey(txn.narration), txn.balance?.toFixed(2) ?? ''].join('|');
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return createHash('sha256').update(`${base}|${n}`).digest('hex');
  });
}

// ---------------------------------------------------------------------------
// AI chunk rows
// ---------------------------------------------------------------------------

export function parseChunk(decision: unknown, text?: string | null): StatementChunkExtraction | undefined {
  for (const candidate of [decision, parseJsonLoose(text)]) {
    if (candidate === undefined || candidate === null) continue;
    const parsed = statementChunkSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
  return undefined;
}

/**
 * Chunk rows → ParsedTxn (rowIndex assigned later). Rows without a valid date or amount are dropped and reported.
 * With page texts, a row is grounded when its amount appears verbatim in the chunk's text.
 */
export function chunkRows(chunk: StatementChunkExtraction, pageTexts: Map<number, string> | undefined): { txns: Omit<ParsedTxn, 'rowIndex'>[]; problems: string[] } {
  const problems: string[] = [];
  const amountsByPage = pageTexts && new Map([...pageTexts].map(([page, text]) => {
    const amounts = new Set<number>();
    // Page text also contains numeric reference IDs that cannot be represented as paise.
    for (const value of amountsInText(text)) {
      const paise = minorUnitsIfSafe(value);
      if (paise !== undefined) amounts.add(paise);
    }
    return [page, amounts];
  }));
  const txns: Omit<ParsedTxn, 'rowIndex'>[] = [];
  for (const row of chunk.transactions) {
    const date = normalizeIsoDate(row.date);
    const debit = row.debit !== null && Math.abs(row.debit) > 0 ? Math.abs(row.debit) : undefined;
    const credit = debit === undefined && row.credit !== null && Math.abs(row.credit) > 0 ? Math.abs(row.credit) : undefined;
    const amount = debit ?? credit;
    if (!date || amount === undefined) {
      problems.push(`Row "${row.narration.slice(0, 60)}" has no valid date or amount`);
      continue;
    }
    const grounded = !amountsByPage || amountsByPage.get(row.page)?.has(minorUnits(amount)) === true;
    if (!grounded) problems.push(`Amount ${amount} on "${row.narration.slice(0, 60)}" does not appear on page ${row.page}`);
    txns.push({
      page: row.page,
      date,
      narration: row.narration.replace(/\s+/g, ' ').trim(),
      ...(row.ref?.trim() ? { ref: row.ref.trim() } : {}),
      direction: debit !== undefined ? 'debit' : 'credit',
      amount: roundMoney(amount),
      ...(row.balance !== null ? { balance: roundMoney(row.balance) } : {}),
      ...(row.originalAmount !== null && row.originalCurrency ? { originalAmount: row.originalAmount, originalCurrency: row.originalCurrency.toUpperCase() } : {}),
      grounded,
    });
  }
  return { txns, problems };
}

export function mergeChunkMeta(chunks: StatementChunkExtraction[], filename: string): StatementMeta {
  const first = <K extends keyof StatementChunkExtraction>(key: K) => chunks.map(c => c[key]).find(v => v !== null && v !== undefined);
  const last = <K extends keyof StatementChunkExtraction>(key: K) => [...chunks].reverse().map(c => c[key]).find(v => v !== null && v !== undefined);
  const institution = (first('institution') as string | undefined) ?? detectInstitution(filename);
  const rawMask = first('accountMask') as string | undefined;
  const digits = rawMask?.replace(/[^\d]/g, '');
  const periodFrom = normalizeIsoDate(first('periodFrom') as string | undefined);
  const periodTo = normalizeIsoDate(last('periodTo') as string | undefined);
  const opening = first('openingBalance') as number | undefined;
  const closing = last('closingBalance') as number | undefined;
  const kind = (chunks.map(c => c.kind).find(k => k !== 'unknown') ?? detectKind(filename)) as StatementKind;
  return {
    ...(institution ? { institution } : {}),
    ...(digits && digits.length >= 4 ? { accountMask: `XX${digits.slice(-4)}` } : {}),
    kind,
    ...(periodFrom ? { periodFrom } : {}),
    ...(periodTo ? { periodTo } : {}),
    ...(opening !== undefined ? { openingBalance: opening } : {}),
    ...(closing !== undefined ? { closingBalance: closing } : {}),
  };
}

export function chunkPages(pages: number[], size: number): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < pages.length; i += size) out.push(pages.slice(i, i + size));
  return out;
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function isOptionalModelError(error: unknown) {
  return error instanceof BrainerError && ['NO_ROUTE', 'BUDGET', 'RATE_LIMIT', 'BUSY'].includes(error.code);
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

export type StatementParseInput = {
  statement: Pick<BankStatement, '_id' | 'filename' | 'columnMapping'> & { mimeType?: string };
  bytes: Buffer;
  passwords: string[];
  signal: AbortSignal;
  /** Mapping confirmed earlier for a sheet with the same header fingerprint. */
  findSavedMapping(fingerprint: string): Promise<ColumnMapping | undefined>;
};

export type StatementParseResult =
  | {
      status: 'parsed';
      method: StatementParseMethod;
      pages?: number;
      columnMapping?: ColumnMapping;
      headerFingerprint?: string;
      meta: StatementMeta;
      txns: ParsedTxn[];
      secondRead?: ParsedTxn[];
      secondMethod?: 'layout' | 'alternate_mapping' | 'ai';
      printed?: PrintedSummary;
      usage: ModelUsage[];
    }
  | { status: 'needs_mapping'; headerFingerprint?: string; mappingPreview: NonNullable<BankStatement['mappingPreview']>; message: string; usage: ModelUsage[] }
  | { status: 'needs_password'; message: string }
  | { status: 'error'; message: string; usage: ModelUsage[] };

type PdfProxy = Awaited<ReturnType<typeof getDocumentProxy>>;

async function positionedPdfText(pdf: PdfProxy) {
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const text = await page.getTextContent();
    const lines = new Map<number, { x: number; width: number; text: string }[]>();
    for (const item of text.items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const y = Math.round(item.transform[5] / 2) * 2;
      const line = lines.get(y) ?? [];
      line.push({ x: item.transform[4], width: item.width, text: item.str });
      lines.set(y, line);
    }
    pages.push([...lines].sort(([a], [b]) => b - a).map(([, line]) => {
      let end = -1;
      return line.sort((a, b) => a.x - b.x).map(part => {
        const separator = end < 0 ? '' : part.x - end > 8 ? '\t' : ' ';
        end = part.x + part.width;
        return separator + part.text;
      }).join('');
    }).join('\n'));
  }
  return pages;
}

export function sheetsOf(workbook: WorkBook): SheetRows[] {
  return workbook.SheetNames.map(name => ({
    name,
    rows: utils.sheet_to_json<unknown[]>(workbook.Sheets[name], { header: 1, raw: true, defval: '', blankrows: false }),
  }));
}

export function mappingPreview(sheets: SheetRows[], sheet: SheetRows): NonNullable<BankStatement['mappingPreview']> {
  return {
    sheet: sheet.name,
    sheets: sheets.map(s => s.name),
    rows: sheet.rows.slice(0, PREVIEW_ROWS).map(row => row.slice(0, PREVIEW_COLS).map(cell => cellText(cell).slice(0, PREVIEW_CELL_CHARS))),
  };
}

/** Pure spreadsheet parse with an explicit mapping (used for user, saved and AI mappings). */
export function parseWithMapping(sheets: SheetRows[], mapping: ColumnMapping, filename: string): { txns: ParsedTxn[]; meta: StatementMeta } | undefined {
  const sheet = sheets.find(s => s.name === mapping.sheet);
  if (!sheet || mapping.headerRow >= sheet.rows.length) return undefined;
  const meta = sheetMeta(sheet.rows, filename, mapping.headerRow);
  const txns = rowsFromMapping(sheet.rows, mapping, meta.kind);
  if (!txns.length) return undefined;
  const dates = txns.map(t => t.date).sort();
  return { txns, meta: { ...meta, periodFrom: meta.periodFrom ?? dates[0], periodTo: meta.periodTo ?? dates.at(-1) } };
}

export class StatementParser {
  constructor(private readonly brainer: ItrAi) {}

  async parse(input: StatementParseInput): Promise<StatementParseResult> {
    const format = detectStatementFormat(input.bytes, input.statement.filename);
    try {
      if (!format) return await this.parseDocument(input);
      return format === 'pdf' ? await this.parsePdf(input) : await this.parseSpreadsheet(input, format);
    } catch (error) {
      // Model errors (budget, no route, throttling) and aborts propagate so the worker can retry or report them.
      if (error instanceof BrainerError || error instanceof ItrVisionUnavailable || input.signal.aborted) throw error;
      return { status: 'error', message: errorMessage(error), usage: [] };
    }
  }

  private async parseDocument(input: StatementParseInput): Promise<StatementParseResult> {
    const document = await extractDocumentText({ ...input, filename: input.statement.filename, mimeType: input.statement.mimeType ?? '', explicitUpload: true });
    if (!document.ok) return { status: 'error', message: document.message, usage: [] };
    const text = document.text || await localOcr(input.bytes, input.signal);
    const usage: ModelUsage[] = [];
    const { chunks, txns } = await this.readText([text], 1, input, usage);
    if (!txns.length) return { status: 'error', message: 'No transactions found in this document', usage };
    const meta = mergeChunkMeta(chunks, input.statement.filename);
    const dates = txns.map(txn => txn.date).sort();
    return {
      status: 'parsed', method: 'document_text_ai', pages: 1, usage,
      meta: { ...meta, periodFrom: meta.periodFrom ?? dates[0], periodTo: meta.periodTo ?? dates.at(-1) },
      txns: txns.map((row, rowIndex) => ({ ...row, rowIndex })),
      secondRead: layoutStatementRead([text], meta.kind), secondMethod: 'layout',
      printed: printedSummary([text.split('\n').map(line => line.split(/\t+| {2,}/))]),
    };
  }

  // ----- spreadsheets -----

  private async parseSpreadsheet(input: StatementParseInput, format: StatementFormat): Promise<StatementParseResult> {
    const workbook = read(input.bytes, { type: 'buffer', raw: true, cellDates: false, dense: true, sheetRows: 100_001 });
    const sheets = sheetsOf(workbook).filter(sheet => sheet.rows.length);
    if (!sheets.length) return { status: 'error', message: 'The spreadsheet is empty', usage: [] };
    const method: StatementParseMethod = format === 'csv' ? 'csv_mapped' : 'xlsx_mapped';
    const usage: ModelUsage[] = [];
    const done = (mapping: ColumnMapping, fingerprint?: string): StatementParseResult | undefined => {
      const parsed = parseWithMapping(sheets, mapping, input.statement.filename);
      if (!parsed) return undefined;
      const orderedSheets = [...sheets.filter(sheet => sheet.name !== mapping.sheet), ...sheets.filter(sheet => sheet.name === mapping.sheet)];
      return {
        status: 'parsed', method, columnMapping: mapping, ...(fingerprint ? { headerFingerprint: fingerprint } : {}), ...parsed, usage,
        secondRead: alternateSpreadsheetRead(sheets, mapping.sheet, parsed.meta.kind, mapping.headerRow),
        secondMethod: 'alternate_mapping', printed: printedSummary(orderedSheets.map(sheet => sheet.rows)),
      };
    };

    if (input.statement.columnMapping) {
      const header = sheets.find(s => s.name === input.statement.columnMapping!.sheet)?.rows[input.statement.columnMapping.headerRow];
      const result = done(input.statement.columnMapping, header ? headerFingerprint(header.map(cellText)) : undefined);
      if (result) return result;
      const sheet = sheets.find(s => s.name === input.statement.columnMapping!.sheet) ?? sheets[0];
      return { status: 'needs_mapping', mappingPreview: mappingPreview(sheets, sheet), message: 'The selected columns did not produce transaction rows.', usage };
    }

    // No row looks like a header: treat the first row of the first sheet as one for saved / AI mappings.
    const found = findHeader(sheets) ?? { sheet: sheets[0], headerRow: 0, roles: {}, valid: false };
    const fingerprint = headerFingerprint(found.sheet.rows[found.headerRow].map(cellText));

    if (found.valid) {
      const result = done(rolesToMapping(found.sheet.name, found.headerRow, found.roles), fingerprint);
      if (result) return result;
    }
    const saved = await input.findSavedMapping(fingerprint);
    const fromSaved = saved && done(saved, fingerprint);
    if (fromSaved) return fromSaved;
    const mapping = await this.aiMapping(found.sheet, found.headerRow, input.signal, usage);
    const fromAi = mapping && done(mapping, fingerprint);
    if (fromAi) return fromAi;

    return {
      status: 'needs_mapping',
      headerFingerprint: fingerprint,
      mappingPreview: mappingPreview(sheets, found.sheet),
      message: 'Could not recognise the columns: pick the date, narration and amount columns',
      usage,
    };
  }

  /** decisions.low sees only the header row and 5 sample rows. Any model failure falls back to a manual mapping. */
  private async aiMapping(sheet: SheetRows, headerRow: number, signal: AbortSignal, usage: ModelUsage[]): Promise<ColumnMapping | undefined> {
    const header = sheet.rows[headerRow].map(cellText);
    const samples = sheet.rows.slice(headerRow + 1, headerRow + 6).map(row => row.map(cellText));
    try {
      const res = await this.brainer.decisions.low({
        requestId: randomUUID(),
        signal,
        input: {
          messages: buildColumnMappingMessages({ header, samples }),
          schema: { name: COLUMN_MAPPING_SCHEMA_NAME, schema: COLUMN_MAPPING_JSON_SCHEMA as Record<string, never> },
          max_tokens: 300,
        },
      });
      usage.push(usageEntry('primary', res.model, res.usage));
      const parsed = aiColumnMappingSchema.safeParse(res.output.decision ?? parseJsonLoose(res.output.text));
      if (!parsed.success || !parsed.data.isTransactionTable) return undefined;
      const { isTransactionTable: _ignored, ...columns } = parsed.data;
      const inRange = (value: number | null) => value === null || (value >= 0 && value < header.length);
      if (!Object.values(columns).every(inRange) || columns.date === null || columns.narration === null) return undefined;
      const mapping = columnMappingSchema.safeParse({ sheet: sheet.name, headerRow, ...columns, date: columns.date, narration: columns.narration });
      if (!mapping.success) return undefined;
      if (mapping.data.debit === null && mapping.data.credit === null && mapping.data.amount === null) return undefined;
      return mapping.data;
    } catch (error) {
      if (signal.aborted) throw error;
      return undefined;
    }
  }

  // ----- PDF -----

  private async parsePdf(input: StatementParseInput): Promise<StatementParseResult> {
    const pdf = await openWithPasswords<PdfProxy>(
      password => getDocumentProxy(new Uint8Array(input.bytes), { ...(password !== undefined ? { password } : {}), verbosity: 0 }),
      input.passwords
    );
    if (!pdf) {
      return { status: 'needs_password', message: input.passwords.length ? 'None of the saved passwords unlock this PDF' : 'PDF is password protected' };
    }
    try {
      if (pdf.numPages > 150) return { status: 'error', message: 'Split the PDF into files of at most 150 pages.', usage: [] };
      const { totalPages, text: pageTexts } = await extractText(pdf, { mergePages: false });
      const meaningful = pageTexts.reduce((sum, page) => sum + page.replace(/\s+/g, '').length, 0);
      const usage: ModelUsage[] = [];
      const scanned = meaningful / Math.max(totalPages, 1) < MIN_TEXT_CHARS_PER_PAGE;
      if (scanned && totalPages > MAX_VISION_PAGES) return { status: 'error', message: 'Split scanned PDFs into files of at most 12 pages.', usage };
      const layoutPages = scanned ? await mapPool(chunkPages(Array.from({ length: totalPages }, (_, i) => i + 1), 1), 2, async ([page]) => {
        try {
          const url = await renderPdfPage(pdf, page);
          return await localOcr(Buffer.from(url.split(',', 2)[1], 'base64'), input.signal);
        } catch (error) {
          input.signal.throwIfAborted();
          if (error instanceof ItrVisionUnavailable) return '';
          throw error;
        }
      }) : await positionedPdfText(pdf);
      const sourceText = layoutPages.join('\n');
      const printed = printedSummary(layoutPages.map(page => page.split('\n').map(line => line.split(/\t+| {2,}/))));
      const layoutMeta = { ...mergeChunkMeta([], input.statement.filename + '\n' + sourceText.slice(0, 8000)), ...printedPeriod(sourceText) };
      // Use only locally read labels to anchor the layout reader.
      layoutMeta.accountMask = detectAccountMask(sourceText);
      for (const [field, label] of [['openingBalance', 'opening'], ['closingBalance', 'closing']] as const) {
        const match = new RegExp(label + '\\s+bal(?:ance)?[.:\\s]*(?:(?:rs\\.?|inr|₹)\\s*)?([\\d,]+\\.\\d{2})', 'i').exec(sourceText);
        if (match) layoutMeta[field] = parseStatementAmount(match[1])?.value;
      }
      const layoutCandidates = layoutStatementRead(layoutPages, layoutMeta.kind, layoutMeta.openingBalance);
      const datedLines = layoutPages.reduce((total, page) => total + page.split('\n').filter(line =>
        /^\s*(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.][\da-z]{1,3}[-/.]\d{2,4})\s/i.test(line)).length, 0);
      let read: Awaited<ReturnType<StatementParser['readText']>> | undefined;
      try {
        read = scanned ? await this.readScanned(pdf, totalPages, input, usage) : await this.readText(pageTexts, totalPages, input, usage);
      } catch (error) {
        if (!isOptionalModelError(error) || !layoutCandidates.length || layoutCandidates.length < datedLines) throw error;
      }
      const aiMeta = read?.txns.length ? mergeChunkMeta(read.chunks, input.statement.filename) : undefined;
      const meta = aiMeta ? { ...layoutMeta, ...aiMeta, kind: aiMeta.kind === 'unknown' ? layoutMeta.kind : aiMeta.kind } : layoutMeta;
      const local = meta.kind === layoutMeta.kind ? layoutCandidates : layoutStatementRead(layoutPages, meta.kind, layoutMeta.openingBalance);
      const txns = read?.txns.length ? read.txns : local;
      if (!txns.length) return { status: 'error', message: 'No transactions found in this PDF', usage };
      const ordered = txns.map((txn, rowIndex) => ({ ...txn, rowIndex }));
      if (scanned && read?.txns.length) {
        // No text layer to ground against: a row counts as verified when its printed balance follows from the row before.
        const chain = balanceChain(ordered, meta.kind, meta.openingBalance);
        ordered.forEach((txn, i) => { txn.grounded = chain[i]; });
      }
      const dates = ordered.map(t => t.date).sort();
      return {
        status: 'parsed',
        method: read?.txns.length ? (scanned ? 'pdf_vision_ai' : 'pdf_text_ai') : 'pdf_layout',
        pages: totalPages,
        meta: { ...meta, periodFrom: meta.periodFrom ?? dates[0], periodTo: meta.periodTo ?? dates.at(-1) },
        txns: ordered, usage, printed,
        secondRead: read?.txns.length ? local : [], secondMethod: read?.txns.length ? 'layout' : 'ai',
      };
    } finally {
      await pdf.loadingTask.destroy().catch(() => undefined);
    }
  }

  private async readText(pageTexts: string[], totalPages: number, input: StatementParseInput, usage: ModelUsage[]) {
    const pages = pageTexts.map((text, i) => ({ page: i + 1, text }));
    const groups = chunkPages(pages.map(p => p.page), PDF_CHUNK_PAGES);
    const results = await mapPool(groups, CHUNK_CONCURRENCY, async group => {
      const chunkPagesText = group.map(page => pages[page - 1]);
      const texts = new Map(chunkPagesText.map(p => [p.page, p.text]));
      const promptInput = { filename: input.statement.filename, pages: chunkPagesText, totalPages };

      let primary: { chunk: StatementChunkExtraction; rows: ReturnType<typeof chunkRows> } | undefined;
      const res = await this.brainer.decisions.medium({
        requestId: randomUUID(),
        signal: input.signal,
        input: {
          messages: buildStatementChunkMessages(promptInput),
          schema: { name: STATEMENT_CHUNK_SCHEMA_NAME, schema: STATEMENT_CHUNK_JSON_SCHEMA as Record<string, never> },
          max_tokens: CHUNK_MAX_TOKENS,
        },
      });
      usage.push(usageEntry('primary', res.model, res.usage));
      const parsed = parseChunk(res.output.decision, res.output.text);
      if (parsed) primary = { chunk: parsed, rows: chunkRows(parsed, texts) };
      if (primary && !primary.rows.problems.length) return primary;

      try {
        const high = await this.brainer.text.high({
          requestId: randomUUID(),
          signal: input.signal,
          input: {
            messages: buildStatementChunkEscalationMessages({ ...promptInput, problems: primary?.rows.problems.slice(0, 20) ?? [] }),
            max_tokens: CHUNK_MAX_TOKENS,
          },
        });
        usage.push(usageEntry('escalation', high.model, high.usage));
        const retried = parseChunk(undefined, high.output.text);
        if (retried) {
          const rows = chunkRows(retried, texts);
          const ungrounded = (r: ReturnType<typeof chunkRows>) => r.txns.filter(t => !t.grounded).length;
          if (!primary || ungrounded(rows) < ungrounded(primary.rows) || (ungrounded(rows) === ungrounded(primary.rows) && rows.txns.length > primary.rows.txns.length)) {
            return { chunk: retried, rows };
          }
        }
      } catch (error) {
        if (!isOptionalModelError(error) || !primary) throw error;
      }
      if (!primary) throw new Error(`Could not read pages ${group[0]}–${group.at(-1)} of the statement`);
      return primary;
    });
    return { chunks: results.map(r => r.chunk), txns: results.flatMap(r => r.rows.txns) };
  }

  private async readScanned(pdf: PdfProxy, totalPages: number, input: StatementParseInput, usage: ModelUsage[]) {
    const pageNumbers = Array.from({ length: Math.min(totalPages, MAX_VISION_PAGES) }, (_, i) => i + 1);
    const groups = chunkPages(pageNumbers, VISION_CHUNK_PAGES);
    const results = await mapPool(groups, CHUNK_CONCURRENCY, async group => {
      const images: { page: number; dataUrl: string }[] = [];
      for (const page of group) {
        images.push({ page, dataUrl: await renderPdfPage(pdf, page) });
      }
      const res = await this.brainer.vision.medium({
        requestId: randomUUID(),
        signal: input.signal,
        input: { messages: buildStatementVisionMessages({ filename: input.statement.filename, images, totalPages }), max_tokens: CHUNK_MAX_TOKENS },
      });
      usage.push(usageEntry('vision', res.model, res.usage));
      const chunk = parseChunk(undefined, res.output.text);
      if (!chunk) throw new Error(`Could not read scanned pages ${group[0]}–${group.at(-1)}`);
      return { chunk, rows: chunkRows(chunk, undefined) };
    });
    return { chunks: results.map(r => r.chunk), txns: results.flatMap(r => r.rows.txns) };
  }
}
