import type { Filter } from 'mongodb';
import { escapeRegex, parseSearch } from '../shared/search-text.js';
import type { MailCollections, MailMessage } from './models.js';

const DAY = 86_400_000;

export type BillQuery = {
  /** Statement amount in paise (always rupees on an Indian statement). */
  amountPaise?: number;
  /** Statement date, YYYY-MM-DD. */
  date?: string;
  /** Narration / merchant / reference text from the statement row. */
  text?: string;
  /** Days before and after `date` to look in. */
  daysBefore?: number;
  daysAfter?: number;
  limit?: number;
};


export type BillCandidate = {
  message: MailMessage;
  score: number;
  /** exact / close: rupee amount matches · approximate: a foreign-currency bill near the date with matching text. */
  amountMatch: 'exact' | 'close' | 'approximate' | 'none';
  dayOffset: number | null;
  /** The merchant / reference text of the row was found in the mail. */
  textMatch: boolean;
  reasons: string[];
};

/** Mail the text index returns for one search, and mail one search lists. */
const MAX_HITS = 2000;
const MAX_FOUND = 2000;
const SHOWN_FIELDS = ['subject', 'from', 'fromEmail', 'summary', 'extract.title', 'extract.merchant', 'extract.invoiceNo', 'extract.reference', 'attachments.filename'];

const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (date: string) => Date.parse(`${date}T00:00:00Z`);

const GATEWAYS = new Set(['paytm', 'razorpay', 'phonepe', 'gpay', 'googlepay', 'bharatpe', 'cashfree', 'payu', 'billdesk', 'ccavenue', 'juspay', 'pinelabs', 'instamojo', 'easebuzz', 'mobikwik', 'amazonpay']);

/** Words worth searching for from a bank narration: drops UPI/NEFT noise, numbers and short tokens. */
export function withoutGateways(words: string[]): string[] {
  return words.filter(word => !word.split(' ').some(part => GATEWAYS.has(part)));
}

export function narrationTerms(text: string): string[] {
  const noise = new Set(['upi', 'neft', 'imps', 'rtgs', 'pos', 'ecom', 'txn', 'ref', 'payment', 'paid', 'to', 'from', 'by', 'via', 'ach', 'nach', 'debit', 'credit', 'card', 'bank', 'ltd', 'pvt', 'private', 'limited', 'india', 'inr', 'www', 'com', 'the', 'and', 'for']);
  const terms = [...new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !/^\d+$/.test(t) && !noise.has(t)))];
  // A payment company (Paytm, Razorpay…) is not the merchant: drop it when the narration names one.
  return withoutGateways(terms).slice(0, 8);
}

/**
 * Finds the stored mail most likely to be the bill or receipt behind a bank /
 * card statement row: same amount near the same date, with matching merchant
 * or reference text. Foreign-currency bills (a USD invoice paid by card) can't
 * match on the rupee amount, so they match on date and text and are marked approximate.
 */
export class MailSearch {
  constructor(private readonly c: MailCollections) {}

  /** Mail that has all these words, in its text or a PDF attachment; true = in a PDF. `within`: only these mails. */
  private async withWords(userId: string, words: string[], within?: string[]): Promise<Map<string, boolean>> {
    // Quoted: every word must be there. A mail just downloaded is only in the first index of mail_messages yet.
    const $text = { $search: words.map((w) => `"${w.replace(/["\\]/g, ' ').trim()}"`).join(' ') };
    const only = within ? { _id: { $in: within } } : {};
    const [indexed, fresh] = await Promise.all([
      this.c.searchText.aggregate<{ _id: string; pdf: boolean }>([
        { $match: { userId, ...only, $text } }, { $sort: { score: { $meta: 'textScore' } } }, { $limit: MAX_HITS },
        { $project: { pdf: { $and: words.map((w) => ({ $regexMatch: { input: '$pdf', regex: escapeRegex(w), options: 'i' } })) } } },
      ]).toArray(),
      this.c.messages.find({ userId, ...only, $text } as Filter<MailMessage>, { projection: { _id: 1 }, limit: MAX_HITS }).toArray(),
    ]);
    return new Map([...fresh.map((m): [string, boolean] => [m._id, false]), ...indexed.map((m): [string, boolean] => [m._id, m.pdf])]);
  }

  /** Transactions read from, or linked to, mail that has all these words. */
  async transactions(userId: string, words: string[]): Promise<{ pdf: string[]; mail: string[] }> {
    const hits = await this.withWords(userId, words);
    const found = { pdf: [] as string[], mail: [] as string[] };
    if (!hits.size) return found;
    const linked = await this.c.messages.find({ userId, _id: { $in: [...hits.keys()] }, 'posting.transactionId': { $type: 'string' } } as Filter<MailMessage>, { projection: { posting: 1 } }).toArray();
    for (const m of linked) found[hits.get(m._id) ? 'pdf' : 'mail'].push(m.posting!.transactionId!);
    return found;
  }

