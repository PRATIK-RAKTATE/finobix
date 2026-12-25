import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Collection, UpdateFilter } from 'mongodb';
import { FINANCIAL_EMAIL_QUERY, isFinancialEmail, type EmailInput } from '@finobix/parsers';
import type { IngestResult } from '../../finance/ingest.service.js';
import type { EmailAccount } from '../models.js';
import { GmailApiError, GmailAuthError, type GmailService } from './gmail.service.js';

/**
 * Oldest mail Finobix reads: 1 December 2026, 00:00 IST (owner's decision, 25 Dec 2026; was 1 March 2026).
 * Nothing older is fetched. Mail already stored from before it is kept.
 */
export const EMAIL_SYNC_FLOOR = Date.parse('2026-12-01T00:00:00+05:30');
/** History is read oldest first in slices this long; the cursor moves forward after each slice. */
const SLICE_MS = 7 * 86_400_000;
/** Re-scan a little before the cursor so mail delivered late isn't missed. Duplicates are ignored downstream. */
const OVERLAP_MS = 2 * 60 * 60_000;
const PAGE_SIZE = 500;
/** Parallel message fetches per mailbox (Gmail allows ~50 messages.get a second per user). */
const CONCURRENCY = 8;
const FETCH_ATTEMPTS = 3;
/** A crashed or restarted server's claim on a mailbox expires after this; the next run resumes its progress. */
const LEASE_MS = 5 * 60_000;
const MAX_FAILED_IDS = 5000;
const MAX_PARALLEL_ACCOUNTS = 4;

export type EmailSink = (userId: string, emails: EmailInput[], accountId: string) => Promise<IngestResult>;
type SyncSummary = NonNullable<EmailAccount['lastSyncResult']>;

class LeaseLostError extends Error {
  constructor() {
    super('Another sync took over this mailbox');
    this.name = 'LeaseLostError';
  }
}

class SyncPausedError extends Error {
  constructor() {
    super('Paused while the full mailbox downloads');
    this.name = 'SyncPausedError';
  }
}

/**
 * Pulls only likely-financial mail from Gmail (search query on bank domains
 * and payment subjects) and hands it to the finance module. Personal mail is
 * never downloaded or stored, and nothing in the mailbox is ever changed.
 *
 * Every mailbox is read from EMAIL_SYNC_FLOOR to now, however much mail that
 * is. Progress (cursor, current slice and Gmail page token) is saved after
 * every page of up to 500 messages, so a restart, crash or Gmail error loses
 * at most one page, and the next run carries on from there. A lease in the
 * database keeps two servers from reading the same mailbox at once.
 */
export class EmailSyncService {
  private readonly runs = new Map<string, Promise<SyncSummary | undefined>>();
  private readonly stopping = new AbortController();
  /** Mailboxes this sync leaves alone for now (the full-mailbox store is downloading them). */
  private paused: () => Promise<string[]> = async () => [];

  constructor(
    private readonly accounts: Collection<EmailAccount>,
    private readonly gmail: GmailService,
    private readonly sink: EmailSink,
  ) {}

  /**
   * While the full-mailbox store downloads a mailbox it has Gmail's whole
   * quota: this sync would fetch the same finance mail again. It resumes from
   * its saved progress once the download is done.
   */
  pauseWhile(paused: () => Promise<string[]>) {
    this.paused = paused;
  }

  private async isPaused(accountId: string): Promise<boolean> {
    return (await this.paused().catch((): string[] => [])).includes(accountId);
  }

  isSyncing(accountId: string) {
    return this.runs.has(accountId);
  }

  /** Starts a run for every mailbox that isn't already syncing, a few at a time. Doesn't wait for them. */
  async tick(userId?: string): Promise<number> {
    if (this.stopping.signal.aborted) return 0;
    const free = MAX_PARALLEL_ACCOUNTS - this.runs.size;
    if (free <= 0) return 0;
    const now = Date.now();
    const paused = await this.paused().catch((): string[] => []);
    const due = await this.accounts
      .find(
        {
          status: { $in: ['connected', 'error'] },
          credentials: { $exists: true },
        ...(userId ? { userId } : {}),
          _id: { $nin: [...this.runs.keys(), ...paused] },
          $or: [{ syncLease: { $exists: false } }, { 'syncLease.until': { $lt: now } }],
        },
        { projection: { _id: 1 }, sort: { lastSyncedAt: 1 }, limit: free },
      )
      .toArray();
    for (const { _id } of due) void this.syncAccount(_id).catch(() => undefined); // error saved on the account
    return due.length;
  }

