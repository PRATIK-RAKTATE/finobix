import { setTimeout as delay } from 'node:timers/promises';
import type { Collection } from 'mongodb';
import { FINANCIAL_EMAIL_QUERY, isFinancialEmail, type EmailInput } from '@finobix/parsers';
import type { IngestResult } from '../../finance/ingest.service.js';
import type { EmailAccount } from '../models.js';
import { GmailAuthError, type GmailService } from './gmail.service.js';

/** First sync looks back this far. */
const INITIAL_LOOKBACK_DAYS = 90;
/** Re-scan a little before the last sync so mail delivered late isn't missed. Duplicates are ignored downstream. */
const OVERLAP_MS = 2 * 60 * 60_000;
const MAX_PER_SYNC = 2000;
const CONCURRENCY = 4;

export type EmailSink = (userId: string, emails: EmailInput[]) => Promise<IngestResult>;

/**
 * Pulls only likely-financial mail from Gmail (search query on bank domains
 * and payment subjects) and hands it to the finance module. Personal mail is
 * never downloaded or stored. Adapted from amailer's sync service: same
 * per-mailbox locking and error recording, but query-window based instead of
 * full-history import.
 */
export class EmailSyncService {
  private readonly active = new Set<string>();

  constructor(
    private readonly accounts: Collection<EmailAccount>,
    private readonly gmail: GmailService,
    private readonly sink: EmailSink,
  ) {}

  isSyncing(accountId: string) {
    return this.active.has(accountId);
  }

  async syncAll(): Promise<void> {
    const accounts = await this.accounts.find({ status: { $in: ['connected', 'error'] }, credentials: { $exists: true } }).toArray();
    for (const account of accounts) {
      if (this.active.has(account._id)) continue;
      await this.syncAccount(account._id).catch(() => undefined); // error saved on the account
    }
  }

  async syncAccount(accountId: string): Promise<EmailAccount['lastSyncResult']> {
    if (this.active.has(accountId)) throw new Error('Sync already in progress for this mailbox');
    this.active.add(accountId);
    const startedAt = Date.now();
    await this.accounts.updateOne({ _id: accountId }, { $set: { syncStatus: 'syncing', updatedAt: startedAt } });
    try {
      const account = await this.accounts.findOne({ _id: accountId });
      if (!account?.credentials || account.status === 'disconnected') throw new Error('Mailbox is disconnected');

      const since = account.syncCursor ? account.syncCursor - OVERLAP_MS : startedAt - INITIAL_LOOKBACK_DAYS * 86_400_000;
      const query = `${FINANCIAL_EMAIL_QUERY} after:${Math.floor(since / 1000)}`;
      const ids = await this.gmail.listMessageIds(account, { query, maxTotal: MAX_PER_SYNC });

      const emails: EmailInput[] = [];
      let failed = 0;
      for (let i = 0; i < ids.length; i += CONCURRENCY) {
        const batch = await Promise.allSettled(ids.slice(i, i + CONCURRENCY).map((id) => this.gmail.getMessage(account, id)));
        for (const r of batch) {
          if (r.status === 'rejected') {
            if (r.reason instanceof GmailAuthError) throw r.reason;
            failed++;
            continue;
          }
          const m = r.value;
          const email: EmailInput = { id: m.gmailMessageId, fromEmail: m.fromEmail, subject: m.subject, text: m.textBody, date: m.date };
          if (isFinancialEmail(email)) emails.push(email);
        }
        await delay(100);
      }

      const result = await this.sink(account.userId, emails);
      const summary = { scanned: ids.length, transactions: result.transactions, queuedForAi: result.queuedForAi };
      const complete = failed === 0;
      const set: Partial<EmailAccount> = {
        status: 'connected',
        syncStatus: complete ? 'idle' : 'error',
        lastSyncedAt: Date.now(),
        lastSyncResult: summary,
        updatedAt: Date.now(),
      };
      // Only move the window forward when every message was fetched.
      if (complete) set.syncCursor = startedAt;
      else set.lastSyncError = `${failed} messages could not be fetched; will retry.`;
      await this.accounts.updateOne({ _id: accountId }, complete ? { $set: set, $unset: { lastSyncError: '' } } : { $set: set });
      return summary;
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 300) : 'Synchronization failed';
      await this.accounts.updateOne({ _id: accountId }, { $set: { syncStatus: 'error', lastSyncError: message, updatedAt: Date.now() } });
      throw error;
    } finally {
      this.active.delete(accountId);
    }
  }
}
