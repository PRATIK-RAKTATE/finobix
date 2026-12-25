import { setTimeout as delay } from 'node:timers/promises';
import type { Collection } from 'mongodb';

type Bucket = { _id: string; tokens: number; updatedAt: Date };

/** Shared by all server processes. Finance can use a reserve that ITR cannot consume. */
export class AiRate {
  private readonly reserve: number;

  constructor(
    private readonly buckets: Collection<Bucket>,
    private readonly rpm: number,
    private readonly bucket = 'inference',
  ) {
    this.reserve = Math.max(1, Math.floor(rpm / 4));
  }

  async take(priority: 'finance' | 'itr', signal?: AbortSignal): Promise<void> {
    const floor = priority === 'itr' ? this.reserve : 0;
    const key = { _id: this.bucket };
    const refill = { $min: [this.rpm, { $add: ['$tokens', { $multiply: [{ $max: [0, { $subtract: ['$$NOW', '$updatedAt'] }] }, this.rpm / 60_000] }] }] };
    await this.buckets.updateOne(key, { $setOnInsert: { ...key, tokens: this.rpm, updatedAt: new Date() } }, { upsert: true })
      .catch(error => { if (error?.code !== 11000) throw error; });
    for (;;) {
      signal?.throwIfAborted();
      const consumed = await this.buckets.updateOne(
        { ...key, $expr: { $gte: [refill, floor + 1] } },
        [{ $set: { tokens: { $subtract: [refill, 1] }, updatedAt: '$$NOW' } }],
      );
      if (consumed.matchedCount) return;
      await delay(Math.max(50, 30_000 / this.rpm), undefined, { signal });
    }
  }
}