  /** Resolves when the run ends; undefined if another server is syncing this mailbox. */

  syncAccount(accountId: string): Promise<SyncSummary | undefined> {
    if (this.runs.has(accountId)) return Promise.reject(new Error('Sync already in progress for this mailbox'));
    const run = this.run(accountId).finally(() => this.runs.delete(accountId));
    this.runs.set(accountId, run);
    return run;
  }

  /** Stops every run after its current page and waits for them; progress is kept for the next start. */
  async stop(): Promise<void> {
    this.stopping.abort(new Error('Server is shutting down'));
    await Promise.allSettled(this.runs.values());
  }

  private async run(accountId: string): Promise<SyncSummary | undefined> {
    const owner = randomUUID();
    const startedAt = Date.now();
    const account = await this.accounts.findOneAndUpdate(
      {
        _id: accountId,
        status: { $ne: 'disconnected' },
        credentials: { $exists: true },
        $or: [{ syncLease: { $exists: false } }, { 'syncLease.until': { $lt: startedAt } }],
      },
      { $set: { syncLease: { owner, until: startedAt + LEASE_MS }, syncStatus: 'syncing', updatedAt: startedAt } },
      { returnDocument: 'after' },
    );
    if (!account) return undefined;

    const lost = new AbortController();
    const signal = AbortSignal.any([this.stopping.signal, lost.signal]);
    const renew = setInterval(() => {
      this.accounts
        .updateOne({ _id: accountId, 'syncLease.owner': owner }, { $set: { 'syncLease.until': Date.now() + LEASE_MS } })
        .then((r) => r.matchedCount || lost.abort(new LeaseLostError()))
        .catch(() => undefined); // a later renewal or save will notice
    }, LEASE_MS / 5);
    renew.unref();

    /** Writes only while this run still holds the lease. */
    const save = async (update: UpdateFilter<EmailAccount>) => {
      const r = await this.accounts.updateOne({ _id: accountId, 'syncLease.owner': owner }, update);
      if (!r.matchedCount) throw new LeaseLostError();
    };

    const summary: SyncSummary = { scanned: 0, transactions: 0, queuedForAi: 0 };
    const ingest = async (emails: EmailInput[]) => {
      if (!emails.length) return;
      const result = await this.sink(account.userId, emails, account._id);
      summary.transactions += result.transactions;
      summary.queuedForAi += result.queuedForAi;
    };

    try {
      // Mailboxes connected before the fixed floor (or under a different floor) read their history again from the floor.
      // Mail already received is skipped by the finance module, so this only costs Gmail reads.
      if (account.syncFloor !== EMAIL_SYNC_FLOOR) {
        account.syncFloor = EMAIL_SYNC_FLOOR;
        account.syncCursor = EMAIL_SYNC_FLOOR;
        account.syncSlice = undefined;
        await save({ $set: { syncFloor: EMAIL_SYNC_FLOOR, syncCursor: EMAIL_SYNC_FLOOR }, $unset: { syncSlice: '' } });
      }

      let failedIds = account.syncFailedIds ?? [];
      if (failedIds.length) {
        const retried = await this.fetchAll(account, failedIds, signal);
        await ingest(retried.emails);
        failedIds = retried.failed;
        await save({ $set: { syncFailedIds: failedIds, lastSyncResult: summary } });
      }

      // Mail that arrives while this run is going is picked up by the next run (2 minutes later).
      const target = Date.now();
      let slice = account.syncSlice;
      let cursor = account.syncCursor ?? EMAIL_SYNC_FLOOR;
      while (slice || cursor < target) {
        signal.throwIfAborted();
        if (await this.isPaused(accountId)) throw new SyncPausedError();
        if (!slice) {
          const start = Math.max(EMAIL_SYNC_FLOOR, cursor - OVERLAP_MS);
          const end = Math.min(cursor + SLICE_MS, target);
          // after:/before: take epoch seconds; widen by a second on each side, overlaps are harmless.
          slice = { query: `${FINANCIAL_EMAIL_QUERY} after:${Math.floor(start / 1000) - 1} before:${Math.ceil(end / 1000) + 1}`, end };
        }

        let page: Awaited<ReturnType<GmailService['listMessagePage']>>;
        try {
          page = await this.gmail.listMessagePage(account, slice.query, PAGE_SIZE, slice.pageToken);
        } catch (error) {
          // An expired page token: read the slice again from its first page.
          if (error instanceof GmailApiError && error.status === 400 && slice.pageToken) {
            slice = { query: slice.query, end: slice.end };
            await save({ $set: { syncSlice: slice } });
            continue;
          }
          throw error;
        }

        const ids = (page.messages ?? []).map((m) => m.id);
        const fetched = await this.fetchAll(account, ids, signal);
        await ingest(fetched.emails);
        summary.scanned += ids.length;
        if (fetched.failed.length) failedIds = [...new Set([...failedIds, ...fetched.failed])].slice(-MAX_FAILED_IDS);

        if (page.nextPageToken) {
          slice = { ...slice, pageToken: page.nextPageToken };
          await save({ $set: { syncSlice: slice, syncFailedIds: failedIds, lastSyncResult: summary, updatedAt: Date.now() } });
        } else {
          cursor = slice.end;
          slice = undefined;
          await save({
            $set: { syncCursor: cursor, syncFailedIds: failedIds, lastSyncResult: summary, updatedAt: Date.now() },
            $unset: { syncSlice: '' },
          });
        }
      }

      const complete = failedIds.length === 0;
      await save({
        $set: {
          status: 'connected',
          syncStatus: complete ? 'idle' : 'error',
          lastSyncedAt: Date.now(),
          lastSyncResult: summary,
          updatedAt: Date.now(),
          ...(complete ? {} : { lastSyncError: `${failedIds.length} messages could not be fetched; will retry.` }),
        },
        $unset: { syncLease: '', ...(complete ? { lastSyncError: '' } : {}) },
      });
      return summary;
    } catch (error) {
      const stopped = signal.aborted || error instanceof LeaseLostError || error instanceof SyncPausedError;
      const set: Partial<EmailAccount> = stopped
        ? { syncStatus: 'idle', updatedAt: Date.now() }
        : {
            syncStatus: 'error',
            lastSyncError: error instanceof Error ? error.message.slice(0, 300) : 'Synchronization failed',
            updatedAt: Date.now(),
          };
      // Progress stays saved; the next run resumes from it.
      await this.accounts
        .updateOne({ _id: accountId, 'syncLease.owner': owner }, { $set: set, $unset: { syncLease: '' } })
        .catch(() => undefined);
      if (error instanceof SyncPausedError) return undefined;
      throw error;
    } finally {
      clearInterval(renew);
    }
  }

