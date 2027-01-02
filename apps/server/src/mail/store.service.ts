import { createHash, randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Filter } from 'mongodb';
import type { BlobStore } from '../shared/blob-store.js';
import { putImmutable } from '../shared/blob-store.js';
import type { EmailAccount } from '../email/models.js';
import { logger } from '../brainer/observe.js';
import { GmailApiError, GmailAuthError, type GmailService, type ParsedGmailMessage } from '../email/services/gmail.service.js';
import { bodyText, cleanText } from '../email/services/sanitize.service.js';
import {
  INLINE_BODY_BYTES,
  MAX_ATTACHMENT_BYTES,
  TEXT_HEAD_CHARS,
  attachmentWaitMs,
  type MailAttachment,
  type MailCollections,
  type MailMessage,
} from './models.js';
import { attachmentsAiReads } from './pipeline.service.js';

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

/** Attachments above this size are downloaded a few at a time per server, so parallel downloads can't exhaust memory. */
const LARGE_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const LARGE_ATTACHMENTS_AT_ONCE = 4;

/** Mail whose failed attachments are downloaded again per mailbox and run. */
const RETRY_BATCH = 20;
/** Wait after an error that says nothing about the attachment (Gmail's rate limit, R2 down); it uses up no try. */
const RETRY_PAUSE_MS = 5 * 60_000;

/** The file was downloaded but could not be written to R2. */
class AttachmentStorageError extends Error {
  constructor(cause: unknown) {
    super(`Storage: ${cause instanceof Error ? cause.message : 'write failed'}`, { cause });
    this.name = 'AttachmentStorageError';
  }
}

const notTheAttachment = (error: unknown) =>
  error instanceof AttachmentStorageError || (error instanceof GmailApiError && (error.status === 429 || error.status === 403));
const reason = (error: unknown) => (error instanceof Error ? error.message.slice(0, 200) : 'unknown');

export type AttachmentRetryDoc = Pick<MailMessage, '_id' | 'userId' | 'gmailId' | 'attachments' | 'stage' | 'updatedAt' | 'isFinance' | 'userCorrected' | 'attachmentTries'>;

/** Not being read by the AI right now. */
const unclaimed = (now: Date) => ({ $or: [{ claimToken: null }, { claimUntil: null }, { claimUntil: { $lte: now } }] });

/** Gmail tabs whose mail is rarely about money: the AI reads it after everything else. */
const LOW_PRIORITY_LABELS = ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_FORUMS'];

/** 1 for promotions, social and forum mail without attachments; 0 otherwise. Low priority is read later, never skipped. */
export function aiPriority(labelIds: string[], attachments: number): number {
  return attachments === 0 && labelIds.some((l) => LOW_PRIORITY_LABELS.includes(l)) ? 1 : 0;
}

/** Marks stored mail from before `aiPriority` existed, so the AI reads it in the same order. */
export async function backfillAiPriority(c: MailCollections): Promise<number> {
  const r = await c.messages.updateMany(
    { stage: 'stored', aiPriority: { $exists: false }, labelIds: { $in: LOW_PRIORITY_LABELS }, 'attachments.0': { $exists: false } },
    { $set: { aiPriority: 1 } },
  );
  return r.modifiedCount;
}

class Slots {
  private free: number;
  private readonly waiting: (() => void)[] = [];
  constructor(size: number) {
    this.free = size;
  }
  async use<T>(work: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    }
  }
}

/** R2 key of a message body part. Keys only use ids we generated or Gmail's hex ids. */
/** Current version of the HTML-to-text rules. Text rebuilt with newer rules gets a new key, as R2 objects are immutable. */
export const TEXT_VERSION = 2;

export function bodyKey(accountId: string, gmailId: string, part: 'text' | 'html', version?: number) {
  return `mail/${accountId}/${safe(gmailId)}/${part}${version ? `.v${version}` : ''}.gz`;
}

export function attachmentKey(hash: string) {
  return `mail/att/${hash}`;
}

