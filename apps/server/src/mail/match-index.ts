import { extractDocumentText } from '../email/services/document.service.js';
import type { Filter } from 'mongodb';
import type { MailCollections, MailMessage } from './models.js';
import type { MailStore } from './store.service.js';

/**
 * Bill-matching keys of a mail, computed without AI from the subject, body and PDF attachments.
 * Bump MATCH_VERSION when the extraction changes: mail with an older version is indexed again.
 */
export const MATCH_VERSION = 2;

export type MailMatch = {
  v: number;
  /** Every rupee amount written in the subject, body or a readable attachment, in paise. */
  amounts: number[];
  /** Amounts per attachment id (the proof for an amount is the attachment that holds it). */
  attachmentAmounts: { id: string; amounts: number[] }[];
  /** 8–22 digit tokens and order/invoice ids: UPI refs, RRNs, order numbers. */
  refs: string[];
  /** Card or account last 4 digits written as XX1234 / ending 1234. */
  last4: string[];
  /** Sender domain without "mail." / "noreply." style prefixes. */
  domain: string;
  /** "Download invoice / receipt" links in the body. */
  links: string[];
  /** A PDF no saved password opened: indexed again when the user adds a password. */
  locked?: boolean;
  indexedAt: Date;
};

const MAX_PDF_BYTES = 5 * 1024 * 1024;
const MAX_ATTACHMENTS = 3;
const BATCH = 25;

/** Amounts in paise: ₹/Rs/INR and plain "1,23,456.78" numbers (2 decimals) or currency-marked whole rupees. */
export function amountsIn(text: string): number[] {
  const found = new Set<number>();
  const unglued = text.replace(/\d{1,2}[/-]\d{1,2}[/-]\d{4}/g, ' ');
  for (const m of unglued.matchAll(/(?<![\d.])(\d{1,3}(?:,\d{2,3})+|\d{1,9})\.(\d{2})(?!\d)/g)) {
    found.add(Number(m[1].replace(/,/g, '')) * 100 + Number(m[2]));
  }
  for (const m of unglued.matchAll(/(?:₹|rs\.?|inr)\s*(\d{1,3}(?:,\d{2,3})+|\d{1,9})(?![\d.,])/gi)) {
    found.add(Number(m[1].replace(/,/g, '')) * 100);
  }
  found.delete(0);
  return [...found];
}

