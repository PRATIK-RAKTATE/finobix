import type { BlobStore } from '../shared/blob-store.js';
import type { FinanceCollections } from './models.js';

const DAY_MS = 86_400_000;

export class RetentionService {
  constructor(
    private readonly c: FinanceCollections,
    private readonly blobs: BlobStore,
    private readonly rawMessageDays?: number,
  ) {}

  async run(now = new Date()) {
    const cutoff = new Date(now.getTime() - 30 * DAY_MS);
    for await (const tx of this.c.transactions.find({ deletedAt: { $lt: cutoff, $type: 'date' } })) {
      const { userId } = tx;
      if (tx.captureId) {
        const capture = await this.c.captures.findOne({ userId, _id: tx.captureId, transactionId: tx._id });
        if (capture?.storageKey) {
          // Keep the capture and its idempotency key while removing the image.
          await this.blobs.delete(userId, capture.storageKey);
          await this.c.captures.updateOne({ _id: capture._id, userId }, { $set: { storageKey: null, updatedAt: now } });
        }
      }
      // A retained raw message must not recreate a transaction in a later reparse.
      await this.c.rawMessages.updateMany({ userId, transactionId: tx._id }, { $set: { transactionPurged: true } });
      await this.c.transactions.deleteOne({ userId, _id: tx._id, deletedAt: tx.deletedAt });
    }

    if (this.rawMessageDays === undefined) return;
    const oldBodies = {
      receivedAt: { $lt: new Date(now.getTime() - this.rawMessageDays * DAY_MS) },
      body: { $exists: true },
      $or: [{ claimUntil: null }, { claimUntil: { $lte: now } }],
    };
    await this.c.rawMessages.updateMany(oldBodies, [
      { $set: { updatedAt: now, status: { $cond: [{ $eq: ['$status', 'pending_ai'] }, 'ignored', '$status'] } } },
      { $unset: 'body' },
    ]);
  }
}
