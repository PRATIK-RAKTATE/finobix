import { createHash } from 'node:crypto';
import type { ItrMailboxSearch } from '@finobix/contracts';
import type { Collection, Db } from 'mongodb';
import { putImmutable, type BlobStore } from '../../shared/blob-store.js';
import { ApiError } from '../../shared/http.js';
import type { EmailAccount, EmailAttachment, EmailMessageLite } from '../models.js';
import { GmailAuthError, type GmailService, type ParsedGmailAttachment, type ParsedGmailMessage } from './gmail.service.js';

export const MAX_ITR_FILE_BYTES = 15 * 1024 * 1024;
const MAX_MESSAGE_BYTES = 200_000;

export type RemoteEmailRef = { accountId: string; gmailMessageId: string; mailbox?: string };
type SearchOptions = { report?: (result: ItrMailboxSearch) => void; limitPerMailbox?: number; signal?: AbortSignal };

export function mailboxFailure(ref: { accountId: string; mailbox?: string }, error: unknown): ItrMailboxSearch {
  return { accountId: ref.accountId, email: ref.mailbox ?? '', status: 'failed',
    reason: error instanceof GmailAuthError ? 'reconnect' : 'unavailable' };
}

export interface EmailSource {
  search(userId: string, query: string, accountIds?: string[], options?: SearchOptions): AsyncIterable<RemoteEmailRef>;
  searchMailboxes?(userId: string): Promise<{ accountId: string; email: string }[]>;
  searchPage?(userId: string, accountId: string, query: string, pageToken: string | undefined, signal: AbortSignal):
    Promise<{ ids: string[]; nextPage?: string }>;
  savedCandidates?(userId: string, from: number, to: number): AsyncIterable<EmailMessageLite>;
  savedAttachments?(userId: string, messageId: string): Promise<EmailAttachment[]>;
  mailbox?(userId: string, accountId: string): Promise<string | undefined>;
  primaryMailbox?(userId: string): Promise<string | undefined>;
  setPrimaryMailbox?(userId: string, accountId: string): Promise<void>;
  getMessage(userId: string, ref: RemoteEmailRef, signal?: AbortSignal): Promise<ParsedGmailMessage | null>;
  saveCandidate(userId: string, ref: RemoteEmailRef, message: ParsedGmailMessage, attachments: ParsedGmailAttachment[]): Promise<{
    message: EmailMessageLite;
    attachments: EmailAttachment[];
  } | null>;
  getSavedMessage(userId: string, id: string): Promise<EmailMessageLite | null>;
  getAttachment(userId: string, id: string, allowFetch?: boolean, signal?: AbortSignal): Promise<{ attachment: EmailAttachment; bytes: Buffer }>;
  delete(userId: string): Promise<void>;
}

