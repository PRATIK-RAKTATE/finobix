/**
 * Reads the text answers of free decision models. They only quote text from the message (the provider refuses
 * number and date questions with a 400), so amounts and dates are worked out here. Unclear text gives null, never a guess.
 */
type Answers = Record<string, Record<string, unknown> | undefined>;

export const textQuestion = (instructions: string) => ({ type: 'extract_text', instructions });

/** A choice, because a quoted "$" is not a currency code. OTHER is not a real code, so that amount is never saved as rupees. */
export const currencyQuestion = {
  type: 'choice', instructions: 'Currency of the final total. If both rupees and a foreign amount are shown, choose INR.',
  criteria: {
    INR: 'Indian rupees (₹, Rs, INR), or no currency shown', USD: 'US dollars ($)', EUR: 'Euros (€)', GBP: 'British pounds (£)', AED: 'UAE dirhams',
    SGD: 'Singapore dollars', AUD: 'Australian dollars', CAD: 'Canadian dollars', JPY: 'Japanese yen (¥)', OTHER: 'Any other currency',
  },
};

const squash = (s: string) => s.replace(/\s+/g, '').toLowerCase();

/** The quoted answer, only if it really is in the message: the rules sent along contain example values. */
export function quoted(answers: Answers, name: string, source: string, max = 120): string | null {
  const value = answers[name]?.value;
  if (typeof value !== 'string' || !value.trim() || !squash(source).includes(squash(value))) return null;
  return value.trim().slice(0, max);
}

const RUPEES = /₹|\brs\b|\brs\.|\brs(?=\d)|\binr|rupee/i;
const FOREIGN = /[$€£¥]|\b(?:usd|eur|gbp|aed|sgd|aud|cad|jpy|chf)/i;

/** One plain amount, or null when there are several numbers, a word like "lakh", or a sign of another currency than the chosen one (when one was chosen). */
export function quotedAmount(text: string | null, currency?: unknown): number | null {
  if (!text || (currency !== undefined && (currency === 'INR' ? FOREIGN : RUPEES).test(text))) return null;
  if (/\d\s*(?:k|l|m|cr|mn|bn|lacs?|lakhs?|crores?|thousand|million|billion)\b/i.test(text)) return null;
  const numbers = text.match(/\d[\d.,]*/g) ?? [];
  const number = numbers[0]?.replace(/[.,]+$/, '');
  if (numbers.length !== 1 || !number || !/^(?:\d+|\d{1,3}(?:,\d{2,3})*,\d{3})(?:\.\d{1,2})?$/.test(number)) return null;
  return Number(number.replace(/,/g, ''));
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';

/** YYYY-MM-DD, or null when there is no full, real date. Numbers are read day first, as Indian banks write them. */
export function quotedDate(text: string | null): string | null {
  if (!text) return null;
  let m: RegExpExecArray | null;
  let parts: [string, string | number, string] | undefined;
  if ((m = /(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(text))) parts = [m[1]!, m[2]!, m[3]!];
  else if ((m = /(?<!\d)(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(text))) parts = [m[3]!, m[2]!, m[1]!];
  else if ((m = new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[\\s,-]*${MONTH}[\\s.,'-]*(\\d{4}|\\d{2})(?![\\d:])`, 'i').exec(text))) parts = [m[3]!, MONTHS.indexOf(m[2]!.toLowerCase()) + 1, m[1]!];
  else if ((m = new RegExp(`\\b${MONTH}[\\s.-]*(\\d{1,2})(?:st|nd|rd|th)?[\\s,-]+(\\d{4})(?!\\d)`, 'i').exec(text))) parts = [m[3]!, MONTHS.indexOf(m[1]!.toLowerCase()) + 1, m[2]!];
  if (!parts) return null;
  const [year, month, day] = [Number(parts[0].length === 2 ? `20${parts[0]}` : parts[0]), Number(parts[1]), Number(parts[2])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : null;
}
