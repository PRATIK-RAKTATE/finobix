import { randomUUID } from 'node:crypto';
import type { Filter } from 'mongodb';
import { ApiError, decodeCursor, encodeCursor } from '../shared/http.js';
import type { AiCallRecorder } from './extraction.service.js';
import type { AiCallDoc, AiCallKind, FinanceCollections } from './models.js';

export interface AiCallListQuery {
  limit: number;
  cursor?: string;
  kind?: AiCallKind;
  status?: AiCallDoc['status'];
  from?: Date;
  to?: Date;
}

/** List row: everything except the (large) input and output. */
function toListItem(d: AiCallDoc) {
  return {
    id: d._id,
    requestId: d.requestId,
    kind: d.kind,
    subjectType: d.subjectType,
    subjectId: d.subjectId,
    capability: d.capability,
    tier: d.tier,
    status: d.status,
    errorCode: d.errorCode,
    errorMessage: d.errorMessage,
    model: d.model,
    provider: d.provider,
    inputTokens: d.inputTokens,
    outputTokens: d.outputTokens,
    costUsd: d.costUsd,
    latencyMs: d.latencyMs,
    createdAt: d.createdAt.toISOString(),
  };
}

/**
 * Per-user log of AI calls (the "AI activity" page). Brainer keeps the global,
 * cross-user log for operators; this one only ever returns the caller's own calls.
 */
export class AiLogService {
  constructor(private readonly c: FinanceCollections) {}

  readonly recorder: AiCallRecorder = async (call) => {
    await this.c.aiCalls.insertOne({ ...call, _id: randomUUID(), createdAt: new Date() });
  };

  async list(userId: string, q: AiCallListQuery) {
    const filter: Filter<AiCallDoc> = { userId };
    if (q.kind) filter.kind = q.kind;
    if (q.status) filter.status = q.status;
    if (q.from || q.to) filter.createdAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lt: q.to } : {}) };
    if (q.cursor) {
      const { sortValue, id } = decodeCursor(q.cursor);
      const at = new Date(sortValue);
      filter.$or = [{ createdAt: { $lt: at } }, { createdAt: at, _id: { $lt: id } }];
    }
    const docs = await this.c.aiCalls
      .find(filter, { projection: { input: 0, output: 0 } })
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .toArray();
    const hasMore = docs.length > q.limit;
    const page = hasMore ? docs.slice(0, q.limit) : docs;
    const last = page.at(-1);
    return {
      items: page.map((d) => toListItem(d as AiCallDoc)),
      pagination: { limit: q.limit, hasMore, nextCursor: hasMore && last ? encodeCursor(last.createdAt.toISOString(), last._id) : null },
    };
  }

  /** Full call with input, output and what Finobix did with the answer. */
  async get(userId: string, id: string) {
    const d = await this.c.aiCalls.findOne({ _id: id, userId });
    if (!d) throw new ApiError('RESOURCE_NOT_FOUND', 'AI call not found.');
    return { ...toListItem(d), input: d.input, output: d.output, outcome: await this.outcome(d) };
  }

  /** Current state of the thing the call was about, described for the user. */
  private async outcome(d: AiCallDoc): Promise<{ summary: string; transactionId: string | null }> {
    if (d.errorCode === 'BUSY') return { summary: 'The AI was busy. Finobix tries again by itself.', transactionId: null };
    if (d.status === 'error') return { summary: `Failed: ${d.errorCode ?? 'error'}. Rules stayed in place.`, transactionId: null };
    if (d.kind.startsWith('itr_')) return { summary: 'ITR processing call completed.', transactionId: null };
    if (d.subjectType === 'transaction') {
      const tx = await this.c.transactions.findOne({ _id: d.subjectId, userId: d.userId });
      if (!tx) return { summary: 'Transaction no longer exists.', transactionId: null };
      if (tx.deletedAt) return { summary: 'Transaction was deleted.', transactionId: null };
      const by = tx.categorySource === 'ai' ? 'set by AI' : tx.categorySource === 'user' ? 'later changed by you' : 'AI kept it uncategorized';
      return { summary: `Category is now "${tx.categoryId}" (${by}).`, transactionId: tx._id };
    }
    if (d.subjectType === 'capture') {
      const cap = await this.c.captures.findOne({ _id: d.subjectId, userId: d.userId });
      if (!cap) return { summary: 'Capture no longer exists.', transactionId: null };
      const text: Record<string, string> = {
        done: 'Created a transaction for your review.',
        no_transaction: 'AI found no completed transaction.',
        failed: 'Extraction failed.',
        pending: 'Waiting to be processed.',
        processing: 'Being processed.',
      };
      if (cap.status === 'no_transaction' && cap.error) return { summary: cap.error, transactionId: null };
      return { summary: text[cap.status] ?? cap.status, transactionId: cap.transactionId };
    }
    const raw = await this.c.rawMessages.findOne({ _id: d.subjectId, userId: d.userId });
    if (!raw) return { summary: 'Message no longer exists.', transactionId: null };
    const text: Record<string, string> = {
      ai_done: 'Created a transaction from this message.',
      ignored: 'AI decided this message is not a transaction.',
      duplicate: 'Same spend was already recorded.',
      failed: 'Extraction failed.',
      pending_ai: 'Waiting to be processed.',
      parsed: 'Now read by the rules.',
    };
    if (raw.status === 'ignored' && raw.error) return { summary: raw.error, transactionId: null };
    return { summary: text[raw.status] ?? raw.status, transactionId: raw.transactionId };
  }

  /** Totals for a period, overall and per kind. */
  async summary(userId: string, from?: Date, to?: Date) {
    const match: Filter<AiCallDoc> = { userId };
    if (from || to) match.createdAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lt: to } : {}) };
    const rows = await this.c.aiCalls
      .aggregate<{ _id: AiCallKind; calls: number; errors: number; inputTokens: number; outputTokens: number; costUsd: number; latencyMs: number }>([
        { $match: match },
        {
          $group: {
            _id: '$kind',
            calls: { $sum: 1 },
            errors: { $sum: { $cond: [{ $eq: ['$status', 'error'] }, 1, 0] } },
            inputTokens: { $sum: { $ifNull: ['$inputTokens', 0] } },
            outputTokens: { $sum: { $ifNull: ['$outputTokens', 0] } },
            costUsd: { $sum: { $ifNull: ['$costUsd', 0] } },
            latencyMs: { $sum: '$latencyMs' },
          },
        },
      ])
      .toArray();
    const byKind = rows.map((r) => ({
      kind: r._id,
      calls: r.calls,
      errors: r.errors,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      costUsd: Number(r.costUsd.toFixed(6)),
      avgLatencyMs: r.calls ? Math.round(r.latencyMs / r.calls) : 0,
    }));
    const sum = (k: 'calls' | 'errors' | 'inputTokens' | 'outputTokens') => byKind.reduce((a, r) => a + r[k], 0);
    return {
      calls: sum('calls'),
      errors: sum('errors'),
      inputTokens: sum('inputTokens'),
      outputTokens: sum('outputTokens'),
      costUsd: Number(byKind.reduce((a, r) => a + r.costUsd, 0).toFixed(6)),
      byKind,
    };
  }
}
