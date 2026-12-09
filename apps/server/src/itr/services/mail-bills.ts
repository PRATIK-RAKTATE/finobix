import { randomUUID } from 'node:crypto';
import { ItrSection, type ItrBillFields } from '@finobix/contracts';
import type { MailBillInput, MailBillSink } from '../../mail/post.service.js';
import { putImmutable, type BlobStore } from '../../shared/blob-store.js';
import { fyOf } from '../extraction.types.js';
import type { Bill, ItrCollections } from '../models.js';

/** Bill ids from the full-mailbox store: "mail:<mail id>", so they never collide with Gmail-discovery ids. */
export const mailMessageId = (mailId: string) => `mail:${mailId}`;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A bill's fields from what the mail pipeline's AI already read, or null when that read can't be trusted for
 * matching (amount not written in the mail, read from images, or a statement / tax document).
 */
export function mailBillFields(input: Pick<MailBillInput, 'extract' | 'mailType' | 'subject' | 'fromEmail'>): ItrBillFields | null {
  const e = input.extract;
  if (!e || e.fromImages || !e.amountGrounded || e.direction === 'credit') return null;
  if (input.mailType === 'statement' || input.mailType === 'tax_doc') return null;
  const foreign = e.amountPaise === null && e.foreignAmount && /^[A-Z]{3}$/.test(e.foreignAmount.currency) && e.foreignAmount.currency !== 'INR'
    ? e.foreignAmount : null;
  if ((e.amountPaise ?? 0) <= 0 && !foreign) return null;
  const section = ItrSection.safeParse(e.itrSectionHint);
  return {
    documentType: input.mailType === 'receipt' || (input.mailType === 'other' && e.direction === 'debit' && e.moneyMoved !== false) ? 'receipt'
      : input.mailType === 'invoice' || input.mailType === 'bill' || input.mailType === 'subscription' ? 'invoice'
      : input.mailType === 'insurance' ? 'insurance_premium' : 'other',
    title: (e.title || input.subject).slice(0, 200), description: e.summary.slice(0, 2000), purpose: '',
    vendorName: (e.merchant ?? input.fromEmail.split('@').at(-1) ?? '').slice(0, 300),
    vendorGstin: null, invoiceNumber: e.invoiceNo?.slice(0, 200) ?? null,
    invoiceDate: DATE.test(e.txnDate) ? e.txnDate : null, paymentMethod: e.upiVpa ? 'UPI' : null,
    subtotalPaise: null, cgstPaise: null, sgstPaise: null, igstPaise: null, taxTotalPaise: e.gstPaise,
    totalPaise: foreign ? null : e.amountPaise, foreignAmount: foreign, lineItems: [],
    itrSection: section.success ? section.data : 'unknown',
  };
}

/**
 * Bills found by the full-mailbox store. Each document is copied into ITR's
 * own storage (so deleting the mail later doesn't break the bill or the ZIP)
 * and queued as a standalone candidate, which ITR's extractor reads and the
 * matcher links to transactions and statement rows.
 */
export class MailBills implements MailBillSink {
  constructor(
    private readonly c: ItrCollections,
    private readonly blobs: BlobStore,
    /** Makes sure the ITR worker picks this user up. */
    private readonly wake: (userId: string, fy?: string) => Promise<void>,
  ) {}

  async fromMail(userId: string, input: MailBillInput, options: { prefill?: boolean } = {}): Promise<string[]> {
    const fy = fyOf(input.date);
    // Found for a statement row: matched now from the mail's own AI read; the user can choose "Re-extract" for ITR fields.
    const fields = options.prefill ? mailBillFields(input) : null;
    let changed = false;
    const messageId = mailMessageId(input.mailId);
    const ids: string[] = [];
    const files = input.attachments.length ? input.attachments : [undefined];
    for (const file of files) {
      const reads = input.extract?.attachmentsRead ?? [];
      const prefill = fields && (file ? (reads.length === 1 && reads[0] === file.filename && files.filter(item => item?.filename === file.filename).length === 1)
        || (!reads.length && files.length === 1) : !reads.length);
      const extracted = prefill ? {
        status: 'needs_review' as const, extraction: fields,
        validation: { passed: false, issues: [{ code: 'low_confidence' as const, severity: 'blocking' as const,
          message: 'Filled in from the email summary. Check it, or choose Re-extract to read the full bill.' }] },
      } : undefined;
      const storageKey = file ? `itr/docs/mail/${file.sha256}` : `itr/docs/mail/${input.mailId}/text`;
      const identity = { userId, fy, messageId, attachmentId: file ? `mail-${input.mailId}-${file.id}` : { $exists: false } };
      const existing = await this.c.bills.findOne(identity, { projection: { _id: 1, transactionId: 1 } });
      if (existing) {
        if (input.transactionId && !existing.transactionId) {
          await this.c.bills.updateOne({ userId, _id: existing._id }, { $set: { transactionId: input.transactionId } });
        }
        if (extracted) {
          const result = await this.c.bills.updateOne({ userId, _id: existing._id, status: 'candidate', forceEscalation: { $exists: false } },
            { $set: { ...extracted, updatedAt: Date.now() }, $unset: { error: '' } });
          changed ||= result.modifiedCount > 0;
        }
        ids.push(existing._id);
        continue;
      }
      const bytes = file ? await file.read() : Buffer.from(input.bodyText);
      const mimeType = file?.mimeType || 'text/plain';
      await this.c.originals.updateOne({ userId, key: storageKey }, { $setOnInsert: { _id: randomUUID(), userId, key: storageKey } }, { upsert: true });
      await putImmutable(this.blobs, userId, storageKey, bytes, mimeType);
      const now = Date.now();
      const bill: Bill = {
        _id: randomUUID(), userId, fy, origin: 'gmail', accountId: input.accountId, mailbox: input.mailbox, messageId,
        ...(file ? { attachmentId: `mail-${input.mailId}-${file.id}` } : {}),
        storageKey, originalReady: true, standalone: true,
        documentSource: file ? 'attachment' : 'email_body',
        filename: file?.filename ?? 'email.txt', mimeType,
        subject: input.subject, fromEmail: input.fromEmail, emailDate: input.date,
        ...(input.transactionId ? { transactionId: input.transactionId } : {}),
        reasons: [], status: 'candidate', createdAt: now, updatedAt: now, ...extracted,
      };
      try {
        const result = await this.c.bills.updateOne(identity, { $setOnInsert: bill }, { upsert: true });
        changed ||= result.upsertedCount > 0;
      } catch (error) {
        if ((error as { code?: number })?.code !== 11000) throw error;
      }
      const saved = await this.c.bills.findOne(identity, { projection: { _id: 1 } });
      if (saved) ids.push(saved._id);
    }
    if (changed) await this.wake(userId, fy);
    return ids;
  }

  async forget(userId: string, mailId: string): Promise<void> {
    await this.c.bills.updateMany(
      { userId, messageId: mailMessageId(mailId), status: { $in: ['candidate', 'extracted', 'needs_review', 'needs_password', 'error'] } },
      { $set: { status: 'rejected', updatedAt: Date.now() }, $unset: { duplicateOf: '' } },
    );
  }
}