function safe(id: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('Invalid Gmail id');
  return id;
}

/** Stable per-message attachment id: Gmail's attachment ids change on every fetch. */
function attachmentId(index: number, filename: string) {
  return sha256(`${index}:${filename}`).slice(0, 16);
}

type GmailAttachment = ParsedGmailMessage['attachments'][number];

const describe = (index: number, a: GmailAttachment) => ({
  id: attachmentId(index, a.filename),
  filename: a.filename.slice(0, 300),
  mimeType: a.mimeType.slice(0, 200),
  size: a.size,
});

/**
 * Saves one Gmail message whole: headers and small bodies in MongoDB, big
 * bodies (gzipped) and every attachment in R2. Writes to R2 are content
 * addressed or deterministic, so a retry after a crash is harmless.
 */
export class MailStore {
  private readonly large = new Slots(LARGE_ATTACHMENTS_AT_ONCE);

  constructor(
    private readonly c: MailCollections,
    private readonly blobs: BlobStore,
    private readonly gmail: Pick<GmailService, 'getAttachmentBytes'>,
  ) {}

  async save(account: EmailAccount, m: ParsedGmailMessage): Promise<{ inserted: boolean }> {
    const { userId, _id: accountId } = account;
    const text = m.textBody ?? '';
    const html = m.htmlBody ?? '';
    const textBytes = Buffer.byteLength(text);
    const htmlBytes = Buffer.byteLength(html);

    let textRef: string | null = null;
    if (textBytes > INLINE_BODY_BYTES) {
      textRef = bodyKey(accountId, m.gmailMessageId, 'text');
      await putImmutable(this.blobs, userId, textRef, gzipSync(text), 'application/gzip');
    }
    let htmlRef: string | null = null;
    if (htmlBytes > INLINE_BODY_BYTES) {
      htmlRef = bodyKey(accountId, m.gmailMessageId, 'html');
      await putImmutable(this.blobs, userId, htmlRef, gzipSync(html), 'application/gzip');
    }

    // In parallel: the Gmail client's throttle keeps them inside the mailbox's quota.
    const attachments: MailAttachment[] = await Promise.all(m.attachments.map(async (a, i) => {
      try {
        return await this.copyAttachment(account, m.gmailMessageId, i, a);
      } catch (error) {
        // Access was revoked: the mail is not saved, and is downloaded whole once the mailbox is connected again.
        if (error instanceof GmailAuthError) throw error;
        logger.warn({ event: 'mail_attachment_failed', accountId, gmailId: m.gmailMessageId, reason: reason(error) });
        return { ...describe(i, a), status: 'failed' as const };
      }
    }));

    const now = new Date();
    const doc: MailMessage = {
      _id: randomUUID(),
      userId,
      accountId,
      gmailId: m.gmailMessageId,
      threadId: m.threadId,
      from: m.from.slice(0, 500),
      fromEmail: m.fromEmail.slice(0, 320),
      to: m.to.slice(0, 50),
      cc: m.cc.slice(0, 50),
      subject: m.subject.slice(0, 1000),
      snippet: m.snippet.slice(0, 500),
      date: new Date(m.date),
      labelIds: m.labelIds,
      sizeEstimate: m.sizeEstimate ?? null,
      text: textRef ? null : text,
      textRef,
      textBytes,
      textHead: text.slice(0, TEXT_HEAD_CHARS),
      textVersion: TEXT_VERSION,
      html: htmlRef || !html ? null : html,
      htmlRef,
      htmlBytes,
      attachments,
      deletedInGmail: false,
      stage: 'stored',
      aiPriority: aiPriority(m.labelIds, m.attachments.length),
      claimUntil: null,
      claimToken: null,
      attempts: 0,
      error: null,
      summary: null,
      isFinance: null,
      mailType: null,
      categoryId: null,
      confidence: null,
      classifiedAt: null,
      extract: null,
      extractedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    try {
      const result = await this.c.messages.updateOne(
        { userId, accountId, gmailId: m.gmailMessageId },
        { $setOnInsert: doc },
        { upsert: true },
      );
      return { inserted: result.upsertedCount > 0 };
    } catch (error) {
      // The same message saved at the same moment by the history follower: already stored.
      if ((error as { code?: number })?.code === 11000) return { inserted: false };
      throw error;
    }
  }

  /** Copies one attachment to R2; throws when Gmail or R2 fails. */
  private async copyAttachment(account: EmailAccount, gmailId: string, index: number, a: GmailAttachment, signal?: AbortSignal): Promise<MailAttachment> {
    const base = describe(index, a);
    if (a.size > MAX_ATTACHMENT_BYTES) return { ...base, status: 'too_large' };
    const copy = async (): Promise<MailAttachment> => {
      const bytes = await this.gmail.getAttachmentBytes(account, gmailId, a.gmailAttachmentId, signal);
      if (!bytes.length && a.size > 0) throw new Error('Gmail returned an empty attachment');
      if (bytes.length > MAX_ATTACHMENT_BYTES) return { ...base, size: bytes.length, status: 'too_large' };
      const hash = sha256(bytes);
      const storageKey = attachmentKey(hash);
      try {
        await putImmutable(this.blobs, account.userId, storageKey, bytes, 'application/octet-stream');
      } catch (error) {
        throw new AttachmentStorageError(error);
      }
      return { ...base, size: bytes.length, status: 'stored', sha256: hash, storageKey };
    };
    return a.size > LARGE_ATTACHMENT_BYTES ? this.large.use(copy) : copy();
  }

  /** Mail of this mailbox with failed attachments whose next try is due, longest waiting first. */
  attachmentsDue(account: EmailAccount, now = new Date()): Promise<AttachmentRetryDoc[]> {
    return this.c.messages
      .find(
        {
          userId: account.userId, accountId: account._id, 'attachments.status': 'failed',
          $and: [{ $or: [{ attachmentRetryAt: null }, { attachmentRetryAt: { $lte: now } }] }, unclaimed(now)],
        } as Filter<MailMessage>,
        { projection: { userId: 1, gmailId: 1, attachments: 1, stage: 1, updatedAt: 1, isFinance: 1, userCorrected: 1, attachmentTries: 1 }, sort: { attachmentRetryAt: 1 }, limit: RETRY_BATCH },
      )
      .toArray();
  }

  /**
   * Downloads the failed attachments of a stored mail again. When a file the AI reads arrives, the mail is read again:
   * the amount may be in it. `load` fetches the message, as Gmail's attachment ids change on every fetch.
   * `stop` means the mailbox should wait: the error was not about this mail.
   */
  async retryAttachments(account: EmailAccount, doc: AttachmentRetryDoc, load: () => Promise<ParsedGmailMessage>, signal?: AbortSignal): Promise<{ arrived: number; stop: boolean }> {
    const next = [...doc.attachments];
    const arrived: MailAttachment[] = [];
    let counted = false;
    let halt: unknown;
    const failed = (error: unknown) => {
      if (signal?.aborted || error instanceof GmailAuthError || notTheAttachment(error)) halt = error;
      else counted = true;
      if (!signal?.aborted) logger.warn({ event: 'mail_attachment_retry_failed', accountId: account._id, id: doc._id, tries: doc.attachmentTries ?? 0, reason: reason(error) });
    };

    let parts: GmailAttachment[] | null = null;
    try {
      parts = (await load()).attachments;
    } catch (error) {
      if (error instanceof GmailApiError && error.status === 404) parts = [];
      else failed(error);
    }
    for (let i = 0; parts && i < next.length && halt === undefined; i++) {
      const old = next[i];
      if (old.status !== 'failed') continue;
      const index = parts.findIndex((p, n) => attachmentId(n, p.filename) === old.id);
      if (index < 0) {
        next[i] = { ...old, status: 'gone' };
        continue;
      }
      try {
        next[i] = await this.copyAttachment(account, doc.gmailId, index, parts[index], signal);
        if (next[i].status === 'stored') arrived.push(next[i]);
      } catch (error) {
        failed(error);
      }
    }

    const now = new Date();
    const tries = (doc.attachmentTries ?? 0) + (counted ? 1 : 0);
    const waiting = next.some((a) => a.status === 'failed');
    // A shutdown or revoked access leaves the mail due; anything else waits for its next turn.
    const later = waiting && !signal?.aborted && !(halt instanceof GmailAuthError)
      ? { attachmentTries: tries, attachmentRetryAt: new Date(now.getTime() + (halt !== undefined ? RETRY_PAUSE_MS : attachmentWaitMs(tries))) } : {};
    const filter = { _id: doc._id, userId: doc.userId, 'attachments.status': 'failed' } as Filter<MailMessage>;
    if (next.every((a, i) => a === doc.attachments[i])) {
      // updatedAt stays: the AI retry counts from it.
      if (Object.keys(later).length) await this.c.messages.updateOne(filter, { $set: later });
    } else {
      const read = new Set(attachmentsAiReads(next).map((a) => a.id));
      const readAgain = doc.stage === 'extracted' && !(doc.userCorrected && doc.isFinance === false) && arrived.some((a) => read.has(a.id));
      const unset = { ...(waiting ? {} : { attachmentTries: '', attachmentRetryAt: '' }), ...(arrived.length ? { match: '' } : {}) };
      const r = await this.c.messages.updateOne({ ...filter, updatedAt: doc.updatedAt, ...unclaimed(now) } as Filter<MailMessage>, {
        $set: {
          attachments: next, updatedAt: now, ...later,
          ...(readAgain ? { stage: 'classified', attempts: 0, error: null, claimUntil: null, claimToken: null } : {}),
        },
        ...(Object.keys(unset).length ? { $unset: unset } : {}),
      } as never);
      if (!r.matchedCount) {
        // Changed meanwhile: still due, so it is tried again. Deleted meanwhile: leave no file behind.
        if (!(await this.c.messages.findOne(filter, { projection: { _id: 1 } }))) await this.deleteUnused(doc.userId, arrived.map((a) => a.sha256!));
        arrived.length = 0;
      }
    }
    if (signal?.aborted || halt instanceof GmailAuthError) throw halt ?? signal?.reason;
    return { arrived: arrived.length, stop: halt !== undefined };
  }

  private async deleteUnused(userId: string, hashes: string[]) {
    for (const hash of new Set(hashes)) {
      if (!(await this.c.messages.findOne({ userId, 'attachments.sha256': hash }, { projection: { _id: 1 } }))) await this.deleteBlob(userId, attachmentKey(hash));
    }
  }

  private async deleteBlob(userId: string, key: string) {
    try {
      await this.blobs.delete(userId, key);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code !== 'NOT_FOUND' && code !== 'ENOENT') throw error;
    }
  }

