import type { Collection, Filter } from 'mongodb';
import { logger } from '../brainer/observe.js';
import type { EmailAccount } from '../email/models.js';
import type { TransactionDoc } from '../finance/models.js';
import type { NewTransaction, TransactionsService } from '../finance/transactions.service.js';
import { MIN_IMAGE_BYTES } from '../itr/services/document.service.js';
import { istDate } from './pipeline.service.js';
import type { MailCollections, MailExtract, MailMessage, MailPosting, MailType } from './models.js';
import type { MailSearch, StatementPayment } from './search.service.js';
import type { MailStore } from './store.service.js';

const DAY = 86_400_000;
const CLAIM_MS = 5 * 60_000;
const RETRY_MS = 10 * 60_000;
/** A receipt or invoice can arrive a few days before or after the bank debit it belongs to. */
const DOCUMENT_LINK_DAYS = 3;
const MAX_BILL_FILES = 5;

/** Mail of these types is a single payment that can become a transaction. */
const PAYMENT_TYPES = new Set<MailType>(['bank_alert', 'card_alert', 'bill', 'receipt', 'invoice', 'insurance', 'investment', 'salary', 'refund', 'subscription', 'other']);
/** Alerts carry the exact time; the 10-minute duplicate check against SMS is enough for them. */
const ALERT_TYPES = new Set<MailType>(['bank_alert', 'card_alert']);
/** Mail of these types becomes an ITR bill (the document behind a payment or a deduction). */
const BILL_TYPES = new Set<MailType>(['bill', 'receipt', 'invoice', 'insurance', 'investment', 'subscription', 'tax_doc', 'statement']);
const BILL_FILE = /pdf|word|officedocument\.wordprocessing|image\/(?:png|jpe?g|webp)|\.(?:pdf|docx|png|jpe?g|webp)$/i;
const STATEMENT_FILE = /spreadsheet|excel|csv|\.(?:xlsx?|csv)$/i;
const DECORATIVE_IMAGE = /^(?:image\d*|logo|icon|banner|spacer|signature|footer|header|facebook|twitter|linkedin|instagram|youtube)[\w -]*\./i;

/** One finance mail handed to ITR Help to become bill candidates. */
export type MailBillInput = {
  mailId: string;
  accountId: string;
  mailbox?: string;
  subject: string;
  fromEmail: string;
  date: number;
  transactionId: string | null;
  bodyText: string;
  attachments: { id: string; filename: string; mimeType: string; sha256: string; read: () => Promise<Buffer> }[];
  /** What the mail pipeline's AI read from this mail, so ITR can fill the bill in without reading it again. */
  extract?: MailExtract | null;
  mailType?: MailType | null;
};

/** Implemented by the ITR module: turns a mail into bill candidates that ITR's own extractor then reads. */
export interface MailBillSink {
  /** `prefill`: fill the bill in from `input.extract` (ready to match now) instead of queueing an AI read. */
  fromMail(userId: string, input: MailBillInput, options?: { prefill?: boolean }): Promise<string[]>;
  /** Rejects the not-yet-approved bills of a mail the user marked as not financial. */
  forget(userId: string, mailId: string): Promise<void>;
}

/** Statement rows look up their bill in stored mail through this. */
export interface StoredMailBills {
  forStatementRow(userId: string, row: StatementPayment): Promise<MailBillInput[]>;
  forStatementRows(userId: string, rows: StatementPayment[], shouldYield?: () => Promise<boolean>): AsyncIterable<MailBillInput>;
  forMessage(userId: string, accountId: string, gmailId: string): Promise<MailBillInput | undefined>;
  bodyAmounts: MailSearch['bodyAmounts'];
}

/** Why an extracted mail is not added as a transaction, or null when it is. */
export function transactionSkipReason(doc: Pick<MailMessage, 'extract' | 'mailType'>, now = Date.now()): string | null {
  const e = doc.extract;
  if (!e) return 'Not read yet.';
  if (doc.mailType === 'statement') return 'A statement lists many payments. Import it from ITR Help → Statements.';
  if (doc.mailType === 'tax_doc') return 'A tax document, not a payment.';
  if (doc.mailType && !PAYMENT_TYPES.has(doc.mailType)) return 'Not a payment email.';
  // moneyMoved is missing on mail read before it existed; the direction still says whether money moved.
  if (e.direction === 'none' || e.moneyMoved === false) return 'No money moved yet (a bill that is due, a quote or a notice).';
  if (e.amountPaise === null && !e.foreignAmount) return 'No amount found.';
  if (!e.amountGrounded && !e.fromImages) return 'The amount the AI read is not written in the email, so it was not added.';
  if (Date.parse(`${e.txnDate}T00:00:00+05:30`) > now + DAY) return 'The payment date is in the future.';
  return null;
}

export function isBillWorthy(doc: Pick<MailMessage, 'extract' | 'mailType'>): boolean {
  const e = doc.extract;
  if (!e) return false;
  if (doc.mailType && BILL_TYPES.has(doc.mailType)) return true;
  return !!e.itrSectionHint;
}

