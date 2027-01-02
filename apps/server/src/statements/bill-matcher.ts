import type { Collection, Db, Filter } from 'mongodb';
import { logger } from '../brainer/observe.js';
import type { ForeignAmount } from '../finance/models.js';
import type { EmailAccount } from '../email/models.js';
import { EMAIL_SYNC_FLOOR } from '../email/services/sync.service.js';
import type { MailMessage, MailSyncState, MailType } from '../mail/models.js';
import type { MailSearch } from '../mail/search.service.js';
import { ApiError } from '../shared/http.js';
import type { AccountsService } from '../accounts/service.js';
import { merchantHit, merchantTokens, merchantWords } from '../shared/merchant.js';
import { escapeRegex } from '@finobix/parsers';
import { AiPausedError } from '../shared/ai-credits.js';
import { FreeAiIncompleteError } from '../shared/free-ai.js';
import { isTransientAi } from './ai.js';
import { assignBills } from './assign.js';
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
/** Mails that only name the merchant, suggested for a charge with nothing better. */
const MAX_TEXT_SUGGESTIONS = 5;
/** Mail further apart than this with the same number belongs to different billing cycles. */
const SAME_CYCLE_DAYS = 25;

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
  /** Merchant words of the charge; with the user's decisions it says which sender belongs to which merchant. */
  merchantKey?: string | null;
  /** split: one bill covers several charges · combined: several bills cover this charge. */
  group?: 'split' | 'combined' | null;
  /** Found only because the mail names the merchant: a suggestion for the user, never checked by AI, confirmed or assigned. */
  textOnly?: boolean;
  ai: (Omit<VerifyAnswer, 'key'> & { checks: string[]; checkedAt: Date }) | null;
  updatedAt: Date;
};

export type RowMatchState = {
  checkedAt: Date;
  /** Pass A funnel for this row: mail in the date window → with the amount or reference → kept (score ≥ 30). */
  funnel: { inWindow: number; amountOrRef: number; kept: number };
  /** Set when no mail for this charge can be there (see noEmailReason). */
  noEmail?: NoEmailReason | null;
  aiKey: string | null;
  aiError: string | null;
};

/** Why a charge cannot have a bill in the stored mail; it is then left out of the coverage. */
export type NoEmailReason = 'before_history' | 'no_mailbox' | 'still_downloading';

export type StatementBillMatch = {
  status: 'queued' | 'running' | 'done';
  claimUntil: Date | null;
  debitRows: number;
  withBill: number;
  withCandidates: number;
  /** Charges no stored mail could cover; not part of debitRows. */
  noEmail?: number;
  error: string | null;
  updatedAt: Date;
  finishedAt: Date | null;
};

type MatchRow = StoredRow & { billMatch?: RowMatchState };
type MailLite = Pick<MailMessage, '_id' | 'accountId' | 'from' | 'fromEmail' | 'subject' | 'date' | 'mailType' | 'attachments' | 'extract' | 'match' | 'textHead' | 'summary'>;

const MAIL_PROJECTION = { _id: 1, accountId: 1, from: 1, fromEmail: 1, subject: 1, date: 1, mailType: 1, attachments: 1, extract: 1, match: 1, textHead: 1, summary: 1 } as const;
const NEVER_BILLS: MailType[] = ['otp_security', 'social', 'personal'];
const PRE_BILL_TYPES: MailType[] = ['bill', 'insurance', 'statement', 'tax_doc'];
const RECEIPT_TYPES: MailType[] = ['receipt', 'invoice', 'subscription'];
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

/** Regex for senders whose address may contain one of these merchant words, glued words included (prefixes of 4+). */
function senderPattern(tokens: string[]): string {
  const parts = new Set<string>();
  for (const t of tokens) {
    // "ola" starts a word of the address (olacabs.com); it is not in "cola".
    if (t.length < 4) parts.add(`\\b${t}`);
    for (let n = 4; n <= t.length; n++) parts.add(t.slice(0, n).replace(/[^a-z0-9]/g, ''));
  }
  return [...parts].filter(Boolean).join('|');
}

/** Indian mobile number, alone or as a UPI ID ("9876543210@ybl"): names a person or shop, not a payment. */
const MOBILE = /^[6-9]\d{9}$/;

