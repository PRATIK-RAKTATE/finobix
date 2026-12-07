import {
  fyRange,
  type ExpenseExtraction,
  type ValidateExpenseFn,
  type ValidationIssue,
  type ValidationIssueCode,
} from '../extraction.types.js';

export const AMOUNT_TOLERANCE = 1;
export const CONFIDENCE_THRESHOLD = 0.8;
export const GROUNDING_ISSUES: ValidationIssueCode[] = ['total_not_grounded', 'invoice_number_not_grounded', 'date_not_grounded'];
export const ARITHMETIC_ISSUES: ValidationIssueCode[] = ['arithmetic_mismatch', 'line_items_mismatch'];

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

/** "₹1,23,456.00", "Rs. 1234", "INR 1,234", "1234.5", "$ 12.00" → number. */
export function parseAmount(raw: string): number | undefined {
  const cleaned = raw
    .replace(/(?:₹|rs\.?|inr|usd|eur|gbp|us\$|\$|€|£)/gi, '')
    .replace(/[\s, ]/g, '')
    .replace(/^\((.*)\)$/, '-$1');
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return undefined;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : undefined;
}

const NUMBER_TOKEN = /\d(?:[\d,]*\d)?(?:\.\d+)?/g;

/** Every number appearing in the text, with thousands/lakh separators removed. */
export function amountsInText(text: string): number[] {
  const out: number[] = [];
  for (const match of text.matchAll(NUMBER_TOKEN)) {
    const value = Number(match[0].replace(/,/g, ''));
    if (Number.isFinite(value)) out.push(value);
  }
  return out;
}

export function roundMoney(value: number) {
  return Math.round(value * 100) / 100;
}

export function isAmountGrounded(amount: number, text: string | Set<number>): boolean {
  const amounts = typeof text === 'string' ? new Set(amountsInText(text).map(roundMoney)) : text;
  return amounts.has(roundMoney(amount)) || amounts.has(roundMoney(Math.abs(amount)));
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';

function monthNumber(name: string) {
  const key = name.toLowerCase().replace('.', '');
  return MONTHS[key.slice(0, 4) === 'sept' ? 'sept' : key.slice(0, 3)];
}

function fullYear(raw: string) {
  const year = Number(raw);
  return raw.length === 2 ? 2000 + year : year;
}

export function toIsoDate(year: number, month: number, day: number): string | undefined {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return undefined;
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1) return undefined;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1) return undefined;
  return date.toISOString().slice(0, 10);
}

/** Normalise an ISO-ish date string ("2025-06-14", "2025-06-14T00:00:00Z") to yyyy-mm-dd or undefined. */
export function normalizeIsoDate(value: string | null | undefined): string | undefined {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim()) : null;
  return match ? toIsoDate(Number(match[1]), Number(match[2]), Number(match[3])) : undefined;
}

/**
 * All dates found in the text as ISO strings. Handles yyyy-mm-dd, dd/mm/yyyy, dd-mm-yy, dd.mm.yyyy
 * (and the mm/dd reading when valid), "14 Jun 2025", "14th June, 2025", "14-Jun-25", "June 14, 2025".
 */
export function datesInText(text: string): Set<string> {
  const found = new Set<string>();
  const add = (iso: string | undefined) => { if (iso) found.add(iso); };
  for (const m of text.matchAll(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g)) {
    add(toIsoDate(Number(m[1]), Number(m[2]), Number(m[3])));
  }
  for (const m of text.matchAll(/(?<![\d.\-/])(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?![\d])/g)) {
    const year = fullYear(m[3]);
    add(toIsoDate(year, Number(m[2]), Number(m[1])));
    add(toIsoDate(year, Number(m[1]), Number(m[2])));
  }
  const dayMonth = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-/.,]*(?:of\\s+)?${MONTH_RE}[\\s\\-/.,']*(\\d{4}|\\d{2})(?!\\d)`, 'gi');
  for (const m of text.matchAll(dayMonth)) add(toIsoDate(fullYear(m[3]), monthNumber(m[2]), Number(m[1])));
  const monthDay = new RegExp(`\\b${MONTH_RE}[\\s\\-/.]*(\\d{1,2})(?:st|nd|rd|th)?[\\s,\\-/.']*(\\d{4})(?!\\d)`, 'gi');
  for (const m of text.matchAll(monthDay)) add(toIsoDate(Number(m[3]), monthNumber(m[1]), Number(m[2])));
  return found;
}