function stableId(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export async function createEmailSource(db: Db, accounts: Collection<EmailAccount>, gmail: GmailService, blobs: BlobStore): Promise<EmailSource> {
  const messages = db.collection<EmailMessageLite>('email_messages_lite');
  const attachments = db.collection<EmailAttachment>('email_attachments');
  await Promise.all([
    messages.createIndex({ userId: 1, date: 1 }),
    messages.createIndex({ userId: 1, accountId: 1, gmailMessageId: 1 }, { unique: true }),
    attachments.createIndex({ userId: 1, messageId: 1, gmailAttachmentId: 1 }, { unique: true }),
  ]);

  const connected = { status: { $ne: 'disconnected' as const }, credentials: { $exists: true } };
  const resolve = (userId: string, accountId: string) => accounts.findOne({ userId, _id: accountId, ...connected });

  return {
    async *search(userId, query, accountIds, options) {
      const chosen = accountIds?.length ? { _id: { $in: accountIds } } : {};
      const owned = await accounts.find({ userId, ...connected, ...chosen }).sort({ itrPrimary: -1, createdAt: 1 }).toArray();
      if (!owned.length && !options?.report) throw new ApiError('RESOURCE_CONFLICT', 'Connect a Gmail mailbox to scan.');
      const open = new Map<number, {
        iterator: AsyncGenerator<string>; account: EmailAccount; count: number; next: Promise<IteratorResult<string> | { error: unknown }>;
      }>();
      let index = 0;
      const readNext = (iterator: AsyncGenerator<string>) => iterator.next().catch((error: unknown) => ({ error }));
      const fill = () => {
        while (open.size < 3 && index < owned.length) {
          const account = owned[index];
          const iterator = gmail.searchRemoteMessageIds(account, query);
          open.set(index++, { iterator, account, count: 0, next: readNext(iterator) });
        }
      };
      try {
        fill();
        while (open.size) {
          options?.signal?.throwIfAborted();
          const [slot, result] = await Promise.race([...open].map(async ([key, item]) => [key, await item.next] as const));
          const entry = open.get(slot)!;
          const { account } = entry;
          if ('error' in result || result.done) {
            options?.report?.('error' in result
              ? mailboxFailure({ accountId: account._id, mailbox: account.email }, result.error)
              : { accountId: account._id, email: account.email, status: 'searched' });
            open.delete(slot);
            fill();
            continue;
          }
          yield { accountId: account._id, gmailMessageId: result.value, mailbox: account.email };
          if (++entry.count >= (options?.limitPerMailbox ?? 50_000)) {
            await entry.iterator.return(undefined);
            options?.report?.({ accountId: account._id, email: account.email, status: 'searched' });
            open.delete(slot);
            fill();
          } else entry.next = readNext(entry.iterator);
        }
      } finally {
        await Promise.allSettled([...open.values()].map(entry => entry.iterator.return(undefined)));
      }
    },

    async searchMailboxes(userId) {
      const mailboxes = await accounts.find({ userId, ...connected }, { projection: { email: 1 } }).sort({ itrPrimary: -1, createdAt: 1 }).toArray();
      return mailboxes.map(({ _id, email }) => ({ accountId: _id, email }));
    },
    async searchPage(userId, accountId, query, pageToken, signal) {
      const account = await resolve(userId, accountId);
      if (!account) throw new GmailAuthError('Reconnect Gmail to continue the search.');
      const page = await gmail.listMessagePage(account, query, 50, pageToken, signal);
      if (pageToken && pageToken === page.nextPageToken) throw new Error('Gmail returned a repeated page token');
      return { ids: (page.messages ?? []).map(message => message.id), nextPage: page.nextPageToken };
    },
    savedCandidates: (userId, from, to) => messages.find({ userId, date: { $gte: from, $lt: to } })
      .sort({ date: 1 }).batchSize(100),
    savedAttachments: (userId, messageId) => attachments.find({ userId, messageId }).toArray(),
    mailbox: async (userId, accountId) => (await accounts.findOne({ userId, _id: accountId }, { projection: { email: 1 } }))?.email,
    primaryMailbox: async userId => (await accounts.findOne({ userId, itrPrimary: true, ...connected }, { projection: { _id: 1 } }))?._id,
    async setPrimaryMailbox(userId, accountId) {
      if (!(await resolve(userId, accountId))) throw new ApiError('RESOURCE_NOT_FOUND', 'Mailbox not found.');
      await accounts.updateMany({ userId, itrPrimary: true, _id: { $ne: accountId } }, { $unset: { itrPrimary: '' } });
      await accounts.updateOne({ userId, _id: accountId, ...connected }, { $set: { itrPrimary: true } });
    },

    async getMessage(userId, ref, signal) {
      const account = await resolve(userId, ref.accountId);
      return account ? gmail.getMessage(account, ref.gmailMessageId, signal) : null;
    },

    async saveCandidate(userId, ref, parsed, selected) {
      if (!(await resolve(userId, ref.accountId)) || ref.gmailMessageId !== parsed.gmailMessageId) return null;
      const message: EmailMessageLite = {
        _id: stableId(userId, ref.accountId, ref.gmailMessageId),
        userId,
        accountId: ref.accountId, gmailMessageId: ref.gmailMessageId,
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

    async getAttachment(userId, id, allowFetch = true, signal) {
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
      const bytes = await gmail.getAttachmentBytes(account, message.gmailMessageId, attachment.gmailAttachmentId, signal);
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
