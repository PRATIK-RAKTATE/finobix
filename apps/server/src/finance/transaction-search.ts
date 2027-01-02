import { CATEGORIES, INSTITUTIONS } from '@finobix/constants';
import type { Filter } from 'mongodb';
import { escapeRegex, type SearchAmount, type SearchQuery } from '../shared/search-text.js';
import type { TransactionDoc } from './models.js';

export type CategoryName = { id: string; label: string };
/** Transactions whose mail has the words: in a PDF attachment, or anywhere in the mail. */
export type MailHits = { pdf: string[]; mail: string[] };
type Clause = Filter<TransactionDoc>;

const contains = (s: string) => ({ $regex: escapeRegex(s), $options: 'i' });
/** "50" also shows amounts this close to ₹50. */
const nearPaise = (paise: number) => Math.max(20_00, Math.round(paise * 0.2));
/** Amounts that start with these digits: 50 → 50.xx, 500-509.xx, 5000-5099.xx … */
const startsWith = (rupees: number): Clause[] => (rupees < 1 ? [] : Array.from({ length: 7 }, (_, k) => ({
  amountPaise: { $gte: rupees * 10 ** k * 100, $lt: (rupees + 1) * 10 ** k * 100 },
})));

function wordClause(word: string, categories: readonly CategoryName[]): Clause {
  const banks = INSTITUTIONS.filter((i) => i.name.toLowerCase().includes(word)).map((i) => i.code);
  const named = [...CATEGORIES, ...categories].filter((c) => c.label.toLowerCase().includes(word)).map((c) => c.id);
  return {
    $or: [
      { counterparty: contains(word) }, { note: contains(word) }, { reference: contains(word) }, { institution: contains(word) },
      ...(banks.length ? [{ institution: { $in: banks } }] : []),
      ...(named.length ? [{ categoryId: { $in: named } }] : []),
      ...(word.length >= 3 ? [{ channel: contains(word) }] : []),
    ],
  } as Clause;
}

const sameAmount = (a: SearchAmount): Clause[] => [{ amountPaise: a.paise }, { 'foreignAmount.amountMinor': a.paise }];
const near = (a: SearchAmount): Clause => ({ amountPaise: { $gte: Math.max(1, a.paise - nearPaise(a.paise)), $lte: a.paise + nearPaise(a.paise) } });

function amountClause(a: SearchAmount): Clause {
  if (a.exact) return { $or: sameAmount(a) };
  return {
    $or: [
      ...sameAmount(a), near(a), ...startsWith(Number(a.digits)),
      { counterparty: contains(a.raw) }, { note: contains(a.raw) },
      // Short numbers are inside almost every account and reference number.
      ...(a.digits.length >= 3 ? [{ accountLast4: contains(a.digits) }, { cardLast4: contains(a.digits) }] : []),
      ...(a.digits.length >= 4 ? [{ reference: contains(a.digits) }] : []),
    ],
  } as Clause;
}

/** Everything typed must match. The whole text is also tried as a merchant name, whatever it was read as. */
export function searchFilter(q: SearchQuery, categories: readonly CategoryName[], mail: MailHits): Clause {
  const all: Clause[] = [
    ...q.amounts.map(amountClause),
    ...q.ranges.map((r): Clause => ({ amountPaise: { ...(r.min !== undefined ? { $gte: r.min } : { $gt: 0 }), ...(r.max !== undefined ? { $lte: r.max } : {}) } })),
    ...q.dates.map((d): Clause => ({ $or: [{ occurredAt: { $gte: d.from, $lt: d.to } }, { note: contains(d.raw) }] })),
  ];
  if (q.words.length) all.push({ $or: [{ $and: q.words.map((w) => wordClause(w, categories)) }, { _id: { $in: [...mail.pdf, ...mail.mail] } }] });
  return { $or: [{ counterparty: contains(q.raw) }, ...(all.length ? [{ $and: all }] : [])] };
}

/** Nothing matched: names that are nearly what was typed, and amounts close to an exact one. */
export function similarFilter(q: SearchQuery, names: string[]): Clause {
  return {
    $and: [
      ...(q.words.length ? [{ counterparty: { $in: names } }] : []),
      ...q.amounts.map((a) => ({ $or: [...sameAmount(a), near(a)] })),
      ...q.ranges.map((r) => ({ amountPaise: { $gte: r.min ?? 1, ...(r.max !== undefined ? { $lte: r.max } : {}) } })),
      ...q.dates.map((d) => ({ occurredAt: { $gte: d.from, $lt: d.to } })),
    ],
  } as Clause;
}

const TIER = 1e13;
/**
 * Lowest first, newest first within one rank. With an amount: exactly it, then that account or reference number, then
 * the closest amounts. Words only: found in a PDF attachment, then the rest.
 */
export function searchRank(q: SearchQuery, mail: MailHits): object {
  const a = q.amounts[0];
  if (!a) return q.words.length ? { $cond: [{ $in: ['$_id', mail.pdf] }, 0, TIER] } : { $literal: 0 };
  const off = { $abs: { $subtract: ['$amountPaise', a.paise] } };
  return {
    $switch: {
      branches: [
        { case: { $or: [{ $eq: ['$amountPaise', a.paise] }, { $eq: ['$foreignAmount.amountMinor', a.paise] }] }, then: 0 },
        { case: { $or: [{ $eq: ['$accountLast4', a.digits] }, { $eq: ['$cardLast4', a.digits] }, { $eq: ['$reference', a.digits] }] }, then: TIER },
      ],
      default: { $add: [2 * TIER, { $min: [off, TIER - 1] }] },
    },
  };
}
