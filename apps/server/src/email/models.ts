import type { Collection, Db } from 'mongodb';

export type EncryptedSecret = {
  iv: string;
  tag: string;
  ciphertext: string;
};

export type EmailFolder = 'inbox' | 'sent' | 'drafts' | 'starred' | 'trash' | 'archived';

/** A Gmail mailbox a Finobix user connected from the web dashboard. */
export type EmailAccount = {
  _id: string;
  userId: string;
  email: string;
  displayName?: string;
  status: 'connected' | 'disconnected' | 'error';
  /** AES-256-GCM encrypted OAuth tokens. Never sent to clients or to AI. */
  credentials?: EncryptedSecret;
  syncStatus: 'idle' | 'syncing' | 'error';
  /** Gmail search window start for the next sync (epoch ms). */
  syncCursor?: number;
  lastSyncedAt?: number;
  lastSyncError?: string;
  lastSyncResult?: { scanned: number; transactions: number; queuedForAi: number };
  createdAt: number;
  updatedAt: number;
};

export async function emailAccounts(db: Db): Promise<Collection<EmailAccount>> {
  const accounts = db.collection<EmailAccount>('email_accounts');
  await Promise.all([
    accounts.createIndex({ userId: 1, email: 1 }, { unique: true }),
    accounts.createIndex({ status: 1 }),
  ]);
  return accounts;
}

export type EmailMessageLite = {
  _id: string;
  userId: string;
  accountId: string;
  gmailMessageId: string;
  fromEmail: string;
  subject: string;
  date: number;
  textBody: string;
};

export type EmailAttachment = {
  _id: string;
  userId: string;
  messageId: string;
  gmailAttachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
  storageKey: string;
};
