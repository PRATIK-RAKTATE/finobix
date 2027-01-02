import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { logger } from '../brainer/observe.js';
import type { BlobStore } from '../shared/blob-store.js';
import { AiPausedError } from '../shared/ai-credits.js';
import { ApiError } from '../shared/http.js';
import { currencyProblem, foreignAmount, isRetryable, type Extracted, type Extractor } from './extraction.service.js';
import type { CaptureDoc, FinanceCollections, RawMessageDoc } from './models.js';
import { institutionKey, requestHash, type NewTransaction, type TransactionsService } from './transactions.service.js';

const MAX_ATTEMPTS = 5;
const CLAIM_MS = 2 * 60_000;
const backoffMs = (attempt: number) => Math.min(60 * 60_000, 30_000 * 2 ** attempt);

export const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);

export function captureToApi(doc: CaptureDoc) {
  return {
    id: doc._id,
    kind: doc.kind,
    status: doc.status,
    text: doc.text,
    contentType: doc.contentType,
    sizeBytes: doc.sizeBytes,
    note: doc.note,
    error: doc.status === 'failed' || doc.status === 'no_transaction' ? doc.error : null,
    transactionId: doc.transactionId,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

/** Turns a validated AI extraction into transaction fields. */
function fromExtracted(e: Extracted, fallbackDate: Date): Omit<NewTransaction, 'source' | 'sourceRef' | 'status'> {
  const day = e.occurredOn ? new Date(`${e.occurredOn}T12:00:00+05:30`) : null;
  const occurredAt = day && !Number.isNaN(day.getTime()) && day.getTime() <= Date.now() + 86_400_000 ? day : fallbackDate;
  const foreign = foreignAmount(e);
  return {
    direction: e.direction,
    amountPaise: foreign ? 0 : Math.round(e.amount * 100),
    currency: 'INR',
    foreignAmount: foreign,
    occurredAt,
    institution: e.institution?.trim() ? institutionKey(e.institution) : null,
    accountKind: e.accountLast4 ? (e.channel === 'card' ? 'card' : 'bank') : 'unknown',
    accountLast4: e.accountLast4 ? e.accountLast4.slice(-4) : null,
    channel: e.channel,
    counterparty: e.merchant,
    reference: null,
    balancePaise: null,
    categoryId: e.categoryId,
    categorySource: 'ai',
    note: null,
  };
}

/**
 * Receipts / screenshots / pasted text dropped into the app, plus SMS and
 * emails the rule parser could not read. All AI work runs in the background
 * worker; the API returns 202 immediately.
 */
export class CapturesService {
  constructor(
    private readonly c: FinanceCollections,
    private readonly transactions: TransactionsService,
    private readonly blobs: BlobStore,
    private readonly extractor: Extractor,
    /** Admin switch for the extra AI categorization pass; off unless turned on. */
    private readonly categorizationEnabled: () => Promise<boolean> = async () => false,
    /** AI has no credits: captures and messages stay waiting, unclaimed. */
    private readonly aiPaused: () => Promise<boolean> = async () => false,
  ) {}

  private async createIdempotent(doc: CaptureDoc): Promise<{ doc: CaptureDoc; created: boolean }> {
    if (doc.idempotencyKey) {
      const existing = await this.c.captures.findOne({ userId: doc.userId, idempotencyKey: doc.idempotencyKey });
      if (existing) {
        if (existing.requestHash !== doc.requestHash) throw new ApiError('IDEMPOTENCY_CONFLICT');
        return { doc: existing, created: false };
      }
    }
    try {
      await this.c.captures.insertOne(doc);
      return { doc, created: true };
    } catch (error) {
      if ((error as { code?: number }).code === 11000 && doc.idempotencyKey) {
        const existing = await this.c.captures.findOne({ userId: doc.userId, idempotencyKey: doc.idempotencyKey });
        if (existing && existing.requestHash === doc.requestHash) return { doc: existing, created: false };
        throw new ApiError('IDEMPOTENCY_CONFLICT');
      }
      throw error;
    }
  }

  private base(userId: string, kind: CaptureDoc['kind'], idempotencyKey: string | null): CaptureDoc {
    const now = new Date();
    return {
      _id: randomUUID(),
      userId,
      kind,
      status: 'pending',
      text: null,
      storageKey: null,
      contentType: null,
      sizeBytes: null,
      note: null,
      requestHash: null,
      idempotencyKey,
      attempts: 0,
      claimUntil: null,
      error: null,
      transactionId: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  async createText(userId: string, input: { text: string; note?: string }, idempotencyKey: string | null) {
    const doc = this.base(userId, 'text', idempotencyKey);
    doc.text = input.text;
    doc.note = input.note ?? null;
    doc.requestHash = requestHash({ kind: 'text', text: input.text, note: input.note ?? null });
    return this.createIdempotent(doc);
  }

  async createImage(userId: string, file: { buffer: Buffer; contentType: string }, note: string | undefined, idempotencyKey: string | null) {
    if (!IMAGE_TYPES.has(file.contentType)) {
      throw new ApiError('UNSUPPORTED_MEDIA_TYPE', 'Upload a JPEG, PNG, WebP or HEIC image.');
    }
    const doc = this.base(userId, 'image', idempotencyKey);
    doc.contentType = file.contentType;
    doc.sizeBytes = file.buffer.length;
    doc.note = note ?? null;
    doc.requestHash = requestHash({ kind: 'image', sha: requestHash(file.buffer.toString('base64')), note: note ?? null });
    if (idempotencyKey) {
      const existing = await this.c.captures.findOne({ userId, idempotencyKey });
      if (existing) {
        if (existing.requestHash !== doc.requestHash) throw new ApiError('IDEMPOTENCY_CONFLICT');
        return { doc: existing, created: false };
      }
    }
    doc.storageKey = `captures/${doc._id}`;
    await this.blobs.put(userId, doc.storageKey, file.buffer, file.contentType);
    try {
      const result = await this.createIdempotent(doc);
      if (!result.created) await this.blobs.delete(userId, doc.storageKey);
      return result;
    } catch (error) {
      // A conflict confirms this upload did not own the idempotency key.
      if (error instanceof ApiError && error.code === 'IDEMPOTENCY_CONFLICT') {
        await this.blobs.delete(userId, doc.storageKey);
      }
      throw error;
    }
  }

  async get(userId: string, id: string) {
    const doc = await this.c.captures.findOne({ _id: id, userId });
    if (!doc) throw new ApiError('RESOURCE_NOT_FOUND', 'Capture not found.');
    return doc;
  }

  async list(userId: string, status?: CaptureDoc['status'], limit = 50) {
    return this.c.captures
      .find({ userId, ...(status ? { status } : {}) })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
  }

  async image(userId: string, id: string) {
    const doc = await this.get(userId, id);
    if (doc.kind !== 'image' || !doc.storageKey) throw new ApiError('RESOURCE_NOT_FOUND', 'Capture has no image.');
    return { body: await this.blobs.get(userId, doc.storageKey), contentType: doc.contentType ?? 'application/octet-stream' };
  }

  /** Claims and processes one pending capture. Returns false when there is nothing to do. */
  async processNextCapture(): Promise<boolean> {
    if (await this.aiPaused()) return false;
    const now = new Date();
    const doc = await this.c.captures.findOneAndUpdate(
      { status: { $in: ['pending', 'processing'] }, $or: [{ claimUntil: null }, { claimUntil: { $lte: now } }] },
      { $set: { status: 'processing', claimUntil: new Date(now.getTime() + CLAIM_MS), updatedAt: now }, $inc: { attempts: 1 } },
      { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
    if (!doc) return false;
    try {
      const extracted =
        doc.kind === 'image'
          ? await this.extractor.fromImage(await this.blobs.get(doc.userId, doc.storageKey!), doc.contentType!, doc.note ?? undefined, {
              userId: doc.userId,
              kind: 'capture_image',
              subjectType: 'capture',
              subjectId: doc._id,
            })
          : await this.extractor.fromText(doc.text!, doc.note ?? undefined, {
              userId: doc.userId,
              kind: 'capture_text',
              subjectType: 'capture',
              subjectId: doc._id,
            });
      if (!extracted.isTransaction || extracted.amount <= 0) {
        await this.c.captures.updateOne({ _id: doc._id }, { $set: { status: 'no_transaction', claimUntil: null, error: null, updatedAt: new Date() } });
        return true;
      }
      const problem = currencyProblem(extracted);
      if (problem) {
        await this.c.captures.updateOne({ _id: doc._id }, { $set: { status: 'no_transaction', claimUntil: null, error: problem, updatedAt: new Date() } });
        return true;
      }
      const stored = await this.transactions.insert(
        doc.userId,
        {
          ...fromExtracted(extracted, doc.createdAt),
          source: doc.kind,
          sourceRef: doc._id,
          status: 'confirmed',
          confirmedBy: 'auto',
          note: doc.note,
          captureId: doc._id,
        },
        { checkDuplicates: false },
      );
      await this.c.captures.updateOne(
        { _id: doc._id },
        { $set: { status: 'done', transactionId: stored.doc._id, claimUntil: null, error: null, updatedAt: new Date() } },
      );
    } catch (error) {
      await this.fail('captures', doc._id, doc.attempts, error);
    }
    return true;
  }

  /** Claims and processes one SMS / email that the rule parser could not read. */
  async processNextRawMessage(): Promise<boolean> {
    if (await this.aiPaused()) return false;
    const now = new Date();
    const doc = await this.c.rawMessages.findOneAndUpdate(
      { status: 'pending_ai', body: { $exists: true }, $or: [{ claimUntil: null }, { claimUntil: { $lte: now } }] },
      { $set: { claimUntil: new Date(now.getTime() + CLAIM_MS), updatedAt: now }, $inc: { attempts: 1 } },
      { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
    if (!doc) return false;
    try {
      const text = doc.subject ? `From: ${doc.sender}\nSubject: ${doc.subject}\n\n${doc.body}` : `From: ${doc.sender}\n${doc.body}`;
      const extracted = await this.extractor.fromText(text, undefined, {
        userId: doc.userId,
        kind: doc.source === 'email' ? 'email' : 'sms',
        subjectType: 'raw_message',
        subjectId: doc._id,
      });
      if (!extracted.isTransaction || extracted.amount <= 0) {
        await this.c.rawMessages.updateOne({ _id: doc._id }, { $set: { status: 'ignored', claimUntil: null, error: null, updatedAt: new Date() } });
        return true;
      }
      const problem = currencyProblem(extracted);
      if (problem) {
        await this.c.rawMessages.updateOne({ _id: doc._id }, { $set: { status: 'ignored', claimUntil: null, error: problem, updatedAt: new Date() } });
        return true;
      }
      const stored = await this.transactions.insert(
        doc.userId,
        {
          ...fromExtracted(extracted, doc.receivedAt),
          source: doc.source,
          sourceRef: doc.sourceRef,
          status: 'confirmed',
          // Bank alerts are reliable; what AI reads from merchant emails stays open to correction.
          confirmedBy: doc.source === 'sms' && extracted.currency === 'INR' ? null : 'auto',
          rawMessageId: doc._id,
        },
        { checkDuplicates: true },
      );
      const status: RawMessageDoc['status'] = stored.duplicateOf ? 'duplicate' : 'ai_done';
      await this.c.rawMessages.updateOne(
        { _id: doc._id },
        { $set: { status, transactionId: stored.doc._id, claimUntil: null, error: null, updatedAt: new Date() } },
      );
    } catch (error) {
      await this.fail('rawMessages', doc._id, doc.attempts, error);
    }
    return true;
  }

  private async fail(collection: 'captures' | 'rawMessages', id: string, attempts: number, error: unknown) {
    if (error instanceof AiPausedError) {
      // Not this item's fault: back to waiting as if it was never claimed.
      const release = { $set: { claimUntil: error.retryAfterMs ? new Date(Date.now() + error.retryAfterMs) : null, updatedAt: new Date() }, $inc: { attempts: -1 } };
      if (collection === 'captures') await this.c.captures.updateOne({ _id: id }, { ...release, $set: { ...release.$set, status: 'pending' } });
      else await this.c.rawMessages.updateOne({ _id: id }, release);
      return;
    }
    // An unreadable answer for a message may be fine from the next model. Uploads fail at once: the user is waiting.
    const retry = (isRetryable(error) || (collection === 'rawMessages' && error instanceof ZodError)) && attempts < MAX_ATTEMPTS;
    const message = error instanceof Error ? error.message.slice(0, 200) : 'Extraction failed';
    logger.warn({ event: 'finance_extraction_failed', collection, id, attempts, retry, reason: message });
    const set = retry
      ? { claimUntil: new Date(Date.now() + backoffMs(attempts)), error: message, updatedAt: new Date() }
      : { status: 'failed' as const, claimUntil: null, error: message, updatedAt: new Date() };
    if (collection === 'captures') {
      await this.c.captures.updateOne({ _id: id }, { $set: retry ? { ...set, status: 'pending' as const } : set });
    } else {
      await this.c.rawMessages.updateOne({ _id: id }, { $set: set });
    }
  }

  /**
   * LLM-assisted categorization (SOW module 7): rule-parsed debits left as
   * "uncategorized" get one AI attempt. User-chosen categories are never touched.
   * Only runs while an admin has turned it on (AI settings); off by default.
   */
  async categorizeNext(): Promise<boolean> {
    if (!(await this.categorizationEnabled()) || (await this.aiPaused())) return false;
    const doc = await this.c.transactions.findOneAndUpdate(
      { categoryId: 'uncategorized', categorySource: 'rule', categoryRuleId: null, aiCategorizedAt: null, deletedAt: null },
      { $set: { aiCategorizedAt: new Date() } },
      { sort: { createdAt: 1 } },
    );
    if (!doc) return false;
    try {
      const raw = doc.rawMessageId ? await this.c.rawMessages.findOne({ _id: doc.rawMessageId }) : null;
      const categoryId = await this.extractor.categorize(
        {
          counterparty: doc.counterparty,
          channel: doc.channel,
          direction: doc.direction,
          amountPaise: doc.amountPaise,
          text: raw?.body ?? null,
        },
        { userId: doc.userId, kind: 'categorize', subjectType: 'transaction', subjectId: doc._id },
      );
      if (categoryId !== 'uncategorized') {
        // Only apply if the user hasn't changed it meanwhile.
        await this.c.transactions.updateOne(
          { _id: doc._id, categoryId: 'uncategorized', categorySource: 'rule', categoryRuleId: null, deletedAt: null },
          { $set: { categoryId, categorySource: 'ai', updatedAt: new Date() } },
        );
      }
    } catch (error) {
      if (isRetryable(error)) {
        // Rules-only fallback: leave the rule category and try again in an hour.
        await this.c.transactions.updateOne({ _id: doc._id }, { $set: { aiCategorizedAt: null } });
        throw error;
      }
    }
    return true;
  }
}