  /**
   * Fetches messages a few at a time. Ids that still fail after retries come back in `failed`;
   * messages deleted from Gmail meanwhile are dropped. A revoked token stops the run.
   */
  private async fetchAll(account: EmailAccount, ids: string[], signal: AbortSignal) {
    const emails: EmailInput[] = [];
    const failed: string[] = [];
    let next = 0;
    let halted = false;
    const worker = async () => {
      while (!halted && next < ids.length) {
        if (signal.aborted) {
          halted = true;
          signal.throwIfAborted();
        }
        const id = ids[next++];
        for (let attempt = 1; ; attempt++) {
          try {
            const m = await this.gmail.getMessage(account, id);
            const email: EmailInput = { id: m.gmailMessageId, fromEmail: m.fromEmail, subject: m.subject, text: m.textBody, date: m.date };
            if (m.date >= EMAIL_SYNC_FLOOR && isFinancialEmail(email)) emails.push(email);
            break;
          } catch (error) {
            if (error instanceof GmailAuthError || signal.aborted) {
              halted = true;
              throw error;
            }
            if (error instanceof GmailApiError && error.status === 404) break; // deleted since it was listed
            if (attempt >= FETCH_ATTEMPTS) {
              failed.push(id);
              break;
            }
            await delay(1000 * attempt, undefined, { signal });
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker));
    return { emails, failed };
  }
}
