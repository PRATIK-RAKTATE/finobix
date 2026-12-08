import { randomUUID } from 'node:crypto';
import type { MailBillInput, MailBillSink } from '../../mail/post.service.js';
import { putImmutable, type BlobStore } from '../../shared/blob-store.js';
import { fyOf } from '../extraction.types.js';
import type { Bill, ItrCollections } from '../models.js';

/** Bill ids from the full-mailbox store: "mail:<mail id>", so they never collide with Gmail-discovery ids. */
export const mailMessageId = (mailId: string) => `mail:${mailId}`;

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
    private readonly wake: (userId: string) => Promise<void>,
  ) {}

  async fromMail(userId: string, input: MailBillInput): Promise<string[]> {
    const fy = fyOf(input.date);
    const messageId = mailMessageId(input.mailId);
    const ids: string[] = [];
    const files = input.attachments.length ? input.attachments : [undefined];
    for (const file of files) {
      const storageKey = file ? `itr/docs/mail/${file.sha256}` : `itr/docs/mail/${input.mailId}/text`;
      const identity = { userId, fy, messageId, attachmentId: file ? `mail-${input.mailId}-${file.id}` : { $exists: false } };
      const existing = await this.c.bills.findOne(identity, { projection: { _id: 1, transactionId: 1 } });
      if (existing) {
        if (input.transactionId && !existing.transactionId) {
          await this.c.bills.updateOne({ userId, _id: existing._id }, { $set: { transactionId: input.transactionId } });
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
        reasons: [], status: 'candidate', createdAt: now, updatedAt: now,
      };
      try {
        await this.c.bills.updateOne(identity, { $setOnInsert: bill }, { upsert: true });
      } catch (error) {
        if ((error as { code?: number })?.code !== 11000) throw error;
      }
      const saved = await this.c.bills.findOne(identity, { projection: { _id: 1 } });
      if (saved) ids.push(saved._id);
    }
    if (ids.length) await this.wake(userId);
    return ids;
  }

  async forget(userId: string, mailId: string): Promise<void> {
    await this.c.bills.updateMany(
      { userId, messageId: mailMessageId(mailId), status: { $in: ['candidate', 'extracted', 'needs_review', 'needs_password', 'error'] } },
      { $set: { status: 'rejected', updatedAt: Date.now() }, $unset: { duplicateOf: '' } },
    );
  }
}