  /** The full plain text of a message, from MongoDB or R2. */
  async text(m: Pick<MailMessage, 'userId' | 'text' | 'textRef' | 'textHead'>): Promise<string> {
    if (m.text !== null) return m.text;
    if (!m.textRef) return m.textHead;
    return gunzipSync(await this.blobs.get(m.userId, m.textRef)).toString('utf8');
  }

  /**
   * Rebuilds a stored message's plain text from its stored HTML with the current rules (no Gmail call).
   * The old R2 text object is deleted only after MongoDB points at the new text. Safe to run twice.
   */
  async rebuildText(m: MailMessage): Promise<{ changed: boolean; text: string; old: string }> {
    const old = await this.text(m);
    const html = await this.html(m);
    const text = html ? bodyText(old, html) : cleanText(old);
    const filter = { _id: m._id, userId: m.userId };
    if (text === old) {
      await this.c.messages.updateOne(filter, { $set: { textVersion: TEXT_VERSION } });
      return { changed: false, text, old };
    }
    let textRef: string | null = null;
    if (Buffer.byteLength(text) > INLINE_BODY_BYTES) {
      textRef = bodyKey(m.accountId, m.gmailId, 'text', TEXT_VERSION);
      await putImmutable(this.blobs, m.userId, textRef, gzipSync(text), 'application/gzip');
    }
    await this.c.messages.updateOne(filter, {
      $set: { text: textRef ? null : text, textRef, textHead: text.slice(0, TEXT_HEAD_CHARS), textVersion: TEXT_VERSION, updatedAt: new Date() },
      // The statement bill matcher reads amounts and references from `match`: rebuild it from the new text.
      $unset: { match: '' },
    } as never);
    if (m.textRef && m.textRef !== textRef) {
      await this.blobs.delete(m.userId, m.textRef).catch((error: unknown) => {
        const code = (error as { code?: string })?.code;
        if (code !== 'NOT_FOUND' && code !== 'ENOENT') throw error;
      });
    }
    return { changed: true, text, old };
  }

