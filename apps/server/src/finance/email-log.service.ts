import type { Filter } from 'mongodb';
import { ApiError, decodeCursor, encodeCursor } from '../shared/http.js';
import type { FinanceCollections, RawMessageDoc } from './models.js';

export const EMAIL_STATUSES = ['parsed', 'duplicate', 'ignored', 'pending_ai', 'ai_done', 'failed'] as const satisfies readonly RawMessageDoc['status'][];

export interface EmailListQuery {
  limit: number;
  cursor?: string;
  status?: RawMessageDoc['status'];
  transactionId?: string;
}

/** The captured financial emails of one user and what Finobix did with each. */
export class EmailLogService {
  constructor(private readonly c: FinanceCollections) {}

  /** Newest first. `counts` covers all of the user's emails, whatever the filter. */
  async list(userId: string, q: EmailListQuery) {
    const filter: Filter<RawMessageDoc> = { userId, source: 'email' };
    if (q.status) filter.status = q.status;
    if (q.transactionId) filter.transactionId = q.transactionId;
    if (q.cursor) {
      const { sortValue, id } = decodeCursor(q.cursor);
      const at = new Date(sortValue);
      filter.$or = [{ receivedAt: { $lt: at } }, { receivedAt: at, _id: { $lt: id } }];
    }
    const [docs, counts] = await Promise.all([
      this.c.rawMessages
        .find(filter, { projection: { body: 0 } })
        .sort({ receivedAt: -1, _id: -1 })
        .limit(q.limit + 1)
        .toArray(),
      this.counts(userId),
    ]);
    const hasMore = docs.length > q.limit;
    const page = (hasMore ? docs.slice(0, q.limit) : docs) as RawMessageDoc[];
    const last = page.at(-1);
    return {
      items: await this.toApi(userId, page),
      counts,
      pagination: { limit: q.limit, hasMore, nextCursor: hasMore && last ? encodeCursor(last.receivedAt.toISOString(), last._id) : null },
    };
  }

  /** One email with the text Finobix read. */
  async get(userId: string, id: string) {
    const doc = await this.c.rawMessages.findOne({ _id: id, userId, source: 'email' });
    if (!doc) throw new ApiError('RESOURCE_NOT_FOUND', 'Email not found.');
    const [item] = await this.toApi(userId, [doc]);
    return { ...item!, body: doc.body ?? null };
  }

  private async counts(userId: string) {
    const rows = await this.c.rawMessages
      .aggregate<{ _id: RawMessageDoc['status']; n: number }>([{ $match: { userId, source: 'email' } }, { $group: { _id: '$status', n: { $sum: 1 } } }])
      .toArray();
    const by = new Map(rows.map((r) => [r._id, r.n]));
    return { total: rows.reduce((a, r) => a + r.n, 0), ...Object.fromEntries(EMAIL_STATUSES.map((s) => [s, by.get(s) ?? 0])) };
  }

  private async toApi(userId: string, docs: RawMessageDoc[]) {
    if (!docs.length) return [];
    const txIds = docs.flatMap((d) => (d.transactionId ? [d.transactionId] : []));
    const [txs, calls] = await Promise.all([
      this.c.transactions.find({ _id: { $in: txIds }, userId, deletedAt: null }).toArray(),
      this.c.aiCalls
        .find({ userId, subjectType: 'raw_message', subjectId: { $in: docs.map((d) => d._id) } }, { projection: { subjectId: 1 } })
        .sort({ createdAt: 1 })
        .toArray(),
    ]);
    const txById = new Map(txs.map((t) => [t._id, t]));
    const callBySubject = new Map(calls.map((c) => [c.subjectId, c._id])); // the latest call wins
    return docs.map((d) => {
      const tx = d.transactionId ? txById.get(d.transactionId) : undefined;
      return {
        id: d._id,
        sender: d.sender,
        subject: d.subject,
        receivedAt: d.receivedAt.toISOString(),
        status: d.status,
        attempts: d.attempts,
        error: d.error,
        /** The AI call that read this email, for GET /v1/ai/calls/:id. */
        aiCallId: callBySubject.get(d._id) ?? null,
        transaction: tx
          ? { id: tx._id, direction: tx.direction, amountPaise: tx.amountPaise, currency: tx.currency, foreignAmount: tx.foreignAmount ?? null, counterparty: tx.counterparty, categoryId: tx.categoryId, status: tx.status }
          : null,
        createdAt: d.createdAt.toISOString(),
        updatedAt: d.updatedAt.toISOString(),
      };
    });
  }
}
