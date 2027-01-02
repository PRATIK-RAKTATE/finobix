/** What a person typed in a search box: words, amounts and dates. Used by the transaction, mail and statement search. */
export type SearchAmount = { raw: string; paise: number; digits: string; /** "₹50" and "50.00" mean that amount only; "50" also its neighbours. */ exact: boolean };
export type SearchQuery = {
  raw: string;
  words: string[];
  amounts: SearchAmount[];
  ranges: { min?: number; max?: number }[];
  dates: { raw: string; from: Date; to: Date }[];
};

const IST_MS = 5.5 * 60 * 60_000;
const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const monthIndex = (name: string) => ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(name.slice(0, 3));
/** More digits than this is a reference or phone number, not an amount. */
const MAX_AMOUNT_DIGITS = 9;
const AMOUNT = '₹?\\d[\\d,]*(?:\\.\\d{1,2})?';

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const toPaise = (s: string) => Math.round(Number(s.replace(/[₹,]/g, '')) * 100);
const isAmount = (s: string) => s.replace(/\.\d*$/, '').replace(/\D/g, '').length <= MAX_AMOUNT_DIGITS;

/** IST day (or month when `day` is missing); null for a date that does not exist. */
function period(year: number, month: number, day?: number): { from: Date; to: Date } | null {
  const start = new Date(Date.UTC(year, month, day ?? 1));
  if (month < 0 || month > 11 || start.getUTCMonth() !== month || (day !== undefined && start.getUTCDate() !== day)) return null;
  const end = day === undefined ? Date.UTC(year, month + 1, 1) : start.getTime() + 86_400_000;
  return { from: new Date(start.getTime() - IST_MS), to: new Date(end - IST_MS) };
}

export function parseSearch(input: string, now = new Date()): SearchQuery {
  const raw = input.trim().toLowerCase();
  const q: SearchQuery = { raw, words: [], amounts: [], ranges: [], dates: [] };
  let rest = raw.replace(/(?:₹|\brs\.?|\binr)\s*(?=\d)/g, '₹');

  const thisYear = new Date(now.getTime() + IST_MS).getUTCFullYear();
  const take = (pattern: RegExp, read: (m: string[]) => { from: Date; to: Date } | null) => {
    rest = rest.replace(pattern, (...m) => {
      const found = read(m as string[]);
      if (!found) return m[0] as string;
      q.dates.push({ raw: (m[0] as string).trim(), ...found });
      return ' ';
    });
  };
  /** Without a year: the latest one that is not in the future. */
  const latest = (year: string | undefined, month: number, day?: number) => {
    if (year) return period(Number(year.length === 2 ? `20${year}` : year), month, day);
    const p = period(thisYear, month, day);
    return p && p.from <= now ? p : period(thisYear - 1, month, day);
  };
  take(/(?<![\w.])(\d{4})-(\d{1,2})-(\d{1,2})(?![\w.])/g, (m) => period(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  take(/(?<![\w.])(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?![\w.])/g, (m) => latest(m[3], Number(m[2]) - 1, Number(m[1])));
  take(new RegExp(`(?<![\\w.,₹])(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS})(?:,?\\s+(20\\d{2}))?(?!\\w)`, 'g'), (m) => latest(m[3], monthIndex(m[2]!), Number(m[1])));
  take(new RegExp(`(?<!\\w)(${MONTHS})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d{2}))?(?![\\w.,]\\d|\\w)`, 'g'), (m) => latest(m[3], monthIndex(m[1]!), Number(m[2])));
  take(new RegExp(`(?<!\\w)(${MONTHS})(?:\\s+(20\\d{2}))?(?!\\w)`, 'g'), (m) => latest(m[2], monthIndex(m[1]!)));

  rest = rest.replace(new RegExp(`(?<!\\S)(>=?|<=?|(?:above|over|below|under)\\s)\\s*(${AMOUNT})(?!\\S)`, 'g'), (all: string, op: string, n: string) => {
    if (!isAmount(n)) return all;
    const paise = toPaise(n);
    const inclusive = op === '>=' || op === '<=';
    q.ranges.push(/^(?:>|above|over)/.test(op) ? { min: paise + (inclusive ? 0 : 1) } : { max: paise - (inclusive ? 0 : 1) });
    return ' ';
  });
  rest = rest.replace(new RegExp(`(?<!\\S)(${AMOUNT})\\s*(?:-|–|to)\\s*(${AMOUNT})(?!\\S)`, 'g'), (all: string, a: string, b: string) => {
    if (!isAmount(a) || !isAmount(b) || toPaise(a) >= toPaise(b)) return all;
    q.ranges.push({ min: toPaise(a), max: toPaise(b) });
    return ' ';
  });

  for (const token of rest.split(/\s+/)) {
    if (new RegExp(`^${AMOUNT}$`).test(token) && isAmount(token)) {
      q.amounts.push({ raw: token.replace('₹', ''), paise: toPaise(token), digits: token.replace(/\.\d*$/, '').replace(/\D/g, ''), exact: /[₹.]/.test(token) });
    } else if (/[\p{L}\p{N}]/u.test(token)) q.words.push(token.replace(/^["'(]+|["'),]+$/g, ''));
  }
  q.words = [...new Set(q.words)].slice(0, 8);
  q.amounts = q.amounts.slice(0, 4);
  return q;
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/** The name is what was typed with a small typo ("amazn"), or a bank's shortened form of it ("GOOGLEWORKSP"). */
export function soundsLike(words: string[], name: string): boolean {
  const parts = name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const typed = words.join('').replace(/[^\p{L}\p{N}]/gu, '');
  const compact = parts.join('');
  if (compact.length >= 6 && typed.startsWith(compact)) return true;
  return words.length > 0 && words.every((w) => parts.some((p) => p.includes(w)
    || (w.length >= 4 && Math.abs(w.length - p.length) <= 2 && distance(w, p) <= (w.length >= 7 ? 2 : 1))));
}