/** When the payment happened: the mail's own time when it is about the same day, else noon IST on the stated date. */
export function occurredAt(doc: Pick<MailMessage, 'date' | 'extract'>): Date {
  const date = doc.extract!.txnDate;
  if (date === istDate(doc.date)) return doc.date;
  const at = new Date(`${date}T12:00:00+05:30`);
  return Number.isNaN(at.getTime()) ? doc.date : at;
}

export function toNewTransaction(doc: MailMessage): NewTransaction {
  const e = doc.extract!;
  const card = doc.mailType === 'card_alert' || /\bcard\b/i.test(`${doc.subject} ${e.title}`);
  return {
    source: 'email',
    // Same key as the bank / receipt Gmail sync, so a mail both read is one transaction.
    sourceRef: `${doc.accountId}:${doc.gmailId}`,
    direction: e.direction === 'credit' ? 'credit' : 'debit',
    amountPaise: e.amountPaise ?? 0,
    currency: 'INR',
    foreignAmount: e.amountPaise === null ? e.foreignAmount : null,
    occurredAt: occurredAt(doc),
    institution: null,
    accountKind: e.accountLast4 ? (card ? 'card' : 'bank') : 'unknown',
    accountLast4: e.accountLast4 ? e.accountLast4.slice(-4) : null,
    channel: e.upiVpa ? 'upi' : card ? 'card' : 'other',
    counterparty: e.merchant ?? e.upiVpa ?? null,
    reference: e.reference,
    balancePaise: null,
    categoryId: doc.categoryId ?? 'uncategorized',
    categorySource: 'ai',
    // Read by AI from an email: the user confirms it, like other AI-extracted records.
    status: 'needs_review',
    note: e.title.slice(0, 200),
  };
}

/**
 * The bill behind a statement row, from stored mail. Only confident hits count:
 * the same amount with the merchant text or within 3 days, or a close amount with the text.
 */
export function storedMailBills(search: MailSearch, poster: MailPoster): StoredMailBills {
  const eligible = (message: MailMessage, sameDay: boolean) => {
    if (message.mailType === 'statement' || message.mailType === 'tax_doc') return false;
    if (isBillWorthy(message)) return true;
    const extracted = message.extract!;
    return sameDay && extracted.direction === 'debit' && extracted.moneyMoved !== false
      && (message.mailType === 'other' || !message.mailType)
      && (extracted.moneyMoved === true || /payment (?:successful|received|confirmed)|paid successfully/i.test(message.subject + ' ' + extracted.summary));
  };
  const find = (userId: string, rows: StatementPayment[], shouldYield?: () => Promise<boolean>) =>
    search.statementPayments(userId, rows, eligible, shouldYield);

  return {
    async forMessage(userId, accountId, gmailId) {
      const message = await search.extractedMessage(userId, accountId, gmailId);
      if (message && isBillWorthy(message) && eligible(message, false)) return poster.billInput(message);
    },
    bodyAmounts: (userId, ids) => search.bodyAmounts(userId, ids),
    async forStatementRow(userId, row) {
      return Promise.all((await find(userId, [row])).map(message => poster.billInput(message)));
    },
    async *forStatementRows(userId, rows, shouldYield) {
      for (const message of await find(userId, rows, shouldYield)) {
        if (await shouldYield?.()) return;
        yield await poster.billInput(message);
      }
    },
  };
}

/**
 * Turns extracted finance mail into the user's records: a transaction (or a
 * link to the SMS / email / manual one already there) and, for bills,
 * receipts, invoices and tax documents, ITR bill candidates.
 */
export class MailPoster {
  constructor(
    private readonly c: MailCollections,
    private readonly store: MailStore,
    private readonly accounts: Collection<EmailAccount>,
    private readonly links: {
      transactions?: TransactionsService;
      transactionDocs?: Collection<TransactionDoc>;
      /** Present only while ITR Help is on. */
      bills?: () => MailBillSink | undefined;
    },
  ) {}

  /** Posts one extracted mail that is still to do; false when there is none. */
  async postOnce(): Promise<boolean> {
    const now = new Date();
    const doc = await this.c.messages.findOneAndUpdate(
      { stage: 'extracted', posting: null, $or: [{ postClaimUntil: null }, { postClaimUntil: { $lte: now } }] } as Filter<MailMessage>,
      { $set: { postClaimUntil: new Date(now.getTime() + CLAIM_MS) } },
      { sort: { date: -1 }, returnDocument: 'after' },
    );
    if (!doc) return false;
    await this.post(doc);
    return true;
  }

