import type { Collection, Db, Filter } from 'mongodb';
import { logger } from '../brainer/observe.js';
import type { MailMessage, MailType } from '../mail/models.js';
import { isTransientAi } from './ai.js';
import type { BillVerifier, VerifyAnswer } from './bill-verify.js';
import type { StatementCollections, StatementDoc, StoredRow } from './extractor.js';

/**
 * Finds the bill for each statement charge in the user's stored mail.
 * Pass A narrows the mailbox with indexes (date window by mail kind, amount, reference);
 * Pass B scores every candidate without AI and keeps all of them with their reasons;
 * Pass C asks the AI once per row and checks its answer against the mail before trusting it.
 * The user's choices are never overwritten, and everything can be re-run (recheck) or searched by hand.
 */

const DAY = 86_400_000;
export const SHOW_FROM = 30;
/** Candidates per AI call; a charge with more is checked in rounds, then a final round picks one. */
const AI_BATCH = 5;
/** Candidates a charge can take to the AI at all (best scores first). */
const AI_MAX_CANDIDATES = 30;
/** Bumped when the AI step changes, so every charge is checked again. */
const AI_STEP_VERSION = 'v2';
const RECHECK_AFTER_MS = 6 * 60 * 60_000;
const LEASE_MS = 10 * 60_000;
/** A statement whose matching failed is tried again after this, not after RECHECK_AFTER_MS. */
const RETRY_FAILED_MS = 15 * 60_000;
const AMOUNT_SLACK_PAISE = 100;

export type BillStatus = 'candidate' | 'confirmed' | 'rejected';
export type ProofKind = 'invoice_pdf' | 'receipt_mail' | 'payment_alert' | 'link_only' | 'mail';
export type Band = 'high' | 'medium' | 'low';

export type RowBill = {
  _id: string;
  userId: string;
  statementId: string;
  /** Stable across re-reads of the statement: date|amount|n-th identical row. */
  rowKey: string;
  rowIndex: number;
  mailId: string;
  attachmentId: string | null;
  attachmentName: string | null;
  link: string | null;
  proof: ProofKind;
  score: number;
  band: Band;
  reasons: string[];
  mail: { from: string; fromEmail: string; subject: string; date: Date; type: MailType | null };
  status: BillStatus;
  decidedBy: 'rules' | 'ai' | 'user';
  /** How it was found: automatic matching or the user's own mail search. */
  source: 'match' | 'search';
  ai: (Omit<VerifyAnswer, 'key'> & { checks: string[]; checkedAt: Date }) | null;
  updatedAt: Date;
};

export type RowMatchState = {
  checkedAt: Date;
  /** Pass A funnel for this row: mail in the date window → with the amount or reference → kept (score ≥ 30). */
  funnel: { inWindow: number; amountOrRef: number; kept: number };
  aiKey: string | null;
  aiError: string | null;
};

export type StatementBillMatch = {
  status: 'queued' | 'running' | 'done';
  claimUntil: Date | null;
  debitRows: number;
  withBill: number;
  withCandidates: number;
  error: string | null;
  updatedAt: Date;
  finishedAt: Date | null;
};

type MatchRow = StoredRow & { billMatch?: RowMatchState };
type MailLite = Pick<MailMessage, '_id' | 'from' | 'fromEmail' | 'subject' | 'date' | 'mailType' | 'attachments' | 'extract' | 'match' | 'textHead' | 'summary'>;

const MAIL_PROJECTION = { _id: 1, from: 1, fromEmail: 1, subject: 1, date: 1, mailType: 1, attachments: 1, extract: 1, match: 1, textHead: 1, summary: 1 } as const;
const NEVER_BILLS: MailType[] = ['otp_security', 'social', 'personal'];
const PRE_BILL_TYPES: MailType[] = ['bill', 'insurance', 'statement', 'tax_doc'];
const RECEIPT_TYPES: MailType[] = ['receipt', 'invoice', 'subscription'];
const GATEWAYS = /\b(?:raz|razorpay|payu|ebz|cybs|ccavenue|billdesk|paytm|phonepe|gpay|pg|www|com|in|india|pvt|ltd|private|limited|emi|upi|pos|ecom|retail|acc|the|and|si|auto)\b/gi;
const CITIES = /\b(?:mumbai|delhi|new delhi|gurgaon|gurugram|bangalore|bengaluru|pune|nashik|hyderabad|chennai|kolkata|noida|ahmedabad|san francisco|singapore|dublin|london)\b/gi;