  /** The sanitized HTML of a message, from MongoDB or R2; null when the mail has no HTML part. */
  async html(m: Pick<MailMessage, 'userId' | 'html' | 'htmlRef'>): Promise<string | null> {
    if (m.html !== null) return m.html;
    if (!m.htmlRef) return null;
    return gunzipSync(await this.blobs.get(m.userId, m.htmlRef)).toString('utf8');
  }

  attachmentBytes(userId: string, storageKey: string): Promise<Buffer> {
    return this.blobs.get(userId, storageKey);
  }

  /**
   * Removes messages and their R2 objects. An attachment shared with a message
   * that is kept stays in R2. Leaves a tombstone so the mail is never fetched again.
   */
  async purge(userId: string, docs: MailMessage[], options: { tombstone: boolean }): Promise<number> {
    if (!docs.length) return 0;
    const ids = docs.map((d) => d._id);
    let files = docs.map((d) => d.attachments);
    if (files.some((list) => list.some((a) => a.status === 'failed'))) {
      // Ends a retry that is running now: what it saved before this is read below, what comes later it removes itself.
      await this.c.messages.updateMany(
        { userId, _id: { $in: ids }, 'attachments.status': 'failed' },
        { $set: { 'attachments.$[a].status': 'gone' } },
        { arrayFilters: [{ 'a.status': 'failed' }] },
      );
      files = (await this.c.messages.find({ userId, _id: { $in: ids } }, { projection: { attachments: 1 } }).toArray()).map((d) => d.attachments);
    }
    const hashes = [...new Set(files.flatMap((list) => list.flatMap((a) => (a.sha256 ? [a.sha256] : []))))];
    const stillUsed = new Set(
      hashes.length
        ? (await this.c.messages
            .find({ userId, _id: { $nin: ids }, 'attachments.sha256': { $in: hashes } }, { projection: { attachments: 1 } })
            .toArray()).flatMap((d) => d.attachments.map((a) => a.sha256))
        : [],
    );
    const keys = [
      ...docs.flatMap((d) => [d.textRef, d.htmlRef].filter((k): k is string => !!k)),
      ...hashes.filter((h) => !stillUsed.has(h)).map(attachmentKey),
    ];
    for (const key of keys) await this.deleteBlob(userId, key);
    if (options.tombstone) {
      const now = new Date();
      await this.c.tombstones.bulkWrite(
        docs.map((d) => ({
          updateOne: {
            filter: { _id: `${d.accountId}:${d.gmailId}` },
            update: { $setOnInsert: { _id: `${d.accountId}:${d.gmailId}`, userId, accountId: d.accountId, gmailId: d.gmailId, purgedAt: now } },
            upsert: true,
          },
        })),
        { ordered: false },
      );
    }
    const r = await this.c.messages.deleteMany({ userId, _id: { $in: ids } });
    await this.c.searchText.deleteMany({ userId, _id: { $in: ids } });
    return r.deletedCount;
  }
}