export function refsIn(text: string): string[] {
  const refs = new Set<string>();
  for (const m of text.matchAll(/(?<![\dA-Z])(\d{8,22})(?![\dA-Z])/gi)) refs.add(m[1].replace(/^0+(?=\d{8})/, ''));
  for (const m of text.matchAll(/\b(?:order|invoice|inv|receipt|txn|transaction|ref(?:erence)?)\s*(?:no\.?|number|id|#)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{5,30})/gi)) {
    if (/\d/.test(m[1])) refs.add(m[1].toUpperCase());
  }
  return [...refs].slice(0, 100);
}

/** XX1234, ending 1234, card no. 1234, A/c X9876, A/c no. 1234, account ...1234. */
const ACCOUNT_DIGITS = /(?:\b(?:a\/c|acct|account|card)\s*(?:no\.?|number)?\s*:?\s*[x*.]*|x{2,}|\*{2,}|\bending(?: in| with)?)\s*(\d{4})\b/gi;
/** The words right before a masked number that say it is a phone or customer number. */
const NOT_AN_ACCOUNT = /\b(?:mobile|phone|mob|tel|contact|customer|consumer|cust|crn)\b(?:\s*(?:no|number|id)\b\.?)?[^.,;\n\d]{0,25}$/i;

export function last4In(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(ACCOUNT_DIGITS)) {
    // "Registered mobile XXXXXX4321", "Customer ID XXXX9999": masked, but not a card or account.
    if (!NOT_AN_ACCOUNT.test(text.slice(Math.max(0, m.index - 40), m.index))) out.add(m[1]);
  }
  return [...out].slice(0, 10);
}

export function senderDomain(fromEmail: string): string {
  const host = (fromEmail.split('@')[1] ?? '').toLowerCase();
  const parts = host.split('.');
  // Keep the registrable part: "alerts.hdfcbank.net" → "hdfcbank.net", "mail.amazon.co.in" → "amazon.co.in".
  const keep = parts.length > 2 && ['co', 'com', 'net', 'org', 'gov', 'ac'].includes(parts.at(-2)!) ? 3 : 2;
  return parts.slice(-keep).join('.');
}

export function invoiceLinks(html: string | null, text: string): string[] {
  const links = new Set<string>();
  const source = `${html ?? ''}\n${text}`;
  for (const m of source.matchAll(/<a\b[^>]*href=["'](https:\/\/[^"']+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
    if (/invoice|receipt|bill|statement/i.test(`${m[2]} ${m[1]}`)) links.add(m[1].replace(/&amp;/g, '&'));
  }
  for (const m of text.matchAll(/(https:\/\/\S*(?:invoice|receipt|bill)\S*)/gi)) links.add(m[1]);
  return [...links].filter((l) => l.length <= 1000).slice(0, 5);
}

/** Indexes mail in the background, newest first, so recent statements are covered first. */
export class MailMatchIndexer {
  constructor(
    private readonly c: MailCollections,
    private readonly store: MailStore,
    /** The user's saved PDF passwords, tried on locked attachments. */
    private readonly passwords: (userId: string) => Promise<string[]> = async () => [],
  ) {}

  async keys(m: MailMessage): Promise<MailMatch> {
    const text = await this.store.text(m).catch(() => m.textHead);
    const html = await this.store.html(m).catch(() => null);
    const body = `${m.subject}\n${text}`;
    const attachmentAmounts: MailMatch['attachmentAmounts'] = [];
    let attachmentText = '';
    let locked = false;
    const readable = m.attachments.filter((a) => a.status === 'stored' && a.storageKey && a.size <= MAX_PDF_BYTES && /pdf/i.test(`${a.mimeType} ${a.filename}`));
    const passwords = readable.length ? await this.passwords(m.userId).catch(() => []) : [];
    for (const a of readable.slice(0, MAX_ATTACHMENTS)) {
      try {
        const res = await extractDocumentText({ bytes: await this.store.attachmentBytes(m.userId, a.storageKey!), mimeType: a.mimeType, filename: a.filename, passwords });
        if (!res.ok && res.reason === 'needs_password') locked = true;
        if (!res.ok || !res.text) continue;
        attachmentAmounts.push({ id: a.id, amounts: amountsIn(res.text) });
        attachmentText += `\n${res.text.slice(0, 50_000)}`;
      } catch { /* unreadable attachment: body keys still count */ }
    }
    const amounts = new Set([...amountsIn(body), ...attachmentAmounts.flatMap((a) => a.amounts)]);
    if (m.extract?.amountPaise) amounts.add(m.extract.amountPaise);
    const refs = new Set([...refsIn(`${body}\n${attachmentText}`), ...[m.extract?.reference, m.extract?.invoiceNo].filter((r): r is string => !!r).map((r) => r.toUpperCase())]);
    return {
      v: MATCH_VERSION,
      amounts: [...amounts].slice(0, 300),
      attachmentAmounts,
      refs: [...refs].slice(0, 100),
      last4: [...new Set([...last4In(`${body}\n${attachmentText}`), ...(m.extract?.accountLast4 ? [m.extract.accountLast4] : [])])],
      domain: senderDomain(m.fromEmail),
      links: invoiceLinks(html, text),
      locked,
      indexedAt: new Date(),
    };
  }

  /** The user saved a new PDF password: index and read their locked mail again. Returns how many mails wait. */
  async retryLocked(userId: string): Promise<number> {
    const now = new Date();
    const unread: Filter<MailMessage> = { userId, 'extract.lockedAttachments.0': { $exists: true }, stage: { $in: ['classified', 'extracted', 'done'] } };
    const [indexed] = await Promise.all([
      this.c.messages.updateMany({ userId, $or: [{ 'match.locked': true }, { 'extract.lockedAttachments.0': { $exists: true } }] } as Filter<MailMessage>, { $set: { 'match.v': 0 } as never }),
      this.c.messages.updateMany(unread, { $set: { stage: 'classified', attempts: 0, error: null, claimUntil: null, claimToken: null, updatedAt: now } }),
    ]);
    return indexed.matchedCount;
  }

  /** Indexes one batch; false when nothing is left. */
  async indexOnce(): Promise<boolean> {
    const docs = await this.c.messages
      .find({ $or: [{ match: { $exists: false } }, { 'match.v': { $lt: MATCH_VERSION } }] } as never, { sort: { date: -1 }, limit: BATCH })
      .toArray();
    if (!docs.length) return false;
    for (const d of docs) {
      await this.c.messages.updateOne({ _id: d._id }, { $set: { match: await this.keys(d) } as never });
    }
    return true;
  }
}
