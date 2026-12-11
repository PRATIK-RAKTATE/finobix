/**
 * What each AI step gets to read from a mail. Totals usually sit near the end of a receipt
 * (after line items), so long text keeps its start, its money lines and its end instead of
 * only the first N characters.
 */

const AMOUNT = /(?:₹|\brs\.?|\binr\b|\$|€|£|\busd\b)\s*\d|\d[\d,]*\.\d{2}\b/i;
const TOTAL_WORDS = /\b(?:grand total|total|amount|paid|payable|debited|charged|premium|net payable|balance due|bill amount)\b/i;
/** Words that only payment / bill mail uses. Promotions say "₹499 off" but not "amount paid". */
const PAYMENT_WORDS = /\b(?:paid|debited|charged|invoice|receipt|grand total|order total|total (?:paid|amount|payable|due)|amount (?:paid|payable|due|charged|debited)|payment (?:of|received|successful|confirmed|done)|premium (?:paid|receipt)|txn|transaction (?:id|ref|reference|no))\b/i;
const BILL_FILE = /invoice|receipt|bill|statement|premium|tax|payment/i;

/** Lines that carry an amount next to a total-like word, in order, without repeats. */
export function moneyLines(text: string, maxChars: number): string {
  const out: string[] = [];
  let used = 0;
  const seen = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim().slice(0, 300);
    if (!line || seen.has(line) || !AMOUNT.test(line) || !TOTAL_WORDS.test(line)) continue;
    if (used + line.length + 1 > maxChars) break;
    seen.add(line);
    out.push(line);
    used += line.length + 1;
  }
  return out.join('\n');
}

/** Fits `text` into `budget` characters: the start, the money lines from the middle, and the end. */
export function fitText(text: string, budget: number): string {
  if (text.length <= budget) return text;
  const tailChars = Math.floor(budget * 0.3);
  const headChars = Math.floor(budget * 0.5);
  const head = text.slice(0, headChars);
  const tail = text.slice(-tailChars);
  const middle = moneyLines(text.slice(headChars, text.length - tailChars), budget - headChars - tailChars - 40);
  return [head, middle && `[…]\n${middle}`, `[…]\n${tail}`].filter(Boolean).join('\n');
}

/** What the sorting step reads: the start of the mail plus any total lines further down. */
export function classifyText(text: string, budget = 1500): string {
  if (text.length <= budget) return text;
  const money = moneyLines(text.slice(Math.floor(budget * 0.6)), Math.floor(budget * 0.4));
  return money ? `${text.slice(0, budget - money.length - 5)}\n[…]\n${money}` : text.slice(0, budget);
}

/**
 * Safety net for the sorting step: a mail that shows an amount with payment words, or carries a
 * bill-like file, is read anyway when the model called it non-financial.
 */
export function looksLikePayment(text: string, attachmentNames: string[]): boolean {
  if (attachmentNames.some(name => /\.pdf$/i.test(name) && BILL_FILE.test(name))) return true;
  return text.split('\n').some(line => AMOUNT.test(line) && PAYMENT_WORDS.test(line));
}
