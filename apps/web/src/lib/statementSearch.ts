import type { StatementRow } from '@finobix/contracts';
import { parseSearch } from '@finobix/parsers';

const DAY = 86_400_000;
const istDay = (date: string) => Date.parse(`${date}T00:00:00+05:30`);

/** Rows with everything that was typed: merchant or reference words, amounts, amount ranges and dates. */
export function searchRows(rows: StatementRow[], text: string): StatementRow[] {
  if (!text.trim() || !rows.length) return rows;
  // "12 dec" without a year is the one this statement covers, not the latest one.
  const end = Math.max(...rows.map((r) => istDay(r.date))) + DAY - 1;
  const q = parseSearch(text, new Date(end));
  return rows.filter((r) => {
    const words = `${r.narration} ${r.ref ?? ''}`.toLowerCase();
    if (words.includes(q.raw)) return true;
    const at = istDay(r.date);
    return q.words.length + q.amounts.length + q.ranges.length + q.dates.length > 0
      && q.words.every((w) => words.includes(w))
      // "500" is ₹500.00 to ₹500.99 or a number in the text; "₹500" and "500.00" are that amount only.
      && q.amounts.every((a) => r.amountPaise === a.paise || r.foreignAmount?.amountMinor === a.paise
        || (!a.exact && (Math.floor(r.amountPaise / 100) * 100 === a.paise || (a.digits.length >= 3 && words.includes(a.digits)))))
      && q.ranges.every((x) => r.amountPaise >= (x.min ?? 0) && r.amountPaise <= (x.max ?? Infinity))
      && q.dates.every((d) => at >= d.from.getTime() && at < d.to.getTime());
  });
}