  /** Mail of `base` that matches the text, newest first, mail with the match in a PDF attachment before the rest. */
  async find(base: Filter<MailMessage> & { userId: string }, text: string): Promise<{ id: string; date: Date; pdf: boolean }[]> {
    const q = parseSearch(text);
    // Ranges and dates are words here: a mail's text says them as they were typed.
    const words = q.ranges.length || q.dates.length ? q.raw.split(/\s+/) : q.words;
    const amounts = q.ranges.length || q.dates.length ? [] : q.amounts;
    // With dates, the words are looked up only in mail of those dates: MAX_HITS of a common word could all be from other years.
    const within = base.date ? (await this.c.messages.find(base, { projection: { _id: 1 } }).toArray()).map((m) => m._id) : undefined;
    if (within && !within.length) return [];
    const [hits, ...numbers] = await Promise.all([words, ...amounts.map((a) => [a.raw])].map((w) => (w.length ? this.withWords(base.userId, w, within) : new Map<string, boolean>())));
    const all: object[] = amounts.map((a, i) => ({ $or: [{ 'match.amounts': a.paise }, { 'extract.amountPaise': a.paise }, { _id: { $in: [...numbers[i].keys()] } }] }));
    if (words.length) {
      // Also parts of words ("goog") in what the list shows.
      const shown = words.map((w) => ({ $or: SHOWN_FIELDS.map((f) => ({ [f]: { $regex: escapeRegex(w), $options: 'i' } })) }));
      all.push({ $or: [{ _id: { $in: [...hits.keys()] } }, { $and: shown }] });
    }
    if (!all.length) return [];
    const docs = await this.c.messages.find({ $and: [base, ...all] } as Filter<MailMessage>, { projection: { date: 1, 'match.attachmentAmounts': 1 }, sort: { date: -1, _id: -1 }, limit: MAX_FOUND }).toArray();
    const inPdf = (m: MailMessage) => !!hits.get(m._id) || numbers.some((n) => n.get(m._id)) || amounts.some((a) => m.match?.attachmentAmounts?.some((x) => x.amounts.includes(a.paise)));
    return docs.map((m) => ({ id: m._id, date: m.date, pdf: inPdf(m as MailMessage) })).sort((a, b) => Number(b.pdf) - Number(a.pdf));
  }

  async findBills(userId: string, q: BillQuery): Promise<BillCandidate[]> {
    const limit = Math.min(q.limit ?? 10, 50);
    const before = q.daysBefore ?? 7;
    const after = q.daysAfter ?? 3;
    const window = q.date
      ? { $gte: ymd(dayMs(q.date) - before * DAY), $lte: ymd(dayMs(q.date) + after * DAY) }
      : undefined;
    const base: Filter<MailMessage> = { userId, extract: { $ne: null }, ...(window ? { 'extract.txnDate': window } : {}) };
    const found = new Map<string, MailMessage>();

    if (q.amountPaise !== undefined) {
      const tolerance = Math.max(100, Math.round(q.amountPaise * 0.005));
      const byAmount = await this.c.messages
        .find({ ...base, 'extract.amountPaise': { $gte: q.amountPaise - tolerance, $lte: q.amountPaise + tolerance } }, { limit: 50 })
        .toArray();
      for (const m of byAmount) found.set(m._id, m);
    }

    const terms = q.text ? narrationTerms(q.text) : [];
    const textScore = new Map<string, number>();
    if (terms.length) {
      const byText = await this.c.messages
        .find({ ...base, $text: { $search: terms.join(' ') } } as Filter<MailMessage>, {
          projection: { score: { $meta: 'textScore' } },
          sort: { score: { $meta: 'textScore' } },
          limit: 50,
        })
        .toArray();
      for (const m of byText as (MailMessage & { score?: number })[]) {
        textScore.set(m._id, m.score ?? 0);
        if (!found.has(m._id)) {
          const { score: _s, ...rest } = m;
          found.set(m._id, rest as MailMessage);
        }
      }
    }

    // Nothing to match on but a date: bills from that window, newest first.
    if (q.amountPaise === undefined && !terms.length && window) {
      for (const m of await this.c.messages.find(base, { sort: { 'extract.txnDate': -1 }, limit }).toArray()) found.set(m._id, m);
    }

    const maxText = Math.max(1, ...textScore.values());
    const candidates: BillCandidate[] = [];
    for (const m of found.values()) {
      const e = m.extract!;
      const reasons: string[] = [];
      let score = 0;
      let amountMatch: BillCandidate['amountMatch'] = 'none';
      if (q.amountPaise !== undefined && e.amountPaise !== null) {
        const diff = Math.abs(e.amountPaise - q.amountPaise);
        if (diff === 0) {
          amountMatch = 'exact';
          score += 0.5;
          reasons.push('Same amount');
        } else if (diff <= Math.max(100, q.amountPaise * 0.005)) {
          amountMatch = 'close';
          score += 0.4;
          reasons.push(`Amount within ₹${(diff / 100).toFixed(2)}`);
        }
      } else if (q.amountPaise !== undefined && e.foreignAmount && textScore.has(m._id)) {
        amountMatch = 'approximate';
        score += 0.2;
        reasons.push(`Bill in ${e.foreignAmount.currency}; the rupee amount can't be compared exactly`);
      }
      let dayOffset: number | null = null;
      if (q.date) {
        dayOffset = Math.round((dayMs(q.date) - dayMs(e.txnDate)) / DAY);
        const span = dayOffset >= 0 ? before : after;
        score += 0.3 * Math.max(0, 1 - Math.abs(dayOffset) / Math.max(1, span + 1));
        reasons.push(dayOffset === 0 ? 'Same day' : `${Math.abs(dayOffset)} day${Math.abs(dayOffset) === 1 ? '' : 's'} ${dayOffset > 0 ? 'before' : 'after'} the statement date`);
      }
      const t = textScore.get(m._id);
      if (t !== undefined) {
        score += 0.2 * (t / maxText);
        reasons.push('Merchant or reference text matches');
      }
      if (q.amountPaise !== undefined && amountMatch === 'none' && t === undefined) continue;
      candidates.push({ message: m, score: Math.round(score * 1000) / 1000, amountMatch, dayOffset, textMatch: t !== undefined, reasons });
    }
    return candidates.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
