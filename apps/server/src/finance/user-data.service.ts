import type { BlobStore } from '../shared/blob-store.js';
import { categoryRuleToApi } from './category-rules.service.js';
import { captureToApi } from './captures.service.js';
import type { FinanceCollections } from './models.js';
import { balanceToApi, toApi } from './transactions.service.js';

/**
 * Data export and account deletion for everything the finance module stores
 * per user: transactions, raw SMS / emails, captures (plus their images in
 * the blob store) and balances.
 */
export class FinanceUserData {
  constructor(
    private readonly c: FinanceCollections,
    private readonly blobs: BlobStore,
  ) {}

  /** Uses the API serializers, so no storage keys or request fingerprints leak. */
  async export(userId: string) {
    const [transactions, balances, captures, aiCalls, categoryRules] = await Promise.all([
      this.c.transactions.find({ userId, deletedAt: null }).sort({ occurredAt: -1, _id: -1 }).toArray(),
      this.c.balances.find({ userId }).sort({ reportedAt: -1, _id: -1 }).toArray(),
      this.c.captures.find({ userId }).sort({ createdAt: -1, _id: -1 }).toArray(),
      this.c.aiCalls.find({ userId }, { projection: { userId: 0 } }).sort({ createdAt: -1, _id: -1 }).toArray(),
      this.c.categoryRules.find({ userId }).sort({ createdAt: 1, _id: 1 }).toArray(),
    ]);
    return {
      categoryRules: categoryRules.map(categoryRuleToApi),
      transactions: transactions.map(toApi),
      balances: balances.map(balanceToApi),
      captures: captures.map(captureToApi),
      // What a call cost and which model answered are for admins only.
      aiCalls: aiCalls.map(({ _id, createdAt, costUsd: _cost, model: _model, provider: _provider, ...rest }) => ({ id: _id, ...rest, createdAt: createdAt.toISOString() })),
    };
  }

  /**
   * Deletes stored images first, then the documents, so a failed blob delete
   * leaves the capture rows in place and a retry can finish the job.
   */
  async delete(userId: string): Promise<void> {
    const withBlobs = await this.c.captures
      .find({ userId, storageKey: { $type: 'string' } }, { projection: { storageKey: 1 } })
      .toArray();
    for (const capture of withBlobs) await this.blobs.delete(userId, capture.storageKey!);
    await Promise.all([
      this.c.transactions.deleteMany({ userId }),
      this.c.rawMessages.deleteMany({ userId }),
      this.c.captures.deleteMany({ userId }),
      this.c.balances.deleteMany({ userId }),
      this.c.aiCalls.deleteMany({ userId }),
      this.c.categoryRules.deleteMany({ userId }),
      this.c.repairBackups.deleteMany({ userId }),
    ]);
  }
}