export const bandOf = (score: number): Band => (score >= 80 ? 'high' : score >= 50 ? 'medium' : 'low');
const iso = (d: Date) => d.toISOString().slice(0, 10);
const dayOf = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** Stable keys for rows: re-reading a statement keeps the user's choices on the same charge. */
export function rowKeys(rows: Pick<StoredRow, 'date' | 'amountPaise' | 'direction'>[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = `${r.date}|${r.direction}|${r.amountPaise}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}|${n}`;
  });
}

/** Merchant words from a statement narration, without gateways, cities, numbers and tax noise. */
export function merchantTokens(narration: string): string[] {
  return narration
    .replace(/\(ref#?[^)]*\)/gi, ' ')
    .replace(/[*/_.,:#()-]+/g, ' ')
    .replace(GATEWAYS, ' ').replace(CITIES, ' ')
    .split(/\s+/)
    .map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter((w) => w.length >= 4 && !/^\d+$/.test(w) && !['igst', 'cgst', 'sgst', 'rate', 'transaction', 'payment', 'charges', 'charge', 'fee', 'marketing', 'misc', 'store', 'services', 'utilities', 'miscellaneous', 'auto', 'autopay', 'standing', 'instruction'].includes(w))
    .slice(0, 4);
}

/** Words of a sender that can name a merchant ("bsnl" in ebill@bsnl.co.in); generic mailbox words are left out. */
const GENERIC_SENDER = new Set(['noreply', 'reply', 'mail', 'mailer', 'info', 'alert', 'alerts', 'india', 'service', 'services', 'support', 'team', 'billing',
  'bill', 'ebill', 'order', 'orders', 'notification', 'notifications', 'account', 'accounts', 'update', 'updates', 'customer', 'care', 'online', 'invoice', 'receipts']);
function senderWords(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !GENERIC_SENDER.has(w));
}

/**
 * The merchant word of the row this mail's sender matches. Statements glue words together ("BSNLLANDLI" for BSNL
 * landline), so a sender word inside a row word counts as well as the other way round.
 */
export function merchantHit(tokens: string[], sender: string): string | undefined {
  const words = senderWords(sender);
  return tokens.find((t) => words.some((w) => w.includes(t) || t.includes(w)));
}

/** Regex for senders whose address may contain one of these merchant words, glued words included (prefixes of 4+). */
function senderPattern(tokens: string[]): string {
  const parts = new Set<string>();
  for (const t of tokens) for (let n = 4; n <= t.length; n++) parts.add(t.slice(0, n).replace(/[^a-z0-9]/g, ''));
  return [...parts].filter(Boolean).join('|');
}

/** References in a row: its ref plus long digit tokens in the narration. */
export function rowRefs(row: Pick<StoredRow, 'ref' | 'narration'>): string[] {
  const refs = new Set<string>();
  if (row.ref && /\d{6,}/.test(row.ref)) refs.add(row.ref.toUpperCase().replace(/^0+(?=\d{8})/, ''));
  for (const m of row.narration.matchAll(/(?<!\d)(\d{8,22})(?!\d)/g)) refs.add(m[1].replace(/^0+(?=\d{8})/, ''));
  return [...refs];
}

/** Statement charges that belong together (base + GST on the same day) give extra amounts to look for. */
function amountVariants(row: StoredRow, sameDay: StoredRow[]): number[] {
  const out = new Set([row.amountPaise]);
  const tax = sameDay.filter((r) => r.index !== row.index && r.direction === 'debit' && /\b(?:igst|cgst|sgst|gst)\b/i.test(r.narration));
  if (!/\bgst\b/i.test(row.narration)) for (const t of tax) out.add(row.amountPaise + t.amountPaise);
  return [...out];
}

function windowFor(mail: Pick<MailLite, 'mailType' | 'subject'>): { before: number; after: number; preBill: boolean } {
  const preBill = (mail.mailType !== null && PRE_BILL_TYPES.includes(mail.mailType)) || /\b(?:due|premium|bill (?:for|generated)|emi)\b/i.test(mail.subject);
  return preBill ? { before: 35, after: 2, preBill } : { before: 1, after: 10, preBill };
}

export type Scored = Omit<RowBill, '_id' | 'userId' | 'statementId' | 'rowKey' | 'rowIndex' | 'status' | 'decidedBy' | 'source' | 'ai' | 'updatedAt'> & { refMatch: boolean; daysAfter: number };

/** Pass B: points for every signal, with the reasons in plain words. */
export function scoreCandidate(row: StoredRow, variants: number[], refs: string[], cardLast4: string | null, mail: MailLite): Scored {
  const reasons: string[] = [];
  let score = 0;
  const near = (list: number[] | undefined, slack: number) => (list ?? []).some((a) => variants.some((v) => Math.abs(a - v) <= slack));
  const exact = (list: number[] | undefined) => (list ?? []).some((a) => variants.includes(a));

  const mailRefs = new Set(mail.match?.refs ?? []);
  const refMatch = refs.some((r) => mailRefs.has(r) || mail.extract?.reference?.toUpperCase() === r || mail.extract?.invoiceNo?.toUpperCase() === r);
  if (refMatch) { score += 60; reasons.push('Same reference number'); }

  const pdf = (mail.match?.attachmentAmounts ?? []).find((a) => exact(a.amounts)) ?? (mail.match?.attachmentAmounts ?? []).find((a) => near(a.amounts, AMOUNT_SLACK_PAISE));
  const bodyExact = exact(mail.match?.amounts) || (mail.extract?.amountPaise != null && variants.includes(mail.extract.amountPaise));
  if (pdf && exact(pdf.amounts)) { score += 35; reasons.push('Same amount in the attached PDF'); }
  else if (bodyExact) { score += 30; reasons.push('Same amount in the mail'); }
  else if (pdf || near(mail.match?.amounts, AMOUNT_SLACK_PAISE)) { score += 15; reasons.push('Amount within ₹1'); }

  const last4 = new Set(mail.match?.last4 ?? []);
  if (cardLast4 && last4.size) {
    if (last4.has(cardLast4)) { score += 20; reasons.push(`Mentions card ··${cardLast4}`); }
    else { score -= 40; reasons.push(`Mentions a different card (··${[...last4][0]})`); }
  }

  const tokens = merchantTokens(row.narration);
  const haystack = `${mail.match?.domain ?? ''} ${mail.fromEmail} ${mail.from} ${mail.extract?.merchant ?? ''}`.toLowerCase();
  const hit = merchantHit(tokens, haystack);
  if (hit) { score += 20; reasons.push(`Merchant "${hit}" matches the sender`); }

  const daysAfter = Math.round((mail.date.getTime() - dayOf(row.date)) / DAY);
  const dateScore = Math.max(0, 10 - Math.max(0, Math.abs(daysAfter) - 1));
  score += dateScore;
  reasons.push(daysAfter === 0 ? 'Mail on the same day' : `Mail ${Math.abs(daysAfter)} day${Math.abs(daysAfter) === 1 ? '' : 's'} ${daysAfter > 0 ? 'after' : 'before'} the charge`);

  const stored = mail.attachments.find((a) => a.id === pdf?.id) ?? mail.attachments.find((a) => a.status === 'stored' && /pdf/i.test(`${a.mimeType} ${a.filename}`));
  const link = mail.match?.links[0] ?? null;
  let proof: ProofKind = 'mail';
  if (stored && (pdf || mail.mailType === 'invoice' || mail.mailType === 'receipt')) { proof = 'invoice_pdf'; score += 10; }
  else if (mail.mailType && RECEIPT_TYPES.includes(mail.mailType)) { proof = 'receipt_mail'; score += 6; }
  else if (link) { proof = 'link_only'; score += 3; }
  else if (mail.mailType === 'card_alert' || mail.mailType === 'bank_alert') { proof = 'payment_alert'; score += 1; }

  score = Math.max(0, Math.min(100, score));
  return {
    mailId: mail._id, attachmentId: proof === 'invoice_pdf' ? stored!.id : null, attachmentName: proof === 'invoice_pdf' ? stored!.filename : null,
    link, proof, score, band: bandOf(score), reasons,
    mail: { from: mail.from, fromEmail: mail.fromEmail, subject: mail.subject, date: mail.date, type: mail.mailType },
    refMatch, daysAfter,
  };
}

export type BillCollections = { bills: Collection<RowBill> };

export async function billCollections(db: Db): Promise<BillCollections> {
  const bills = db.collection<RowBill>('statement_row_bills');
  await Promise.all([
    bills.createIndex({ statementId: 1, rowKey: 1, score: -1 }),
    bills.createIndex({ userId: 1, mailId: 1, status: 1 }),
  ]);
  return { bills };
}

export class BillMatcher {
  private readonly mail: Collection<MailMessage>;

  constructor(
    db: Db,
    private readonly c: StatementCollections & BillCollections,
    private readonly verifier: BillVerifier | null,
  ) {
    this.mail = db.collection<MailMessage>('mail_messages');
  }

  /** Pass A + B for one row: every candidate with its score, nothing saved. */
  async candidates(doc: StatementDoc, row: StoredRow, rows: StoredRow[], window?: { from?: string; to?: string; q?: string; amountPaise?: number }) {
    const d = dayOf(row.date);
    const variants = window?.amountPaise ? [window.amountPaise] : amountVariants(row, rows.filter((r) => r.date === row.date));
    const refs = rowRefs(row);
    const from = window?.from ? dayOf(window.from) : d - 35 * DAY;
    const to = window?.to ? dayOf(window.to) + DAY : d + 11 * DAY;
    const dateRange = { $gte: new Date(from), $lt: new Date(to) };
    const amountRange = variants.map((v) => ({ 'match.amounts': { $elemMatch: { $gte: v - AMOUNT_SLACK_PAISE, $lte: v + AMOUNT_SLACK_PAISE } } }));
    const extractRange = variants.map((v) => ({ 'extract.amountPaise': { $gte: v - AMOUNT_SLACK_PAISE, $lte: v + AMOUNT_SLACK_PAISE } }));
    const tokens = merchantTokens(row.narration);
    const base: Filter<MailMessage> = { userId: doc.userId, mailType: { $nin: NEVER_BILLS } };

    const searching = !!window;
    const queries: Promise<MailLite[]>[] = [];
    if (window?.q) {
      const words = window.q;
      queries.push((this.mail.find({ ...base, date: dateRange, $text: { $search: words } } as Filter<MailMessage>, { projection: MAIL_PROJECTION, limit: 50 }).toArray() as Promise<MailLite[]>)
        .catch((error: unknown) => {
          // Without the mail text index (mail store off), match the words in subject and sender instead.
          if (!/text index required/i.test(error instanceof Error ? error.message : '')) throw error;
          const pattern = words.split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
          return this.mail.find({ ...base, date: dateRange, $or: [{ subject: { $regex: pattern, $options: 'i' } }, { from: { $regex: pattern, $options: 'i' } }] }, { projection: MAIL_PROJECTION, limit: 50 }).toArray() as Promise<MailLite[]>;
        }));
    }
    if (!window?.q || window.amountPaise) {
      queries.push(this.mail.find({ ...base, date: dateRange, $or: [...amountRange, ...extractRange] }, { projection: MAIL_PROJECTION, limit: 100 }).toArray() as Promise<MailLite[]>);
    }
    if (refs.length) queries.push(this.mail.find({ ...base, 'match.refs': { $in: refs } }, { projection: MAIL_PROJECTION, limit: 20 }).toArray() as Promise<MailLite[]>);
    // No amount match (foreign currency, split payments): the merchant's own mail near the date, low confidence.
    if (!searching && tokens.length) {
      queries.push(this.mail.find({
        ...base, date: { $gte: new Date(d - DAY), $lt: new Date(d + 6 * DAY) },
        fromEmail: { $regex: senderPattern(tokens), $options: 'i' },
      }, { projection: MAIL_PROJECTION, limit: 20 }).toArray() as Promise<MailLite[]>);
    }
    const found = new Map<string, MailLite>();
    for (const list of await Promise.all(queries)) for (const m of list) found.set(m._id, m);

    const inWindow = searching ? found.size : await this.mail.countDocuments({ ...base, date: { $gte: new Date(d - DAY), $lt: new Date(d + 11 * DAY) } }, { limit: 100_000 });
    const scored: Scored[] = [];
    for (const m of found.values()) {
      const s = scoreCandidate(row, variants, refs, doc.extraction?.meta?.accountLast4 ?? null, m);
      if (!searching && !s.refMatch) {
        // A receipt cannot arrive before the charge (1 day of posting slack); a bill can come up to 35 days before.
        const w = windowFor(m);
        if (s.daysAfter < -w.before || s.daysAfter > w.after) continue;
      }
      scored.push(s);
    }
    scored.sort((a, b) => b.score - a.score);
    return { scored, funnel: { inWindow, amountOrRef: found.size, kept: scored.filter((s) => s.score >= SHOW_FROM).length } };
  }

  /** Matches one row and saves the result. The user's own decisions are kept as they are. */
  async matchRow(doc: StatementDoc, row: MatchRow, rows: StoredRow[], key: string, options: { forceAi?: boolean; skipAi?: boolean } = {}) {
    const now = new Date();
    if (row.direction !== 'debit') return;
    const existing = await this.c.bills.find({ statementId: doc._id, rowKey: key }).toArray();
    const userDecided = new Map(existing.filter((b) => b.decidedBy === 'user').map((b) => [b.mailId, b]));
    // A mail confirmed as the bill of another charge is not offered again.
    const takenElsewhere = new Set<string>();

    const { scored, funnel } = await this.candidates(doc, row, rows);
    const kept = scored.filter((s) => s.score >= SHOW_FROM || userDecided.has(s.mailId));
    if (kept.length) {
      for (const b of await this.c.bills.find(
        { userId: doc.userId, status: 'confirmed', mailId: { $in: kept.map((k) => k.mailId) }, $nor: [{ statementId: doc._id, rowKey: key }] },
        { projection: { mailId: 1 } },
      ).toArray()) takenElsewhere.add(b.mailId);
    }

    const fresh = kept.filter((s) => !takenElsewhere.has(s.mailId));
    const keepIds = new Set(fresh.map((s) => s.mailId));
    // Drop old automatic candidates that no longer qualify; user decisions stay.
    await this.c.bills.deleteMany({ statementId: doc._id, rowKey: key, decidedBy: { $ne: 'user' }, mailId: { $nin: [...keepIds] } });

    const previous = new Map(existing.map((b) => [b.mailId, b]));
    for (const s of fresh) {
      const old = previous.get(s.mailId);
      const user = userDecided.get(s.mailId);
      const { refMatch, daysAfter, ...fields } = s;
      void daysAfter;
      const status: BillStatus = user ? user.status : refMatch && s.score >= 80 ? 'confirmed' : old?.decidedBy === 'ai' ? old.status : 'candidate';
      const decidedBy = user ? 'user' : refMatch && s.score >= 80 ? 'rules' : old?.decidedBy === 'ai' ? 'ai' : 'rules';
      await this.c.bills.updateOne(
        { _id: `${doc._id}:${key}:${s.mailId}` },
        {
          $set: { ...fields, userId: doc.userId, statementId: doc._id, rowKey: key, rowIndex: row.index, status, decidedBy, updatedAt: now },
          $setOnInsert: { source: 'match', ai: null },
        },
        { upsert: true },
      );
    }

    let aiError: string | null = null;
    let aiKey = row.billMatch?.aiKey ?? null;
    const forAi = fresh.filter((s) => s.score >= SHOW_FROM).slice(0, AI_MAX_CANDIDATES);
    const hasUserConfirmed = [...userDecided.values()].some((b) => b.status === 'confirmed');
    const nextKey = `${AI_STEP_VERSION}|${forAi.map((s) => `${s.mailId}:${s.score}`).sort().join(',')}`;
    if (!options.skipAi && this.verifier && forAi.length && !hasUserConfirmed && (options.forceAi || nextKey !== aiKey)) {
      try {
        await this.verifyRow(doc, row, key, forAi);
        aiKey = nextKey;
      } catch (error) {
        aiError = error instanceof Error ? error.message.slice(0, 200) : 'AI check failed';
        if (!isTransientAi(error)) aiKey = nextKey;
      }
    }
    await this.c.rows.updateOne({ _id: row._id }, { $set: { billMatch: { checkedAt: now, funnel, aiKey, aiError } } as never });
  }

  /**
   * Pass C, in stages: every candidate is checked by the AI in rounds of AI_BATCH; the ones it calls the same payment and
   * whose answer passes the checks against the mail go to a final round that picks exactly one. That one is confirmed
   * (when it is real proof: invoice, receipt or order), everything else keeps its verdict. Result: one bill or none.
   */
  private async verifyRow(doc: StatementDoc, row: StoredRow, key: string, forAi: Scored[]) {
    const mails = new Map((await this.mail.find({ _id: { $in: forAi.map((s) => s.mailId) }, userId: doc.userId }, { projection: MAIL_PROJECTION }).toArray() as MailLite[]).map((m) => [m._id, m]));
    const rowInput = { date: row.date, narration: row.narration, ref: row.ref, amountRupees: (row.amountPaise / 100).toFixed(2), cardLast4: doc.extraction?.meta?.accountLast4 ?? null };
    const ask = async (batch: Scored[], finalRound: boolean) => {
      const answers = await this.verifier!.verify(doc.userId, `${doc._id}:${row.index}`, {
        row: rowInput,
        finalRound,
        candidates: batch.map((s, i) => {
          const m = mails.get(s.mailId);
          return {
            key: String(i), score: s.score, reasons: s.reasons, from: s.mail.from, subject: s.mail.subject,
            mailDate: iso(s.mail.date), daysAfterRow: s.daysAfter,
            text: `${m?.summary ?? ''}\n${m?.extract ? JSON.stringify({ amount: m.extract.amountPaise, merchant: m.extract.merchant, invoiceNo: m.extract.invoiceNo, date: m.extract.txnDate }) : ''}\n${m?.textHead ?? ''}`.slice(0, 2500),
          };
        }),
      });
      return answers.map((a) => ({ a, s: batch[Number(a.key)] })).filter((x) => x.s);
    };
    /** What in the AI's answer the mail does not back up; empty = the answer holds. */
    const checksFor = (a: VerifyAnswer, s: Scored) => {
      const checks: string[] = [];
      const m = mails.get(s.mailId);
      const amounts = new Set([...(m?.match?.amounts ?? []), ...(m?.extract?.amountPaise ? [m.extract.amountPaise] : [])]);
      if (a.amountShown !== null) {
        const shown = Math.round(a.amountShown * 100);
        if (!amounts.has(shown)) checks.push(`The amount the AI read (₹${a.amountShown}) is not printed in the mail`);
        else if (Math.abs(shown - row.amountPaise) > AMOUNT_SLACK_PAISE && !s.reasons.includes('Same amount in the mail') && !s.reasons.includes('Same amount in the attached PDF')) {
          checks.push(`Mail amount ₹${a.amountShown} differs from the charge`);
        }
      } else if (!s.refMatch && !s.reasons.some((r) => r.startsWith('Same amount'))) {
        checks.push('No amount for this charge was found in the mail');
      }
      if (a.invoiceDate && m) {
        const w = windowFor(m);
        const days = Math.round((dayOf(a.invoiceDate) - dayOf(row.date)) / DAY);
        if (days < -Math.max(w.before, 30) || days > w.after + 5) checks.push(`Invoice date ${a.invoiceDate} is outside the window for this charge`);
      }
      return checks;
    };
    const verdicts = new Map<string, { a: VerifyAnswer; checks: string[] }>();
    const record = (list: { a: VerifyAnswer; s: Scored }[]) => {
      for (const { a, s } of list) verdicts.set(s.mailId, { a, checks: checksFor(a, s) });
    };

    // Rounds over all candidates, best scores first.
    for (let i = 0; i < forAi.length; i += AI_BATCH) record(await ask(forAi.slice(i, i + AI_BATCH), false));
    let finalists = forAi.filter((s) => { const v = verdicts.get(s.mailId); return v?.a.verdict === 'same_payment' && !v.checks.length; });
    // Final round(s) until one is left: the AI compares the finalists with each other.
    while (finalists.length > 1) {
      const round = finalists.slice(0, AI_BATCH);
      const answers = await ask(round, true);
      record(answers);
      const picked = answers.filter(({ a, s }) => a.verdict === 'same_payment' && !verdicts.get(s.mailId)!.checks.length).map(({ s }) => s);
      // Still more than one: the best score among the AI's picks; none picked: none of this round.
      const winner = picked.sort((x, y) => y.score - x.score)[0];
      finalists = [...(winner ? [winner] : []), ...finalists.slice(AI_BATCH)];
    }
    const winner = finalists[0] ?? null;
    const proofOk = (a: VerifyAnswer) => ['tax_invoice', 'invoice', 'receipt', 'order_confirmation'].includes(a.proofKind);

    const now = new Date();
    for (const s of forAi) {
      const v = verdicts.get(s.mailId);
      if (!v) continue;
      const isWinner = winner?.mailId === s.mailId;
      const confirm = isWinner && proofOk(v.a);
      // Losers of the final round are no longer "the same payment".
      const a = !isWinner && v.a.verdict === 'same_payment' ? { ...v.a, verdict: 'related' as const, reason: `${v.a.reason} (another mail was picked as the bill)` } : v.a;
      const { key: _k, ...verdict } = a;
      void _k;
      await this.c.bills.updateOne(
        { _id: `${doc._id}:${key}:${s.mailId}`, decidedBy: { $ne: 'user' } },
        { $set: { ai: { ...verdict, checks: v.checks, checkedAt: now }, status: confirm ? 'confirmed' : 'candidate', decidedBy: confirm ? 'ai' : 'rules', updatedAt: now } },
      );
    }
  }

  /** Matches every debit row of a statement and stores the coverage on the statement. */
  async matchStatement(doc: StatementDoc, options: { forceAi?: boolean } = {}) {
    const rows = await this.c.rows.find({ statementId: doc._id, userId: doc.userId }).sort({ index: 1 }).toArray() as MatchRow[];
    const keys = rowKeys(rows);
    const failures: string[] = [];
    // Phase 1, no AI: every charge gets its candidates and scores saved at once, so nothing waits on the AI queue.
    // Phase 2: the AI checks rows with candidates. One row failing never stops the others.
    for (const skipAi of [true, false]) {
      if (!skipAi && !this.verifier) break;
      for (const [i, row] of rows.entries()) {
        if (row.direction !== 'debit') continue;
        try {
          const fresh = skipAi ? row : (await this.c.rows.findOne({ _id: row._id }) as MatchRow | null) ?? row;
          await this.matchRow(doc, fresh, rows, keys[i], { ...options, skipAi });
        } catch (error) {
          const reason = error instanceof Error ? error.message.slice(0, 200) : 'unknown error';
          logger.warn({ event: 'statement_bill_row_failed', statementId: doc._id, row: row.index, reason });
          if (skipAi) failures.push(`Row ${row.index + 1}: ${reason}`);
        }
        await this.c.documents.updateOne({ _id: doc._id }, { $set: { 'billMatch.claimUntil': new Date(Date.now() + LEASE_MS) } as never });
      }
      if (skipAi) {
        // Coverage after the rules pass, shown while the AI checks run.
        await this.c.documents.updateOne({ _id: doc._id }, { $set: { ...Object.fromEntries(Object.entries(await this.coverage(doc._id, rows, keys)).map(([k, v]) => [`billMatch.${k}`, v])), 'billMatch.updatedAt': new Date() } as never });
      }
    }
    if (failures.length) throw new Error(`${failures.length} charge${failures.length === 1 ? '' : 's'} could not be matched (${failures[0]})`);
    return this.coverage(doc._id, rows, keys);
  }

  async coverage(statementId: string, rows: StoredRow[], keys = rowKeys(rows)) {
    const debitKeys = new Set(rows.flatMap((r, i) => (r.direction === 'debit' ? [keys[i]] : [])));
    const bills = await this.c.bills.find({ statementId, status: { $ne: 'rejected' }, score: { $gte: 0 } }, { projection: { rowKey: 1, status: 1, score: 1, decidedBy: 1 } }).toArray();
    const withBill = new Set(bills.filter((b) => b.status === 'confirmed').map((b) => b.rowKey));
    const withCandidates = new Set(bills.filter((b) => b.score >= SHOW_FROM || b.decidedBy === 'user').map((b) => b.rowKey));
    return {
      debitRows: debitKeys.size,
      withBill: [...withBill].filter((k) => debitKeys.has(k)).length,
      withCandidates: [...withCandidates].filter((k) => debitKeys.has(k) && !withBill.has(k)).length,
    };
  }

  /**
   * Claims one statement that needs matching: never matched, asked for (recheck), or last matched
   * over 6 hours ago (new mail may have been read since). Returns false when there is nothing to do.
   */
  async runOnce(): Promise<boolean> {
    const now = new Date();
    const doc = await this.c.documents.findOneAndUpdate(
      {
        saved: true,
        'extraction.status': { $in: ['verified', 'needs_review'] },
        $and: [
          { $or: [{ 'billMatch.claimUntil': null }, { 'billMatch.claimUntil': { $lte: now } }, { billMatch: { $exists: false } }] },
          { $or: [{ billMatch: { $exists: false } }, { 'billMatch.status': 'queued' }, { 'billMatch.finishedAt': { $lt: new Date(now.getTime() - RECHECK_AFTER_MS) } }, { 'billMatch.error': { $type: 'string' }, 'billMatch.finishedAt': { $lt: new Date(now.getTime() - RETRY_FAILED_MS) } }] },
        ],
      } as Filter<StatementDoc>,
      { $set: { 'billMatch.status': 'running', 'billMatch.claimUntil': new Date(now.getTime() + LEASE_MS), 'billMatch.updatedAt': now } as never },
      { returnDocument: 'after' },
    );
    if (!doc) return false;
    try {
      const coverage = await this.matchStatement(doc);
      await this.c.documents.updateOne({ _id: doc._id }, {
        $set: { billMatch: { status: 'done', claimUntil: null, ...coverage, error: null, updatedAt: new Date(), finishedAt: new Date() } } as never,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 200) : 'Matching failed';
      logger.warn({ event: 'statement_bill_match_failed', statementId: doc._id, reason: message });
      await this.c.documents.updateOne({ _id: doc._id }, {
        $set: { 'billMatch.status': 'done', 'billMatch.claimUntil': null, 'billMatch.error': message, 'billMatch.finishedAt': new Date() } as never,
      });
    }
    return true;
  }
}