  async post(doc: MailMessage): Promise<MailPosting | null> {
    try {
      const posting = await this.compute(doc);
      await this.c.messages.updateOne(
        { _id: doc._id, userId: doc.userId, stage: 'extracted', extractedAt: doc.extractedAt },
        { $set: { posting, postClaimUntil: null } },
      );
      return posting;
    } catch (error) {
      logger.warn({ event: 'mail_post_failed', id: doc._id, reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
      await this.c.messages.updateOne({ _id: doc._id, userId: doc.userId }, { $set: { postClaimUntil: new Date(Date.now() + RETRY_MS) } });
      return null;
    }
  }

  private async compute(doc: MailMessage): Promise<MailPosting> {
    let transaction: MailPosting['transaction'] = 'none';
    let transactionId: string | null = null;
    let note = transactionSkipReason(doc);
    if (!this.links.transactions) note = null;
    else if (!note) {
      const linked = await this.link(doc);
      if (linked) {
        transaction = 'linked';
        transactionId = linked;
      } else {
        const stored = await this.links.transactions.insert(doc.userId, toNewTransaction(doc), { checkDuplicates: true });
        transaction = stored.created ? 'created' : 'linked';
        transactionId = stored.doc._id;
      }
    }
    const sink = this.links.bills?.();
    const billIds = sink && isBillWorthy(doc) ? await sink.fromMail(doc.userId, await this.billInput(doc, transactionId), { prefill: true }) : [];
    return { transaction, transactionId, billIds, note, postedAt: new Date() };
  }

  /**
   * A receipt or invoice for a payment the bank already reported (SMS or alert
   * mail) links to that transaction instead of adding a second one: same
   * amount and direction within a few days, not already linked to other mail.
   */
  private async link(doc: MailMessage): Promise<string | null> {
    const e = doc.extract!;
    const txns = this.links.transactionDocs;
    if (!txns) return null;
    const sourceRef = `${doc.accountId}:${doc.gmailId}`;
    const same = await txns.findOne({ userId: doc.userId, source: 'email', sourceRef, deletedAt: null }, { projection: { _id: 1 } });
    if (same) return same._id;
    if (doc.mailType && ALERT_TYPES.has(doc.mailType)) return null;
    const at = occurredAt(doc).getTime();
    const near = await txns
      .find({
        userId: doc.userId,
        deletedAt: null,
        direction: e.direction === 'credit' ? 'credit' : 'debit',
        ...(e.amountPaise !== null
          ? { amountPaise: e.amountPaise }
          : { 'foreignAmount.currency': e.foreignAmount!.currency, 'foreignAmount.amountMinor': e.foreignAmount!.amountMinor }),
        occurredAt: { $gte: new Date(at - DOCUMENT_LINK_DAYS * DAY), $lte: new Date(at + DOCUMENT_LINK_DAYS * DAY) },
      }, { projection: { _id: 1, occurredAt: 1 }, limit: 20 })
      .toArray();
    const taken = new Set(
      (await this.c.messages
        .find({ userId: doc.userId, _id: { $ne: doc._id }, 'posting.transactionId': { $in: near.map((t) => t._id) } }, { projection: { posting: 1 } })
        .toArray()).map((m) => m.posting?.transactionId),
    );
    const free = near.filter((t) => !taken.has(t._id)).sort((a, b) => Math.abs(a.occurredAt.getTime() - at) - Math.abs(b.occurredAt.getTime() - at));
    return free[0]?._id ?? null;
  }

  /** The mail's documents for ITR: its bill-like attachments, else the body. */
  async billInput(doc: MailMessage, transactionId: string | null = doc.posting?.transactionId ?? null): Promise<MailBillInput> {
    const files = doc.attachments
      .filter((a) => a.status === 'stored' && a.storageKey && a.sha256)
      .filter((a) => BILL_FILE.test(`${a.mimeType} ${a.filename}`) || (doc.mailType === 'statement' && STATEMENT_FILE.test(`${a.mimeType} ${a.filename}`)))
      .filter((a) => !/^image\//i.test(a.mimeType) || (a.size >= MIN_IMAGE_BYTES && !DECORATIVE_IMAGE.test(a.filename)))
      .slice(0, MAX_BILL_FILES);
    const account = await this.accounts.findOne({ _id: doc.accountId, userId: doc.userId }, { projection: { email: 1 } });
    return {
      mailId: doc._id,
      accountId: doc.accountId,
      mailbox: account?.email,
      subject: doc.subject,
      fromEmail: doc.fromEmail,
      date: doc.date.getTime(),
      transactionId,
      extract: doc.extract,
      mailType: doc.mailType,
      bodyText: files.length ? '' : `From: ${doc.from}\nSubject: ${doc.subject}\nDate: ${doc.date.toISOString()}\n\n${await this.store.text(doc)}`,
      attachments: files.map((a) => ({
        id: a.id, filename: a.filename, mimeType: a.mimeType, sha256: a.sha256!,
        read: () => this.store.attachmentBytes(doc.userId, a.storageKey!),
      })),
    };
  }

  /** The user said this mail is not financial: undo what it added, unless the user already confirmed or edited it. */
  async undo(doc: MailMessage): Promise<void> {
    if (doc.posting?.transaction === 'created' && doc.posting.transactionId && this.links.transactionDocs) {
      await this.links.transactionDocs.updateOne(
        { _id: doc.posting.transactionId, userId: doc.userId, status: 'needs_review', categorySource: { $ne: 'user' }, deletedAt: null },
        { $set: { deletedAt: new Date(), updatedAt: new Date() } },
      );
    }
    if (doc.posting?.billIds.length) await this.links.bills?.()?.forget(doc.userId, doc._id);
  }
}