export function isDateGrounded(iso: string, text: string | Set<string>): boolean {
  const normalized = normalizeIsoDate(iso);
  if (!normalized) return false;
  return (typeof text === 'string' ? datesInText(text) : text).has(normalized);
}

export function isDateInFy(iso: string, fy: string): boolean {
  const normalized = normalizeIsoDate(iso);
  if (!normalized) return false;
  const [y, m, d] = normalized.split('-').map(Number);
  const istMidnight = Date.UTC(y, m - 1, d) - 330 * 60_000;
  const { start, end } = fyRange(fy);
  return istMidnight >= start && istMidnight < end;
}

// ---------------------------------------------------------------------------
// Identifiers
// ---------------------------------------------------------------------------

function compact(value: string) {
  return value.toLowerCase().replace(/[\s ]+/g, '');
}

export function isTextGrounded(value: string, text: string): boolean {
  const needle = compact(value);
  return needle.length > 0 && compact(text).includes(needle);
}

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN_PATTERN = /^(\d{2})[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function normalizeGstin(value: string) {
  return value.toUpperCase().replace(/[\s-]/g, '');
}

/** Mod-36 check character for the first 14 characters of a GSTIN. */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const value = GSTIN_CHARS.indexOf(first14[i]);
    if (value < 0) return '';
    const product = value * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

export function isValidGstin(value: string): boolean {
  const gstin = normalizeGstin(value);
  const match = GSTIN_PATTERN.exec(gstin);
  if (!match) return false;
  const state = Number(match[1]);
  if (!((state >= 1 && state <= 38) || state === 97 || state === 99)) return false;
  return gstinCheckChar(gstin.slice(0, 14)) === gstin[14];
}

// ---------------------------------------------------------------------------
// Arithmetic
// ---------------------------------------------------------------------------

export function approxEqual(a: number, b: number, tolerance = AMOUNT_TOLERANCE) {
  return Math.abs(a - b) <= tolerance + 1e-9;
}

export function checkArithmetic(extraction: Pick<ExpenseExtraction, 'subtotal' | 'cgst' | 'sgst' | 'igst' | 'taxTotal' | 'total' | 'lineItems'>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const { subtotal, taxTotal, total } = extraction;
  const components = [extraction.cgst, extraction.sgst, extraction.igst].filter((v): v is number => typeof v === 'number');
  const componentSum = components.reduce((sum, v) => sum + v, 0);

  if (taxTotal !== null && components.length && !approxEqual(componentSum, taxTotal)) {
    issues.push({ code: 'arithmetic_mismatch', field: 'taxTotal', message: `CGST+SGST+IGST (${roundMoney(componentSum)}) does not equal the tax total (${taxTotal})` });
  }
  const tax = taxTotal ?? (components.length ? componentSum : null);
  if (subtotal !== null && tax !== null && total !== null && !approxEqual(subtotal + tax, total)) {
    issues.push({ code: 'arithmetic_mismatch', field: 'total', message: `Subtotal + tax (${roundMoney(subtotal + tax)}) does not equal the total (${total})` });
  }
  if (extraction.lineItems.length) {
    const lineSum = extraction.lineItems.reduce((sum, item) => sum + item.amount, 0);
    const targets = [subtotal, total].filter((v): v is number => v !== null);
    if (targets.length && !targets.some(target => approxEqual(lineSum, target))) {
      issues.push({ code: 'line_items_mismatch', field: 'lineItems', message: `Line items add up to ${roundMoney(lineSum)}, not the ${subtotal !== null ? 'subtotal' : 'total'} (${subtotal ?? total})` });
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Confidence below this is always blocking; between this and CONFIDENCE_THRESHOLD it is advisory for clear receipts. */
export const MIN_CONFIDENCE = 0.5;
/** An invoice date this close to the email date is plausible even when the document prints it in another format. */
const DATE_TOLERANCE_MS = 45 * 24 * 60 * 60 * 1000;
const FINANCIAL_TYPES = new Set<ExpenseExtraction['documentType']>([
  'tax_invoice', 'invoice', 'receipt', 'insurance_premium', 'rent_receipt', 'donation_receipt', 'tuition_fee',
  'loan_interest_certificate', 'interest_certificate', 'form16', 'form26as_ais', 'broker_pnl', 'mf_cas',
]);
/** 15-character Indian GSTIN shape (2-digit state code + PAN + entity + Z + check). Anything else is a foreign tax id. */
const GSTIN_SHAPE = /^\d{2}[A-Z0-9]{13}$/;

function istDay(epochMs: number): string {
  return new Date(epochMs + 330 * 60_000).toISOString().slice(0, 10);
}

export const validateExpense: ValidateExpenseFn = (extraction, sourceText, fy, context = {}) => {
  const issues: ValidationIssue[] = [];
  const blocking = (issue: Omit<ValidationIssue, 'severity'>) => issues.push({ ...issue, severity: 'blocking' });
  const advisory = (issue: Omit<ValidationIssue, 'severity'>) => issues.push({ ...issue, severity: 'advisory' });
  const amounts = new Set(amountsInText(sourceText).map(roundMoney));

  let totalGrounded = false;
  if (extraction.total === null) {
    blocking({ code: 'missing_total', field: 'total', message: 'No total amount was found' });
  } else if (!isAmountGrounded(extraction.total, amounts)) {
    blocking({ code: 'total_not_grounded', field: 'total', message: `Total ${extraction.total} does not appear in the document` });
  } else {
    totalGrounded = true;
  }

  if (extraction.invoiceNumber !== null && !isTextGrounded(extraction.invoiceNumber, sourceText)) {
    const issue = { code: 'invoice_number_not_grounded' as const, field: 'invoiceNumber', message: `Invoice number "${extraction.invoiceNumber}" does not appear in the document` };
    if (totalGrounded) advisory(issue);
    else blocking(issue);
  }

  const emailDate = context.emailDate;
  const emailDay = emailDate !== undefined ? istDay(emailDate) : undefined;
  const emailDayInFy = emailDay !== undefined && isDateInFy(emailDay, fy);
  const date = normalizeIsoDate(extraction.invoiceDate);
  if (!date) {
    const base = extraction.invoiceDate ? `Invoice date "${extraction.invoiceDate}" is not a valid date` : 'No invoice date was found';
    if (emailDayInFy && totalGrounded) advisory({ code: 'missing_date', field: 'invoiceDate', message: `${base}; using the email date ${emailDay}` });
    else blocking({ code: 'missing_date', field: 'invoiceDate', message: base });
  } else {
    if (!isDateInFy(date, fy)) {
      blocking({ code: 'date_outside_fy', field: 'invoiceDate', message: `Invoice date ${date} is outside FY ${fy}` });
    }
    if (!isDateGrounded(date, sourceText)) {
      const nearEmail = emailDate !== undefined && Math.abs(Date.parse(`${date}T00:00:00+05:30`) - emailDate) <= DATE_TOLERANCE_MS;
      const message = `Invoice date ${date} does not appear in the document`;
      if (nearEmail && totalGrounded) advisory({ code: 'date_not_grounded', field: 'invoiceDate', message: `${message}; it matches the email date` });
      else blocking({ code: 'date_not_grounded', field: 'invoiceDate', message });
    }
  }

  for (const issue of checkArithmetic(extraction)) blocking(issue);

  if (extraction.vendorGstin !== null && extraction.vendorGstin.trim() && !isValidGstin(extraction.vendorGstin)) {
    const raw = extraction.vendorGstin.replace(/\s+/g, '').toUpperCase();
    if (GSTIN_SHAPE.test(raw)) blocking({ code: 'invalid_gstin', field: 'vendorGstin', message: `GSTIN "${extraction.vendorGstin}" is not valid` });
    else advisory({ code: 'invalid_gstin', field: 'vendorGstin', message: `"${extraction.vendorGstin}" is not an Indian GSTIN (likely a foreign tax id)` });
  }

  if (extraction.currency.trim().toUpperCase() !== 'INR') {
    blocking({ code: 'foreign_currency', field: 'currency', message: `Amounts are in ${extraction.currency}; the INR value needs review` });
  }

  if (extraction.confidence < CONFIDENCE_THRESHOLD) {
    const message = `Model confidence ${extraction.confidence} is below ${CONFIDENCE_THRESHOLD}`;
    const clearReceipt = totalGrounded && FINANCIAL_TYPES.has(extraction.documentType) && extraction.confidence >= MIN_CONFIDENCE
      && !issues.some(issue => issue.severity === 'blocking');
    if (clearReceipt) advisory({ code: 'low_confidence', field: 'confidence', message: `${message}, but the total and date check out` });
    else blocking({ code: 'low_confidence', field: 'confidence', message });
  }

  return { passed: !issues.some(isBlocking), issues };
};

export function isBlocking(issue: ValidationIssue): boolean {
  return issue.severity !== 'advisory';
}

/** The model found no amount and could not classify the document: it is not a bill/invoice (e.g. a CI notification). */
export function isNonFinancial(extraction: Pick<ExpenseExtraction, 'documentType' | 'total'>): boolean {
  return extraction.documentType === 'other' && extraction.total === null;
}

const FAILED_PAYMENT = /\b(?:payment|transaction|charge|renewal|subscription|purchase|order)\b[^.\n]{0,40}?\b(?:declined|failed|unsuccessful|was not (?:completed|successful|processed)|could not be (?:processed|completed|charged)|did ?n[o']t go through|on hold|reversed)\b|\b(?:declined|failed)\b[^.\n]{0,25}?\b(?:payment|transaction|card)\b|\bupdate your (?:payment (?:method|info(?:rmation)?|details)|card)\b|\bpayment (?:issue|problem)\b/i;
const CHARGE_REMINDER = /\btrial\b[^.\n]{0,40}?\b(?:ends|ending|will end|is ending|expires|expiring)\b|\bupcoming (?:payment|renewal|charge|bill)\b|\bwill be (?:charged|billed|renewed)\b|\brenews? (?:soon|tomorrow|in \d+ days?)\b/i;

/**
 * Failed/declined payment notices and upcoming-charge or trial reminders are not expenses.
 * Checks the subject plus the start of the document only (receipts often mention renewal terms further down).
 */
export function skipReasonForNotice(subject: string, text = ''): string | undefined {
  const head = `${subject}\n${text.slice(0, 600)}`;
  if (FAILED_PAYMENT.test(head)) return 'Auto-skipped: failed or declined payment';
  if (CHARGE_REMINDER.test(subject)) return 'Auto-skipped: reminder of an upcoming charge, not a payment';
  return undefined;
}

/** Pipeline-level skip after extraction: not a bill, or a zero-value invoice/receipt (free tier, trial, $0 invoice). */
export function skipReasonForExtraction(extraction: Pick<ExpenseExtraction, 'documentType' | 'total'>): string | undefined {
  if (isNonFinancial(extraction)) return 'Auto-skipped: not a bill or invoice';
  if (extraction.total === 0) return 'Auto-skipped: zero-amount document';
  return undefined;
}

/** Retry on the stronger model only when the numbers look wrong, or the model was very unsure about a real bill. */
export function shouldEscalate(extraction: ExpenseExtraction, issues: ValidationIssue[]): boolean {
  if (isNonFinancial(extraction) || extraction.total === null) return false;
  return extraction.confidence < MIN_CONFIDENCE
    || issues.some(issue => isBlocking(issue) && (GROUNDING_ISSUES.includes(issue.code) || ARITHMETIC_ISSUES.includes(issue.code)));
}
