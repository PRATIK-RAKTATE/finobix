import { institutionForEmail, referencesConflict } from '@finobix/parsers';
import type { Collection, Filter } from 'mongodb';
import { logger } from '../brainer/observe.js';
import { UNPROVEN, type TransactionDoc } from '../finance/models.js';
import type { NewTransaction, TransactionsService } from '../finance/transactions.service.js';
import { merchantHit, merchantTokens, merchantWords } from '../shared/merchant.js';
import { istDate } from './pipeline.service.js';
import type { MailCollections, MailMessage, MailPosting, MailType } from './models.js';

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
/** Why an extracted mail is not added as a transaction, or null when it is. */
export function transactionSkipReason(doc: Pick<MailMessage, 'extract' | 'mailType'> & Partial<Pick<MailMessage, 'userCorrected' | 'isFinance'>>, now = Date.now()): string | null {
  if (doc.userCorrected && doc.isFinance === false) return 'You marked this email as not financial.';
  const e = doc.extract;
  if (!e) return 'Not read yet.';
  if (doc.mailType === 'statement') return 'A statement lists multiple payments.';
  if (doc.mailType === 'tax_doc') return 'A tax document, not a payment.';
  if (doc.mailType && !PAYMENT_TYPES.has(doc.mailType)) return 'Not a payment email.';
  // moneyMoved is missing on mail read before it existed; the direction still says whether money moved.
  if (e.direction === 'none' || e.moneyMoved === false) return 'No money moved yet (a bill that is due, a quote or a notice).';
  if (e.amountPaise === null && !e.foreignAmount) return 'No amount found.';
  if (!e.amountGrounded && !e.fromImages) return 'The amount the AI read is not written in the email, so it was not added.';
  if (Date.parse(`${e.txnDate}T00:00:00+05:30`) > now + DAY) return 'The payment date is in the future.';
  return null;
}

/** Counting this receipt could count one payment twice, so it stays out of totals until the user confirms it. */
export const UNCLEAR_NOTE = 'Several payments of this amount fit this receipt, so it is not counted until you confirm it.';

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
    // A bank's own alert names the bank by its sender; a merchant's receipt does not say which bank paid.
    institution: doc.mailType && ALERT_TYPES.has(doc.mailType) ? institutionForEmail(doc.fromEmail) : null,
    accountKind: e.accountLast4 ? (card ? 'card' : 'bank') : 'unknown',
    accountLast4: e.accountLast4 ? e.accountLast4.slice(-4) : null,
    channel: e.upiVpa ? 'upi' : card ? 'card' : 'other',
    counterparty: e.merchant ?? e.upiVpa ?? null,
    reference: e.reference,
    balancePaise: null,
    ...(doc.mailType === 'refund' && e.direction === 'credit' ? { refund: true } : {}),
    categoryId: doc.categoryId ?? 'uncategorized',
    categorySource: 'ai',
    // Read by AI from an email: counted at once, like other AI-extracted records.
    status: 'confirmed',
    confirmedBy: 'auto',
    note: e.title.slice(0, 200),
  };
}

/**
 * How well a receipt agrees with a recorded payment of the same amount: reference 4, merchant 2, account 1.
 * null when something says they are different payments.
 */
function agreement(receipt: NewTransaction, t: Pick<TransactionDoc, 'reference' | 'counterparty' | 'accountLast4' | 'cardLast4'>, sender: string): number | null {
  if (referencesConflict(receipt.reference, t.reference)) return null;
  let points = receipt.reference && receipt.reference === t.reference ? 4 : 0;
  if (receipt.accountLast4 && t.accountLast4) {
    if (receipt.accountLast4 !== t.accountLast4 && receipt.accountLast4 !== t.cardLast4) return null;
    points += 1;
  }
  const words = merchantTokens(t.counterparty ?? '');
  if (merchantHit(words, `${receipt.counterparty ?? ''} ${sender}`)) return points + 2;
  // Two names without a common word are two merchants; a UPI ID often does not name the merchant at all.
  const named = merchantWords(t.counterparty ?? '').length > 0 && !t.counterparty!.includes('@') && merchantWords(receipt.counterparty ?? '').length > 0;
  return named && points < 4 ? null : points;
}

