import { createHash } from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import { putImmutable, type BlobStore } from '../../shared/blob-store.js';
import { ApiError } from '../../shared/http.js';
import type { EmailAccount, EmailAttachment, EmailMessageLite } from '../models.js';
import type { GmailService, ParsedGmailAttachment, ParsedGmailMessage } from './gmail.service.js';

export const MAX_ITR_FILE_BYTES = 15 * 1024 * 1024;
const MAX_MESSAGE_BYTES = 200_000;

export type RemoteEmailRef = { accountId: string; gmailMessageId: string };

export interface EmailSource {
  search(userId: string, query: string, accountIds?: string[]): AsyncIterable<RemoteEmailRef>;
  getMessage(userId: string, ref: RemoteEmailRef): Promise<ParsedGmailMessage | null>;
  saveCandidate(userId: string, ref: RemoteEmailRef, message: ParsedGmailMessage, attachments: ParsedGmailAttachment[]): Promise<{
    message: EmailMessageLite;
    attachments: EmailAttachment[];
  } | null>;
  getSavedMessage(userId: string, id: string): Promise<EmailMessageLite | null>;
  getAttachment(userId: string, id: string, allowFetch?: boolean): Promise<{ attachment: EmailAttachment; bytes: Buffer }>;
  delete(userId: string): Promise<void>;
}

function stableId(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export async function createEmailSource(db: Db, accounts: Collection<EmailAccount>, gmail: GmailService, blobs: BlobStore): Promise<EmailSource> {
  const messages = db.collection<EmailMessageLite>('email_messages_lite');
  const attachments = db.collection<EmailAttachment>('email_attachments');
  await Promise.all([
    messages.createIndex({ userId: 1, accountId: 1, gmailMessageId: 1 }, { unique: true }),
    attachments.createIndex({ userId: 1, messageId: 1, gmailAttachmentId: 1 }, { unique: true }),
  ]);

  const connected = { status: { $ne: 'disconnected' as const }, credentials: { $exists: true } };
  const resolve = (userId: string, accountId: string) => accounts.findOne({ userId, _id: accountId, ...connected });

  return {
    async *search(userId, query, accountIds) {
      const chosen = accountIds?.length ? { _id: { $in: accountIds } } : {};
      const owned = await accounts.find({ userId, ...connected, ...chosen }).toArray();
      if (!owned.length) throw new ApiError('RESOURCE_CONFLICT', 'Connect a Gmail mailbox to scan.');
      const failures: string[] = [];
      for (const entry of owned) {
        const account = await resolve(userId, entry._id);
        if (!account) continue;
        try {
          for await (const gmailMessageId of gmail.searchRemoteMessageIds(account, query)) yield { accountId: account._id, gmailMessageId };
        } catch {
          failures.push('A connected mailbox could not be searched.');
        }
      }
      if (failures.length) throw new ApiError('SERVICE_UNAVAILABLE', failures[0]);
    },

    async getMessage(userId, ref) {
      const account = await resolve(userId, ref.accountId);
      return account ? gmail.getMessage(account, ref.gmailMessageId) : null;
    },

    async saveCandidate(userId, ref, parsed, selected) {
      if (!(await resolve(userId, ref.accountId)) || ref.gmailMessageId !== parsed.gmailMessageId) return null;
      const message: EmailMessageLite = {
        _id: stableId(userId, ref.accountId, ref.gmailMessageId),
        userId,
        ...ref,
        fromEmail: parsed.fromEmail.slice(0, 320),
        subject: parsed.subject.slice(0, 500),
        date: parsed.date,
        textBody: parsed.textBody.replace(/\u0000/g, '').slice(0, MAX_MESSAGE_BYTES),
      };
      await messages.updateOne({ userId, _id: message._id }, { $setOnInsert: message }, { upsert: true });
      const refs = [];
      for (const item of selected) {
        const id = stableId(userId, message._id, item.gmailAttachmentId);
        const attachment: EmailAttachment = {
          _id: id, userId, messageId: message._id,
          ...item,
          filename: item.filename.slice(0, 200),
          storageKey: `itr/docs/${id}/original`,
        };
        await attachments.updateOne({ userId, _id: id }, { $setOnInsert: attachment }, { upsert: true });
        refs.push(attachment);
      }
      return { message, attachments: refs };
    },

    getSavedMessage: (userId, id) => messages.findOne({ userId, _id: id }),

    async getAttachment(userId, id, allowFetch = true) {
      const attachment = await attachments.findOne({ userId, _id: id });
      if (!attachment) throw new ApiError('RESOURCE_NOT_FOUND', 'Attachment not found.');
      try {
        return { attachment, bytes: await blobs.get(userId, attachment.storageKey) };
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (code !== 'ENOENT' && code !== 'NOT_FOUND') throw error;
      }
      if (!allowFetch) throw new ApiError('RESOURCE_NOT_FOUND', 'The stored original is unavailable.');
      const message = await messages.findOne({ userId, _id: attachment.messageId });
      const account = message && await resolve(userId, message.accountId);
      if (!account) throw new ApiError('RESOURCE_NOT_FOUND', 'The original is unavailable after disconnecting Gmail.');
      if (attachment.size > MAX_ITR_FILE_BYTES) throw new ApiError('PAYLOAD_TOO_LARGE');
      const bytes = await gmail.getAttachmentBytes(account, message.gmailMessageId, attachment.gmailAttachmentId);
      if (!bytes.length) throw new ApiError('RESOURCE_NOT_FOUND', 'The attachment is empty.');
      if (bytes.length > MAX_ITR_FILE_BYTES) throw new ApiError('PAYLOAD_TOO_LARGE');
      if (!(await resolve(userId, account._id))) throw new ApiError('RESOURCE_NOT_FOUND', 'Mailbox disconnected.');
      await putImmutable(blobs, userId, attachment.storageKey, bytes, 'application/octet-stream');
      return { attachment, bytes };
    },

    async delete(userId) {
      for await (const item of attachments.find({ userId })) await blobs.delete(userId, item.storageKey);
      await attachments.deleteMany({ userId });
      await messages.deleteMany({ userId });
    },
  };
}