/** References in a row: its ref plus long digit tokens in the narration; never a phone number. */
export function rowRefs(row: Pick<StoredRow, 'ref' | 'narration'>): string[] {
  const refs = new Set<string>();
  if (row.ref && /\d{6,}/.test(row.ref)) refs.add(row.ref.toUpperCase().replace(/^0+(?=\d{8})/, ''));
  for (const m of row.narration.matchAll(/(?<!\d)(\d{8,22})(?!\d|(?:-\d+)?@)/g)) refs.add(m[1].replace(/^0+(?=\d{8})/, ''));
  return [...refs].filter((r) => !MOBILE.test(r));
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

/** What is known besides the charge itself. */
export type MatchContext = {
  /** Last 4 digits of the statement's account, its replaced cards and its debit cards. */
  digits: ReadonlySet<string>;
  /** Gmail mailboxes the user linked to the account: a hint, never a filter. */
  mailboxes: ReadonlySet<string>;
  /** Senders the user confirmed for this merchant before. */
  learnedSenders: ReadonlySet<string>;
  /** References that repeat every billing cycle: they name the merchant, not one payment. */
  customerNumbers: ReadonlySet<string>;
};

export const merchantKeyOf = (narration: string) => merchantWords(narration).join(' ') || null;

export type Scored = Omit<RowBill, '_id' | 'userId' | 'statementId' | 'rowKey' | 'rowIndex' | 'merchantKey' | 'group' | 'status' | 'decidedBy' | 'source' | 'ai' | 'updatedAt'> & {
  refMatch: boolean;
  daysAfter: number;
  /** The mail's date fits this charge (see windowFor). */
  inWindow: boolean;
  /** The mail states exactly this amount, in rupees or in the charge's own currency. */
  exactAmount: boolean;
  /** Reference, exact amount and date all agree: enough to confirm without AI. */
  provenByRules: boolean;
};

/** "USD 6.45", "$6.45", "6.45 USD" written in the mail. */
function printsForeign(text: string, f: ForeignAmount): boolean {
  const amount = (f.amountMinor / 10 ** f.decimals).toFixed(f.decimals).replace('.', '\\.');
  const symbol = { USD: 'US\\$|\\$', EUR: '€', GBP: '£' }[f.currency];
  const unit = symbol ? `(?:${f.currency}|${symbol})` : f.currency;
  return new RegExp(`${unit}\\s*${amount}(?![\\d.,]*\\d)|(?<![\\d.,])${amount}\\s*${unit}`, 'i').test(text.replace(/(\d),(?=\d{3})/g, '$1'));
}
const describeForeign = (f: ForeignAmount) => `${f.currency} ${(f.amountMinor / 10 ** f.decimals).toFixed(f.decimals)}`;

/** Pass B: points for every signal, with the reasons in plain words. */
export function scoreCandidate(
  row: StoredRow, variants: number[], refs: string[], mail: MailLite, { digits, mailboxes, learnedSenders, customerNumbers }: MatchContext,
): Scored {
  const reasons: string[] = [];
  let score = 0;
  const near = (list: number[] | undefined, slack: number) => (list ?? []).some((a) => !isForeignTotal(a) && variants.some((v) => Math.abs(a - v) <= slack));
  // "$500.00" is indexed as the number 500.00: in a bill that is in another currency it is not ₹500.
  const other = mail.extract?.amountPaise == null ? mail.extract?.foreignAmount : null;
  const isForeignTotal = (a: number) => !!other && a === other.amountMinor;
  const exact = (list: number[] | undefined) => (list ?? []).some((a) => variants.includes(a) && !isForeignTotal(a));

  const mailRefs = new Set(mail.match?.refs ?? []);
  const shared = refs.filter((r) => mailRefs.has(r) || mail.extract?.reference?.toUpperCase() === r || mail.extract?.invoiceNo?.toUpperCase() === r);
  const refMatch = shared.some((r) => !customerNumbers.has(r));
  const customerMatch = !refMatch && shared.length > 0;
  if (refMatch) { score += 60; reasons.push('Same reference number'); }
  else if (customerMatch) { score += 20; reasons.push('Same customer number'); }

  const pdf = (mail.match?.attachmentAmounts ?? []).find((a) => exact(a.amounts)) ?? (mail.match?.attachmentAmounts ?? []).find((a) => near(a.amounts, AMOUNT_SLACK_PAISE));
  const bodyExact = exact(mail.match?.amounts) || (mail.extract?.amountPaise != null && variants.includes(mail.extract.amountPaise));
  const own = row.foreignAmount;
  const foreignExact = !!own && ((mail.extract?.foreignAmount?.currency === own.currency && mail.extract.foreignAmount.amountMinor === own.amountMinor)
    || printsForeign(`${mail.subject}\n${mail.textHead}`, own));
  if (foreignExact) { score += 35; reasons.push(`Same foreign amount (${describeForeign(own!)})`); }
  else if (pdf && exact(pdf.amounts)) { score += 35; reasons.push('Same amount in the attached PDF'); }
  else if (bodyExact) { score += 30; reasons.push('Same amount in the mail'); }
  else if (pdf || near(mail.match?.amounts, AMOUNT_SLACK_PAISE)) { score += 15; reasons.push('Amount within ₹1'); }
  // The rupee value of a foreign charge moves with the exchange rate: a hint, never proof.
  else if (own && near(mail.match?.amounts, row.amountPaise * 0.05)) { score += 5; reasons.push('Rupee amount within 5%'); }

  const last4 = new Set(mail.match?.last4 ?? []);
  if (digits.size && last4.size) {
    const same = [...last4].find((d) => digits.has(d));
    if (same) { score += 20; reasons.push(`Mentions card ··${same}`); }
    else { score -= 40; reasons.push(`Mentions a different card (··${[...last4][0]})`); }
  }

  const tokens = merchantTokens(row.narration);
  const haystack = `${mail.match?.domain ?? ''} ${mail.fromEmail} ${mail.from} ${mail.extract?.merchant ?? ''}`.toLowerCase();
  const hit = merchantHit(tokens, haystack);
  if (hit) { score += 20; reasons.push(`Merchant "${hit}" matches the sender`); }

  if (learnedSenders.has(mail.fromEmail.toLowerCase())) { score += 15; reasons.push('You confirmed this sender for this merchant before'); }
  if (mailboxes.has(mail.accountId)) { score += 5; reasons.push('In the Gmail linked to this account'); }

  const daysAfter = Math.round((mail.date.getTime() - dayOf(row.date)) / DAY);
  const window = windowFor(mail);
  const inWindow = daysAfter >= -window.before && daysAfter <= window.after;
  const exactAmount = foreignExact || bodyExact || !!(pdf && exact(pdf.amounts));
  const provenByRules = exactAmount && inWindow && (refMatch || (customerMatch && daysAfter >= -SAME_CYCLE_DAYS));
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
  // Another card number in the mail (a saved card, a footer) lowers a bill of the same shop and amount, but never hides it.
  if (exactAmount && hit && inWindow) score = Math.max(score, SHOW_FROM);
  return {
    mailId: mail._id, attachmentId: proof === 'invoice_pdf' ? stored!.id : null, attachmentName: proof === 'invoice_pdf' ? stored!.filename : null,
    link, proof, score, band: bandOf(score), reasons,
    mail: { from: mail.from, fromEmail: mail.fromEmail, subject: mail.subject, date: mail.date, type: mail.mailType },
    refMatch, daysAfter, inWindow, exactAmount, provenByRules,
  };
}

/** One charge's part of the whole-statement plan. */
type RowPlan = {
  scored: Scored[];
  funnel: RowMatchState['funnel'];
  assigned: string | null;
  /** Bills assigned to other charges. */
  reserved: ReadonlySet<string>;
  /** Bills this charge and another could swap: left for the user. */
  contested: ReadonlySet<string>;
  noEmail: NoEmailReason | null;
};

export type BillCollections = { bills: Collection<RowBill> };

export async function billCollections(db: Db): Promise<BillCollections> {
  const bills = db.collection<RowBill>('statement_row_bills');
  await Promise.all([
    bills.createIndex({ statementId: 1, rowKey: 1, score: -1 }),
    bills.createIndex({ userId: 1, mailId: 1, status: 1 }),
    bills.createIndex({ userId: 1, merchantKey: 1, decidedBy: 1 }),
  ]);
  return { bills };
}

export class BillMatcher {
  private readonly mail: Collection<MailMessage>;
  private readonly mailboxes: Collection<EmailAccount>;
  private readonly syncs: Collection<MailSyncState>;
  /** Full text search of the stored mail, set once the mail module exists; without it subject and sender are searched. */
  mailSearch?: Pick<MailSearch, 'find'>;
  /** Suggest mail that only names the merchant, for charges without a candidate (BILL_TEXT_SUGGESTIONS). */
  textSuggestions = false;

  constructor(
    db: Db,
    private readonly c: StatementCollections & BillCollections,
    private readonly verifier: BillVerifier | null,
    private readonly accounts?: Pick<AccountsService, 'list' | 'linkOf'>,
    private readonly paused: () => Promise<boolean> = async () => false,
  ) {
    this.mail = db.collection<MailMessage>('mail_messages');
    this.mailboxes = db.collection<EmailAccount>('email_accounts');
    this.syncs = db.collection<MailSyncState>('mail_sync');
  }

  /** Account, mailbox and learned-sender hints for one charge. */
  private async context(doc: StatementDoc, row: StoredRow, refs: string[]): Promise<MatchContext> {
    const merchantKey = merchantKeyOf(row.narration);
    const [saved, decided, customerNumbers] = await Promise.all([
      this.accounts?.list(doc.userId) ?? [],
      merchantKey ? this.c.bills.find({ userId: doc.userId, merchantKey, decidedBy: 'user', status: { $in: ['confirmed', 'rejected'] } }, { projection: { status: 1, 'mail.fromEmail': 1 } }).toArray() : [],
      this.customerNumbers(doc.userId, refs),
    ]);
    const link = this.accounts?.linkOf(saved, doc);
    const account = link?.state === 'linked' ? saved.find((a) => a._id === link.financeAccountId) : undefined;
    const own = saved.filter((a) => account && (a._id === account._id || a.parentAccountId === account._id));
    // An add-on card's section names its own card.
    const printed = row.cardLast4 ?? doc.extraction?.meta?.accountLast4;
    const onOwnCard = !row.cardLast4 || own.some((a) => a.last4 === row.cardLast4 || a.olderLast4.includes(row.cardLast4!));
    const digits = new Set([...(printed ? [printed] : []), ...(onOwnCard ? own.flatMap((a) => [a.last4, ...a.olderLast4]) : [])]);
    // One rejection undoes one confirmation.
    const votes = new Map<string, number>();
    for (const b of decided) votes.set(b.mail.fromEmail.toLowerCase(), (votes.get(b.mail.fromEmail.toLowerCase()) ?? 0) + (b.status === 'confirmed' ? 1 : -1));
    return {
      digits, customerNumbers,
      mailboxes: new Set(account?.mailboxes.filter((m) => m.status === 'confirmed').map((m) => m.mailboxId)),
      learnedSenders: new Set([...votes].filter(([, n]) => n > 0).map(([sender]) => sender)),
    };
  }

  /** Scores one mail the user picked by hand. */
  async scoreOne(doc: StatementDoc, row: StoredRow, mail: MailLite): Promise<Scored> {
    const refs = rowRefs(row);
    return scoreCandidate(row, [row.amountPaise], refs, mail, await this.context(doc, row, refs));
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
    if (row.foreignAmount) extractRange.push({ 'extract.foreignAmount.currency': row.foreignAmount.currency, 'extract.foreignAmount.amountMinor': row.foreignAmount.amountMinor } as never);
    const tokens = merchantTokens(row.narration);
    const base = { userId: doc.userId, mailType: { $nin: NEVER_BILLS } };

    const ofAmount = { $or: [...amountRange, ...extractRange] };
    const foundInPdf = new Set<string>();

    const searching = !!window;
    const queries: Promise<MailLite[]>[] = [];
    if (window?.q) {
      // Everything must hold: the words, the dates and (unless any amount was asked for) the amount.
      queries.push(this.typed({ ...base, date: dateRange, ...(window.amountPaise ? ofAmount : {}) }, window.q, foundInPdf));
    } else {
      queries.push(this.mail.find({ ...base, date: dateRange, ...ofAmount }, { projection: MAIL_PROJECTION, limit: 100 }).toArray() as Promise<MailLite[]>);
    }
    if (refs.length && !window?.q) queries.push(this.mail.find({ ...base, 'match.refs': { $in: refs } }, { projection: MAIL_PROJECTION, limit: 20 }).toArray() as Promise<MailLite[]>);
    // No amount match (foreign currency, split payments): the merchant's own mail near the date, low confidence.
    if (!searching && tokens.length) {
      queries.push(this.mail.find({
        ...base, date: { $gte: new Date(d - DAY), $lt: new Date(d + 6 * DAY) },
        fromEmail: { $regex: senderPattern(tokens), $options: 'i' },
      }, { projection: MAIL_PROJECTION, limit: 20 }).toArray() as Promise<MailLite[]>);
    }
    const context = await this.context(doc, row, refs);
    if (!searching && context.learnedSenders.size) {
      queries.push(this.mail.find({ ...base, date: dateRange, fromEmail: { $in: [...context.learnedSenders] } }, { projection: MAIL_PROJECTION, limit: 20 }).toArray() as Promise<MailLite[]>);
    }
    const found = new Map<string, MailLite>();
    for (const list of await Promise.all(queries)) for (const m of list) found.set(m._id, m);

    const inWindow = searching ? found.size : await this.mail.countDocuments({ ...base, date: { $gte: new Date(d - DAY), $lt: new Date(d + 11 * DAY) } }, { limit: 100_000 });
    const scored: Scored[] = [];
    for (const m of found.values()) {
      const s = scoreCandidate(row, variants, refs, m, context);
      // A receipt cannot arrive before the charge (1 day of posting slack); a bill can come up to 35 days before.
      if (!searching && !s.refMatch && !s.inWindow) continue;
      scored.push(s);
    }
    if (!searching && this.textSuggestions && !scored.some((s) => s.score >= SHOW_FROM)) {
      const named = await this.namedInText({ ...base, date: { $gte: new Date(d - DAY), $lt: new Date(d + 11 * DAY) } }, tokens);
      for (const { mail, pdf } of named) {
        const s = scoreCandidate(row, variants, refs, mail, context);
        const at = scored.findIndex((x) => x.mailId === s.mailId);
        if (at >= 0) scored.splice(at, 1);
        scored.push({ ...s, provenByRules: false, textOnly: true, reasons: [pdf ? 'Merchant named in a PDF' : 'Merchant named in the mail', ...s.reasons] });
      }
    }
    // A customer number fits every bill of that merchant: with two that fit, neither is proven.
    const byCustomer = scored.filter((s) => s.provenByRules && !s.refMatch);
    if (byCustomer.length > 1) for (const s of byCustomer) s.provenByRules = false;
    scored.sort((a, b) => b.score - a.score || Number(foundInPdf.has(b.mailId)) - Number(foundInPdf.has(a.mailId)));
    return { scored, foundInPdf, funnel: { inWindow, amountOrRef: found.size, kept: scored.filter((s) => s.score >= SHOW_FROM).length } };
  }

  /** Mail of `filter` that has everything the user typed; the ones that have it in a PDF are added to `foundInPdf`. */
  private async typed(filter: Filter<MailMessage> & { userId: string }, text: string, foundInPdf: Set<string>): Promise<MailLite[]> {
    if (!this.mailSearch) {
      // The mail store is off: no text index, so the words are looked for in subject and sender.
      const words = text.split(/\s+/).filter(Boolean).map((w) => ({ $regex: escapeRegex(w), $options: 'i' }));
      return this.mail.find({ $and: [filter, ...words.map((w) => ({ $or: [{ subject: w }, { from: w }] }))] }, { projection: MAIL_PROJECTION, sort: { date: -1 }, limit: 50 }).toArray() as Promise<MailLite[]>;
    }
    const hits = await this.mailSearch.find(filter, text);
    for (const h of hits) if (h.pdf) foundInPdf.add(h.id);
    return this.mail.find({ userId: filter.userId, _id: { $in: hits.map((h) => h.id) } }, { projection: MAIL_PROJECTION }).toArray() as Promise<MailLite[]>;
  }

  /** The mails of `filter` that name the merchant in their text or a PDF, the ones with most of its words first. */
  private async namedInText(filter: Filter<MailMessage> & { userId: string }, tokens: string[]): Promise<{ mail: MailLite; pdf: boolean }[]> {
    if (!this.mailSearch || !tokens.length) return [];
    const found = new Map<string, { words: number; pdf: boolean }>();
    for (const hits of await Promise.all(tokens.map((t) => this.mailSearch!.find(filter, t)))) {
      for (const h of hits) {
        const old = found.get(h.id);
        found.set(h.id, { words: (old?.words ?? 0) + 1, pdf: h.pdf || !!old?.pdf });
      }
    }
    const best = [...found].sort(([, a], [, b]) => b.words - a.words || Number(b.pdf) - Number(a.pdf)).slice(0, MAX_TEXT_SUGGESTIONS);
    const mails = new Map((await this.mail.find({ userId: filter.userId, _id: { $in: best.map(([id]) => id) } }, { projection: MAIL_PROJECTION }).toArray() as MailLite[]).map((m) => [m._id, m]));
    return best.flatMap(([id, { pdf }]) => (mails.has(id) ? [{ mail: mails.get(id)!, pdf }] : []));
  }

  /** The references that the user's mail repeats over more than one billing cycle. */
  private async customerNumbers(userId: string, refs: string[]): Promise<Set<string>> {
    const spans = await Promise.all(refs.map(async (ref) => {
      const at = (order: 1 | -1) => this.mail.findOne({ userId, 'match.refs': ref }, { projection: { date: 1 }, sort: { date: order } });
      const [first, last] = await Promise.all([at(1), at(-1)]);
      return first && last && last.date.getTime() - first.date.getTime() > SAME_CYCLE_DAYS * DAY ? [ref] : [];
    }));
    return new Set(spans.flat());
  }

  /** Matches one row and saves the result. The user's own decisions are kept as they are. */
  async matchRow(doc: StatementDoc, row: MatchRow, rows: StoredRow[], key: string, options: { forceAi?: boolean; skipAi?: boolean; plan?: RowPlan } = {}) {
    const now = new Date();
    if (row.direction !== 'debit') return;
    const existing = await this.c.bills.find({ statementId: doc._id, rowKey: key }).toArray();
    const userDecided = new Map(existing.filter((b) => b.decidedBy === 'user').map((b) => [b.mailId, b]));
    // A mail confirmed as the bill of another charge is not offered again.
    const takenElsewhere = new Set<string>();

    const { plan } = options;
    const { scored, funnel } = plan ?? await this.candidates(doc, row, rows);
    const kept = scored.filter((s) => s.score >= SHOW_FROM || s.textOnly || userDecided.has(s.mailId));
    if (kept.length) {
      for (const b of await this.c.bills.find(
        { userId: doc.userId, status: 'confirmed', mailId: { $in: kept.map((k) => k.mailId) }, $nor: [{ statementId: doc._id, rowKey: key }, ...(plan ? [{ statementId: doc._id, decidedBy: 'rules' as const }] : [])] },
        { projection: { mailId: 1 } },
      ).toArray()) takenElsewhere.add(b.mailId);
    }

    const fresh = kept.filter((s) => !takenElsewhere.has(s.mailId));
    const keepIds = new Set(fresh.map((s) => s.mailId));
    // Drop old automatic candidates that no longer qualify; user decisions stay.
    await this.c.bills.deleteMany({ statementId: doc._id, rowKey: key, decidedBy: { $ne: 'user' }, mailId: { $nin: [...keepIds] } });

    const hasUserConfirmed = [...userDecided.values()].some((b) => b.status === 'confirmed');
    // In a whole-statement run a bill proves only the charge it was assigned to.
    const proven = (s: Scored) => s.provenByRules && !hasUserConfirmed && (!plan || (plan.assigned === s.mailId && !plan.contested.has(s.mailId)));
    const previous = new Map(existing.map((b) => [b.mailId, b]));
    for (const s of fresh) {
      const old = previous.get(s.mailId);
      const user = userDecided.get(s.mailId);
      const { refMatch: _r, daysAfter: _d, inWindow: _w, exactAmount: _e, provenByRules: _p, ...fields } = s;
      void _r; void _d; void _w; void _e; void _p;
      const byAi = old?.decidedBy === 'ai' && !s.textOnly;
      const status: BillStatus = user ? user.status : proven(s) ? 'confirmed' : byAi ? old.status : 'candidate';
      const decidedBy = user ? 'user' : proven(s) ? 'rules' : byAi ? 'ai' : 'rules';
      await this.c.bills.updateOne(
        { _id: `${doc._id}:${key}:${s.mailId}` },
        {
          $set: { ...fields, textOnly: !!s.textOnly, userId: doc.userId, statementId: doc._id, rowKey: key, rowIndex: row.index, merchantKey: merchantKeyOf(row.narration), status, decidedBy, updatedAt: now },
          $setOnInsert: { source: 'match', ai: null },
        },
        { upsert: true },
      );
    }

    let aiError: string | null = null;
    let aiKey = row.billMatch?.aiKey ?? null;
    // Bills assigned to another charge, or that two charges could swap, are not confirmed by AI: they stay suggestions.
    const forAi = fresh.filter((s) => s.score >= SHOW_FROM && !s.textOnly && !plan?.reserved.has(s.mailId) && !plan?.contested.has(s.mailId)).slice(0, AI_MAX_CANDIDATES);
    const nextKey = `${AI_STEP_VERSION}|${forAi.map((s) => `${s.mailId}:${s.score}`).sort().join(',')}`;
    if (!options.skipAi && this.verifier && forAi.length && !hasUserConfirmed && (options.forceAi || nextKey !== aiKey)) {
      try {
        await this.verifyRow(doc, row, key, forAi);
        aiKey = nextKey;
      } catch (error) {
        if (error instanceof AiPausedError) throw error;
        aiError = error instanceof Error ? error.message.slice(0, 200) : 'AI check failed';
        if (!isTransientAi(error) && !(error instanceof FreeAiIncompleteError)) aiKey = nextKey;
      }
    }
    await this.c.rows.updateOne({ _id: row._id }, { $set: { billMatch: { checkedAt: now, funnel, aiKey, aiError, noEmail: plan?.noEmail ?? row.billMatch?.noEmail ?? null } } as never });
  }

  /**
   * Pass C, in stages: every candidate is checked by the AI in rounds of AI_BATCH; the ones it calls the same payment and
   * whose answer passes the checks against the mail go to a final round that picks exactly one. That one is confirmed
   * (when it is real proof: invoice, receipt or order), everything else keeps its verdict. Result: one bill or none.
   */
  private async verifyRow(doc: StatementDoc, row: StoredRow, key: string, forAi: Scored[]) {
    const mails = new Map((await this.mail.find({ _id: { $in: forAi.map((s) => s.mailId) }, userId: doc.userId }, { projection: MAIL_PROJECTION }).toArray() as MailLite[]).map((m) => [m._id, m]));
    const rowInput = { date: row.date, narration: row.narration, ref: row.ref, amountRupees: (row.amountPaise / 100).toFixed(2), foreignAmount: row.foreignAmount ? describeForeign(row.foreignAmount) : null, cardLast4: doc.extraction?.meta?.accountLast4 ?? null };
    const ask = async (batch: Scored[], finalRound: boolean) => {
      const answers = await this.verifier!.verify(doc.userId, `${doc._id}:${row.index}`, {
        row: rowInput,
        finalRound,
        candidates: batch.map((s, i) => {
          const m = mails.get(s.mailId);
          return {
            key: String(i), score: s.score, reasons: s.reasons, from: s.mail.from, subject: s.mail.subject,
            mailDate: iso(s.mail.date), daysAfterRow: s.daysAfter,
            text: `${m?.summary ?? ''}\n${m?.extract ? JSON.stringify({ amountPaise: m.extract.amountPaise, foreignAmount: m.extract.foreignAmount ? describeForeign(m.extract.foreignAmount) : null, merchant: m.extract.merchant, invoiceNo: m.extract.invoiceNo, date: m.extract.txnDate }) : ''}\n${m?.textHead ?? ''}`.slice(0, 2500),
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
      const foreignShown = a.amountShown !== null && s.exactAmount && !!row.foreignAmount
        && Math.round(a.amountShown * 10 ** row.foreignAmount.decimals) === row.foreignAmount.amountMinor;
      const billCurrency = m?.extract?.amountPaise == null ? m?.extract?.foreignAmount?.currency : undefined;
      if (billCurrency && !s.exactAmount && !(s.refMatch && s.inWindow)) {
        checks.push(`The bill is in ${billCurrency} and does not match an amount printed for this charge`);
      } else if (a.amountShown !== null && !foreignShown) {
        const shown = Math.round(a.amountShown * 100);
        if (!amounts.has(shown)) checks.push(`The amount the AI read (₹${a.amountShown}) is not printed in the mail`);
        else if (Math.abs(shown - row.amountPaise) > AMOUNT_SLACK_PAISE && !s.exactAmount) {
          checks.push(`Mail amount ₹${a.amountShown} differs from the charge`);
        }
      } else if (!foreignShown && !(s.refMatch && s.inWindow) && !s.exactAmount) {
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

  /** Scores every charge first, then gives each bill to the charge that makes the whole statement fit best. */
  private async plan(doc: StatementDoc, rows: MatchRow[], keys: string[], failures: string[]): Promise<Map<string, RowPlan>> {
    const [decided, unavailable] = await Promise.all([
      // The user's and the AI's earlier decisions are fixed; the rules decide again.
      this.c.bills.find({ userId: doc.userId, $or: [{ statementId: doc._id, decidedBy: 'user' }, { status: 'confirmed', $nor: [{ statementId: doc._id, decidedBy: 'rules' }] }] },
        { projection: { statementId: 1, rowKey: 1, mailId: 1, status: 1 } }).toArray(),
      this.noEmailReason(doc.userId),
    ]);
    const confirmed = decided.filter((b) => b.status === 'confirmed');
    const taken = new Set(confirmed.map((b) => b.mailId));
    const settled = new Set(confirmed.filter((b) => b.statementId === doc._id).map((b) => b.rowKey));
    const rejected = new Set(decided.filter((b) => b.statementId === doc._id && b.status === 'rejected').map((b) => `${b.rowKey} ${b.mailId}`));
    const found = new Map<string, Awaited<ReturnType<BillMatcher['candidates']>>>();
    for (const [i, row] of rows.entries()) {
      if (row.direction !== 'debit') continue;
      try {
        found.set(keys[i], await this.candidates(doc, row, rows));
      } catch (error) {
        failures.push(`Row ${row.index + 1}: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}`);
      }
    }
    const { assigned, contested } = assignBills([...found].flatMap(([key, { scored }]) => (settled.has(key) ? [] : scored
      .filter((s) => s.score >= SHOW_FROM && !s.textOnly && !taken.has(s.mailId) && !rejected.has(`${key} ${s.mailId}`))
      .map((s) => ({ row: key, mail: s.mailId, score: s.score })))));
    const plans = new Map<string, RowPlan>();
    for (const [i, row] of rows.entries()) {
      const result = found.get(keys[i]);
      if (!result) continue;
      plans.set(keys[i], {
        ...result, assigned: assigned.get(keys[i]) ?? null, contested: contested.get(keys[i]) ?? new Set(),
        reserved: new Set([...assigned].filter(([key]) => key !== keys[i]).map(([, mail]) => mail)), noEmail: unavailable(row.date),
      });
    }
    return plans;
  }

  /** Why no stored mail can hold the bill of a charge on a date; null when it could be there. */
  private async noEmailReason(userId: string): Promise<(date: string) => NoEmailReason | null> {
    const [boxes, syncs, anyMail] = await Promise.all([
      this.mailboxes.find({ userId }, { projection: { _id: 1 } }).toArray(),
      this.syncs.find({ userId }, { projection: { 'listing.done': 1 } }).toArray(),
      this.mail.findOne({ userId }, { projection: { _id: 1 } }),
    ]);
    // Mail of a disconnected mailbox stays stored and still counts.
    const noMailbox = !boxes.length && !anyMail;
    const downloading = syncs.some((s) => !s.listing?.done);
    return (date) => (noMailbox ? 'no_mailbox' : dayOf(date) + 10 * DAY < EMAIL_SYNC_FLOOR ? 'before_history' : downloading ? 'still_downloading' : null);
  }

  /** What the bill asks for: the total read from it, else every amount printed in it. */
  private billAmounts(m: MailLite): number[] {
    return m.extract?.amountPaise ? [m.extract.amountPaise] : [...new Set(m.match?.amounts ?? [])];
  }

  private async mailsOf(userId: string, ids: string[]): Promise<MailLite[]> {
    const mails = await this.mail.find({ userId, _id: { $in: ids } }, { projection: MAIL_PROJECTION }).toArray() as MailLite[];
    if (mails.length !== new Set(ids).size) throw new ApiError('RESOURCE_NOT_FOUND', 'Mail not found.');
    return mails;
  }

  private async confirmGroup(doc: StatementDoc, pairs: { row: StoredRow; key: string; mail: MailLite }[], group: 'split' | 'combined') {
    const now = new Date();
    const keys = [...new Set(pairs.map((p) => p.key))];
    await this.c.bills.updateMany({ statementId: doc._id, rowKey: { $in: keys }, status: 'confirmed' }, { $set: { status: 'candidate', decidedBy: 'user', group: null, updatedAt: now } });
    for (const { row, key, mail } of pairs) {
      const { refMatch: _r, daysAfter: _d, inWindow: _w, exactAmount: _e, provenByRules: _p, ...fields } = await this.scoreOne(doc, row, mail);
      void _r; void _d; void _w; void _e; void _p;
      await this.c.bills.updateOne({ _id: `${doc._id}:${key}:${mail._id}` }, {
        $set: { ...fields, userId: doc.userId, statementId: doc._id, rowKey: key, rowIndex: row.index, merchantKey: merchantKeyOf(row.narration), group, status: 'confirmed', decidedBy: 'user', updatedAt: now },
        $setOnInsert: { source: 'search', ai: null },
      }, { upsert: true });
    }
  }

  /** The user says one bill was paid with several charges; accepted only when they add up to it. */
  async confirmSplit(doc: StatementDoc, rows: StoredRow[], indexes: number[], mailId: string) {
    const keys = rowKeys(rows);
    const chosen = rows.flatMap((row, i) => (indexes.includes(row.index) && row.direction === 'debit' ? [{ row, key: keys[i] }] : []));
    if (chosen.length < 2 || chosen.length !== new Set(indexes).size) throw new ApiError('VALIDATION_ERROR', 'Choose two or more charges.');
    const [mail] = await this.mailsOf(doc.userId, [mailId]);
    const total = chosen.reduce((n, c) => n + c.row.amountPaise, 0);
    if (!this.billAmounts(mail).includes(total)) throw new ApiError('VALIDATION_ERROR', 'These charges do not add up to the bill.');
    await this.confirmGroup(doc, chosen.map((c) => ({ ...c, mail })), 'split');
  }

  /** The user says one charge paid several bills; accepted only when the bills add up to it. */
  async confirmCombined(doc: StatementDoc, row: StoredRow, key: string, mailIds: string[]) {
    if (row.direction !== 'debit' || new Set(mailIds).size < 2) throw new ApiError('VALIDATION_ERROR', 'Choose a charge and two or more bills.');
    const mails = await this.mailsOf(doc.userId, mailIds);
    let sums = new Set([0]);
    for (const m of mails) {
      const next = new Set<number>();
      for (const sum of sums) for (const a of this.billAmounts(m)) if (sum + a <= row.amountPaise) next.add(sum + a);
      sums = next;
    }
    if (!sums.has(row.amountPaise)) throw new ApiError('VALIDATION_ERROR', 'These bills do not add up to the charge.');
    await this.confirmGroup(doc, mails.map((mail) => ({ row, key, mail })), 'combined');
  }

  /** Bills that two or three charges of the same merchant add up to; always for the user to confirm. */
  async splitSuggestions(doc: StatementDoc, rows: StoredRow[]) {
    const keys = rowKeys(rows);
    const done = new Set((await this.c.bills.find({ statementId: doc._id, status: 'confirmed' }, { projection: { rowKey: 1 } }).toArray()).map((b) => b.rowKey));
    const byMerchant = new Map<string, StoredRow[]>();
    for (const [i, row] of rows.entries()) {
      const merchant = merchantKeyOf(row.narration);
      if (row.direction === 'debit' && merchant && !done.has(keys[i])) byMerchant.set(merchant, [...byMerchant.get(merchant) ?? [], row]);
    }
    const out: { mailId: string; subject: string; from: string; rowIndexes: number[]; totalPaise: number }[] = [];
    for (const all of byMerchant.values()) {
      const list = all.slice(0, 12);
      const groups = list.flatMap((a, i) => list.slice(i + 1).flatMap((b, j) => [[a, b], ...list.slice(i + j + 2).map((c) => [a, b, c])]));
      const totals = new Map(groups.map((g) => [g.reduce((n, r) => n + r.amountPaise, 0), g]));
      if (!totals.size) continue;
      const dates = list.map((r) => dayOf(r.date));
      const mails = await this.mail.find({
        userId: doc.userId, mailType: { $nin: NEVER_BILLS }, 'match.amounts': { $in: [...totals.keys()] },
        date: { $gte: new Date(Math.min(...dates) - 35 * DAY), $lt: new Date(Math.max(...dates) + 11 * DAY) },
      }, { projection: MAIL_PROJECTION, limit: 50 }).toArray() as MailLite[];
      for (const m of mails) {
        const total = this.billAmounts(m).find((a) => totals.has(a));
        if (total === undefined || !merchantHit(merchantTokens(list[0].narration), `${m.fromEmail} ${m.from} ${m.extract?.merchant ?? ''}`)) continue;
        out.push({ mailId: m._id, subject: m.subject, from: m.from, rowIndexes: totals.get(total)!.map((r) => r.index), totalPaise: total });
      }
    }
    return out;
  }

  /** Matches every debit row of a statement and stores the coverage on the statement. */
  async matchStatement(doc: StatementDoc, options: { forceAi?: boolean } = {}) {
    const rows = await this.c.rows.find({ statementId: doc._id, userId: doc.userId }).sort({ index: 1 }).toArray() as MatchRow[];
    const keys = rowKeys(rows);
    const failures: string[] = [];
    const plans = await this.plan(doc, rows, keys, failures);
    // Phase 1, no AI: every charge gets its candidates and scores saved at once, so nothing waits on the AI queue.
    // Phase 2: the AI checks rows with candidates. One row failing never stops the others.
    for (const skipAi of [true, false]) {
      if (!skipAi && !this.verifier) break;
      for (const [i, row] of rows.entries()) {
        const plan = plans.get(keys[i]);
        if (!plan) continue;
        try {
          const fresh = skipAi ? row : (await this.c.rows.findOne({ _id: row._id }) as MatchRow | null) ?? row;
          await this.matchRow(doc, fresh, rows, keys[i], { ...options, skipAi, plan });
        } catch (error) {
          // The rules pass is saved; the caller keeps the statement queued for the AI checks.
          if (error instanceof AiPausedError) throw error;
          const reason = error instanceof Error ? error.message.slice(0, 200) : 'unknown error';
          logger.warn({ event: 'statement_bill_row_failed', statementId: doc._id, row: row.index, reason });
          if (skipAi) failures.push(`Row ${row.index + 1}: ${reason}`);
        }
        await this.c.documents.updateOne({ _id: doc._id }, { $set: { 'billMatch.claimUntil': new Date(Date.now() + LEASE_MS) } as never });
      }
      if (skipAi) {
        // Coverage after the rules pass, shown while the AI checks run.
        await this.c.documents.updateOne({ _id: doc._id }, { $set: { ...Object.fromEntries(Object.entries(await this.coverage(doc._id, await this.c.rows.find({ statementId: doc._id, userId: doc.userId }).sort({ index: 1 }).toArray(), keys)).map(([k, v]) => [`billMatch.${k}`, v])), 'billMatch.updatedAt': new Date() } as never });
      }
    }
    if (failures.length) throw new Error(`${failures.length} charge${failures.length === 1 ? '' : 's'} could not be matched (${failures[0]})`);
    return this.coverage(doc._id, await this.c.rows.find({ statementId: doc._id, userId: doc.userId }).sort({ index: 1 }).toArray(), keys);
  }

  async coverage(statementId: string, rows: StoredRow[], keys = rowKeys(rows)) {
    const debits = (rows as MatchRow[]).flatMap((r, i) => (r.direction === 'debit' ? [{ key: keys[i], noEmail: !!r.billMatch?.noEmail }] : []));
    const bills = await this.c.bills.find({ statementId, status: { $ne: 'rejected' }, score: { $gte: 0 } }, { projection: { rowKey: 1, status: 1, score: 1, decidedBy: 1, textOnly: 1 } }).toArray();
    const withBill = new Set(bills.filter((b) => b.status === 'confirmed').map((b) => b.rowKey));
    const withCandidates = new Set(bills.filter((b) => b.score >= SHOW_FROM || b.textOnly || b.decidedBy === 'user').map((b) => b.rowKey));
    // A charge no stored mail could cover is not a missing bill (unless the user found one anyway).
    const debitKeys = new Set(debits.filter((d) => !d.noEmail || withBill.has(d.key)).map((d) => d.key));
    return {
      noEmail: debits.length - debitKeys.size,
      debitRows: debitKeys.size,
      withBill: [...withBill].filter((k) => debitKeys.has(k)).length,
      withCandidates: [...withCandidates].filter((k) => debitKeys.has(k) && !withBill.has(k)).length,
    };
  }

  /** The AI checks cannot run now: matching a statement would only have to be done again. */
  async aiPaused(): Promise<boolean> {
    return this.verifier !== null && this.paused();
  }

  /**
   * Claims one statement that needs matching: never matched, asked for (recheck), or last matched
   * over 6 hours ago (new mail may have been read since). Returns false when there is nothing to do.
   */
  async runOnce(onlyUsers?: string[]): Promise<boolean> {
    if (await this.aiPaused()) return false;
    const now = new Date();
    const doc = await this.c.documents.findOneAndUpdate(
      {
        saved: true,
        ...(onlyUsers ? { userId: { $in: onlyUsers } } : {}),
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
      if (error instanceof AiPausedError) {
        await this.c.documents.updateOne({ _id: doc._id }, { $set: { 'billMatch.status': 'queued', 'billMatch.claimUntil': null } as never });
        return false;
      }
      const message = error instanceof Error ? error.message.slice(0, 200) : 'Matching failed';
      logger.warn({ event: 'statement_bill_match_failed', statementId: doc._id, reason: message });
      await this.c.documents.updateOne({ _id: doc._id }, {
        $set: { 'billMatch.status': 'done', 'billMatch.claimUntil': null, 'billMatch.error': message, 'billMatch.finishedAt': new Date() } as never,
      });
    }
    return true;
  }
}