/** Posts extracted finance mail as a transaction or links to an existing one. */
export class MailPoster {
  constructor(
    private readonly c: MailCollections,
    private readonly links: {
      transactions?: TransactionsService;
      transactionDocs?: Collection<TransactionDoc>;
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
      const own = await this.refreshOwn(doc);
      const linked = own ?? await this.link(doc);
      if (own) {
        transaction = 'created';
        transactionId = own;
      } else if (linked === 'unclear') {
        const stored = await this.links.transactions.insert(doc.userId, { ...toNewTransaction(doc), status: 'needs_review', confirmedBy: null }, { checkDuplicates: false });
        transaction = 'created';
        transactionId = stored.doc._id;
        note = UNCLEAR_NOTE;
      } else if (linked) {
        transaction = 'linked';
        transactionId = linked;
      } else {
        const tx = toNewTransaction(doc);
        // A receipt that names another merchant is another payment, however close in time.
        const isAlert = !!doc.mailType && ALERT_TYPES.has(doc.mailType);
        const stored = await this.links.transactions.insert(doc.userId, tx, {
          checkDuplicates: true, differs: isAlert ? undefined : (t) => agreement(tx, t, `${doc.from} ${doc.fromEmail}`) === null,
        });
        transaction = stored.created ? 'created' : 'linked';
        transactionId = stored.doc._id;
      }
    }
    return { transaction, transactionId, billIds: [], note, postedAt: new Date() };
  }

  /**
   * The transaction this mail added earlier (same Gmail key). A re-read mail corrects it while it still
   * waits for review and the user has not chosen its category; a confirmed or edited one is left alone.
   */
  private async refreshOwn(doc: MailMessage): Promise<string | null> {
    const txns = this.links.transactionDocs;
    if (!txns) return null;
    const next = toNewTransaction(doc);
    const same = await txns.findOne({ userId: doc.userId, source: 'email', sourceRef: next.sourceRef, deletedAt: null }, { projection: { _id: 1 } });
    if (!same) return null;
    const { direction, amountPaise, foreignAmount, occurredAt: at, institution, accountKind, accountLast4, channel, counterparty, reference, note } = next;
    await txns.updateOne(
      { _id: same._id, userId: doc.userId, ...UNPROVEN, categorySource: { $ne: 'user' }, deletedAt: null },
      { $set: { direction, amountPaise, foreignAmount, occurredAt: at, institution, accountKind, accountLast4, financeAccountId: await this.links.transactions?.financeAccountId(doc.userId, next) ?? null, channel, counterparty, reference, note, updatedAt: new Date() } },
    );
    return same._id;
  }

  /**
   * A receipt or invoice for a payment the bank already reported (SMS or alert
   * mail) links to that transaction instead of adding a second one: same
   * amount and direction within a few days, not already linked to other mail,
   * and the best agreement on reference, merchant and account. 'unclear' when
   * several fit and none is clearly better: the user decides.
   */
  private async link(doc: MailMessage): Promise<string | 'unclear' | null> {
    const e = doc.extract!;
    const txns = this.links.transactionDocs;
    if (!txns) return null;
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
      }, { projection: { _id: 1, occurredAt: 1, reference: 1, counterparty: 1, accountLast4: 1, cardLast4: 1 }, limit: 20 })
      .toArray();
    const taken = new Set(
      (await this.c.messages
        .find({ userId: doc.userId, _id: { $ne: doc._id }, 'posting.transactionId': { $in: near.map((t) => t._id) } }, { projection: { posting: 1 } })
        .toArray()).map((m) => m.posting?.transactionId),
    );
    const receipt = toNewTransaction(doc);
    const fits = near.filter((t) => !taken.has(t._id)).flatMap((t) => {
      const points = agreement(receipt, t, `${doc.from} ${doc.fromEmail}`);
      return points === null ? [] : [{ id: t._id, points, away: Math.abs(t.occurredAt.getTime() - at) }];
    }).sort((a, b) => b.points - a.points || a.away - b.away);
    const [best, next] = fits;
    if (best && next && next.points === best.points && next.away - best.away < DAY / 2) return 'unclear';
    return best?.id ?? null;
  }

  /** Remove the transaction only this mail reports when the user marks the mail as nonfinancial. */
  async undo(doc: MailMessage): Promise<void> {
    if (doc.posting?.transaction === 'created' && doc.posting.transactionId && this.links.transactionDocs) {
      await this.links.transactionDocs.updateOne(
        { _id: doc.posting.transactionId, userId: doc.userId, ...UNPROVEN, categorySource: { $ne: 'user' }, deletedAt: null },
        { $set: { deletedAt: new Date(), updatedAt: new Date() } },
      );
    }
  }
}
