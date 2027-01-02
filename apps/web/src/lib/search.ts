import { parseRupeesToPaise } from './money';

/** What to mark in the results. The server decides what matches; this only reads the same text for words and amounts. */
export interface SearchMarks {
  words: string[];
  amounts: { paise: number; digits: string }[];
}

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const NUMBER = '₹?\\d[\\d,]*(?:\\.\\d{1,2})?';
/** Dates and amount ranges name no text to mark. */
const DATES_AND_RANGES = new RegExp(
  [
    '\\d{4}-\\d{1,2}-\\d{1,2}',
    '\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}',
    `\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:,?\\s+20\\d{2})?`,
    `${MONTH}(?:\\s+\\d{1,2}(?:st|nd|rd|th)?)?(?:,?\\s+20\\d{2})?`,
    `(?:>=?|<=?|above|over|below|under)\\s*${NUMBER}`,
    `${NUMBER}\\s*(?:-|–|to)\\s*${NUMBER}`,
  ].map((p) => `(?<!\\S)${p}(?!\\S)`).join('|'),
  'gi',
);

export function readSearch(raw: string): SearchMarks {
  const text = raw.trim().replace(/(?:₹|\brs\.?|\binr)\s*(?=\d)/gi, '₹');
  // The whole text may also be (part of) a merchant's name.
  const words = new Set(text.length > 1 ? [raw.trim()] : []);
  const amounts: SearchMarks['amounts'] = [];
  for (const token of text.replace(DATES_AND_RANGES, ' ').split(/\s+/)) {
    const word = token.replace(/^["'(]+|["'),]+$/g, '');
    if (new RegExp(`^${NUMBER}$`).test(word)) {
      const amount = parseRupeesToPaise(word);
      const digits = word.replace(/\.\d*$/, '').replace(/\D/g, '');
      if (amount.ok && digits.length <= 9) amounts.push({ paise: amount.paise, digits });
      words.add(word.replace('₹', ''));
    } else if (word.length > 1) words.add(word);
  }
  return { words: [...words], amounts };
}
