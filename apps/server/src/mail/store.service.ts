import { createHash, randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { BlobStore } from '../shared/blob-store.js';
import { putImmutable } from '../shared/blob-store.js';
import type { EmailAccount } from '../email/models.js';
import type { GmailService, ParsedGmailMessage } from '../email/services/gmail.service.js';
import {
  INLINE_BODY_BYTES,
  MAX_ATTACHMENT_BYTES,
  TEXT_HEAD_CHARS,
  type MailAttachment,
  type MailCollections,
  type MailMessage,
} from './models.js';

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

/** R2 key of a message body part. Keys only use ids we generated or Gmail's hex ids. */
export function bodyKey(accountId: string, gmailId: string, part: 'text' | 'html') {
  return `mail/${accountId}/${safe(gmailId)}/${part}.gz`;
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

/**
 * Saves one Gmail message whole: headers and small bodies in MongoDB, big
 * bodies (gzipped) and every attachment in R2. Writes to R2 are content
 * addressed or deterministic, so a retry after a crash is harmless.
 */
export class MailStore {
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

    const attachments: MailAttachment[] = [];
    for (const [i, a] of m.attachments.entries()) {
      attachments.push(await this.copyAttachment(account, m.gmailMessageId, i, a));
    }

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
      html: htmlRef || !html ? null : html,
      htmlRef,
      htmlBytes,
      attachments,
      deletedInGmail: false,
      stage: 'stored',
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
    const result = await this.c.messages.updateOne(
      { userId, accountId, gmailId: m.gmailMessageId },
      { $setOnInsert: doc },
      { upsert: true },
    );
    return { inserted: result.upsertedCount > 0 };
  }

  private async copyAttachment(
    account: EmailAccount,
    gmailId: string,
    index: number,
    a: ParsedGmailMessage['attachments'][number],
  ): Promise<MailAttachment> {
    const base = {
      id: attachmentId(index, a.filename),
      filename: a.filename.slice(0, 300),
      mimeType: a.mimeType.slice(0, 200),
      size: a.size,
    };
    if (a.size > MAX_ATTACHMENT_BYTES) return { ...base, status: 'too_large' };
    try {
      const bytes = await this.gmail.getAttachmentBytes(account, gmailId, a.gmailAttachmentId);
      if (bytes.length > MAX_ATTACHMENT_BYTES) return { ...base, size: bytes.length, status: 'too_large' };
      const hash = sha256(bytes);
      const storageKey = attachmentKey(hash);
      await putImmutable(this.blobs, account.userId, storageKey, bytes, 'application/octet-stream');
      return { ...base, size: bytes.length, status: 'stored', sha256: hash, storageKey };
    } catch {
      return { ...base, status: 'failed' };
    }
  }

  /** The full plain text of a message, from MongoDB or R2. */
  async text(m: Pick<MailMessage, 'userId' | 'text' | 'textRef' | 'textHead'>): Promise<string> {
    if (m.text !== null) return m.text;
    if (!m.textRef) return m.textHead;
    return gunzipSync(await this.blobs.get(m.userId, m.textRef)).toString('utf8');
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
    const hashes = [...new Set(docs.flatMap((d) => d.attachments.flatMap((a) => (a.sha256 ? [a.sha256] : []))))];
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
    for (const key of keys) {
      try {
        await this.blobs.delete(userId, key);
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (code !== 'NOT_FOUND' && code !== 'ENOENT') throw error;
      }
    }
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
    return r.deletedCount;
  }
}
