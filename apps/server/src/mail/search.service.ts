import type { ItrSourceAmount } from '@finobix/contracts';
import type { Filter } from 'mongodb';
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

export type StatementPayment = { amountPaise: number; date: string; text: string };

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

  async bodyAmounts(userId: string, mailIds: string[]) {
    const amounts = new Map<string, ItrSourceAmount>();
    if (!mailIds.length) return amounts;
    const messages = await this.c.messages.find({
      userId, _id: { $in: mailIds }, 'extract.amountGrounded': true,
      'extract.attachmentsRead': { $size: 0 }, 'extract.fromImages': false,
    }, { projection: { 'extract.amountPaise': 1, 'extract.foreignAmount': 1 } }).toArray();
    for (const { _id, extract } of messages) {
      if (extract && (extract.amountPaise != null || extract.foreignAmount)) {
        amounts.set(_id, { amountPaise: extract.amountPaise ?? null, foreignAmount: extract.foreignAmount ?? null });
      }
    }
    return amounts;
  }

  extractedMessage(userId: string, accountId: string, gmailId: string) {
    return this.c.messages.findOne({ userId, accountId, gmailId, 'extract.amountGrounded': true, 'extract.fromImages': { $ne: true } });
  }

  /** Finds the best grounded candidate per payment with one indexed query for the whole batch. */
  async statementPayments(userId: string, payments: StatementPayment[], eligible: (message: MailMessage, sameDay: boolean) => boolean, shouldYield?: () => Promise<boolean>) {
    if (!payments.length) return [];
    const rowsByDay = new Map<string, number[]>();
    const searches = payments.map((payment, i) => {
      const date = dayMs(payment.date);
      for (let offset = -7; offset <= 3; offset++) {
        const day = ymd(date + offset * DAY);
        const rows = rowsByDay.get(day) ?? [];
        rows.push(i);
        rowsByDay.set(day, rows);
      }
      const tolerance = Math.max(100, Math.round(payment.amountPaise * 0.005));
      return {
        'extract.amountPaise': { $gte: payment.amountPaise - tolerance, $lte: payment.amountPaise + tolerance },
        'extract.txnDate': { $gte: ymd(date - 7 * DAY), $lte: ymd(date + 3 * DAY) },
      };
    });
    const terms = payments.map(payment => narrationTerms(payment.text));
    const best = new Map<number, { message: MailMessage; score: number }>();
    const found = this.c.messages.find({
      userId, 'extract.amountGrounded': true, 'extract.fromImages': { $ne: true }, 'extract.direction': { $ne: 'credit' }, $or: searches,
    }).batchSize(100);
    for await (const message of found) {
      if (await shouldYield?.()) break;
      const extract = message.extract!;
      if (extract.amountPaise === null) continue;
      const content = new Set([message.subject, message.fromEmail, extract.title, extract.merchant, extract.reference, extract.summary]
        .filter(Boolean).join(' ').toLowerCase().split(/[^a-z0-9]+/));
      for (const i of rowsByDay.get(extract.txnDate) ?? []) {
        const row = payments[i];
        const days = Math.abs(dayMs(row.date) - dayMs(extract.txnDate)) / DAY;
        const diff = Math.abs(row.amountPaise - extract.amountPaise);
        if (!eligible(message, days === 0 && diff === 0)) continue;
        const merchant = terms[i].some(term => content.has(term));
        if (diff === 0 ? !merchant && days > 3 : !merchant || diff > Math.max(100, row.amountPaise * 0.005)) continue;
        const score = (diff === 0 ? 50 : 40) + (merchant ? 20 : 0) + 3 * (10 - days);
        const previous = best.get(i);
        if (!previous || score > previous.score || (score === previous.score && message._id < previous.message._id)) best.set(i, { message, score });
      }
    }
    return [...new Map([...best.values()].map(({ message }) => [message._id, message])).values()];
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
