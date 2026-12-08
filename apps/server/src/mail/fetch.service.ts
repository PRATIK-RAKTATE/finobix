import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Collection } from 'mongodb';
import { logger } from '../brainer/observe.js';
import { EMAIL_SYNC_FLOOR } from '../email/services/sync.service.js';
import type { EmailAccount } from '../email/models.js';
import { GmailApiError, GmailAuthError, type GmailService } from '../email/services/gmail.service.js';
import type { MailCollections, MailSyncState } from './models.js';
import type { MailStore } from './store.service.js';

const PAGE_SIZE = 500;
const CONCURRENCY = 6;
const FETCH_ATTEMPTS = 3;
const LEASE_MS = 5 * 60_000;
const MAX_FAILED_IDS = 5000;
const MAX_PARALLEL_ACCOUNTS = 4;
/** Labels whose mail is not kept: drafts change constantly, spam and trash are not the user's records. */
const SKIP_LABELS = new Set(['DRAFT', 'SPAM', 'TRASH']);

export const floorQuery = () => `after:${Math.floor(EMAIL_SYNC_FLOOR / 1000) - 1}`;

type Gmail = Pick<GmailService, 'listMessagePage' | 'getMessage' | 'listHistory' | 'getProfile' | 'getAttachmentBytes'>;

class LeaseLostError extends Error {
  constructor() {
    super('Another server took over this mailbox');
    this.name = 'LeaseLostError';
  }
}

export type FetchSummary = { listed: number; stored: number; skipped: number; failed: number; deleted: number };

/**
 * Downloads every message of a mailbox from EMAIL_SYNC_FLOOR to now and keeps
 * it current. First a full listing (resumable page by page), then live changes
 * from Gmail's history. A message the user purged is never fetched again.
 */
export class MailFetchService {
  private readonly runs = new Map<string, Promise<FetchSummary | undefined>>();
  private readonly stopping = new AbortController();

  constructor(
    private readonly accounts: Collection<EmailAccount>,
    private readonly c: MailCollections,
    private readonly gmail: Gmail,
    private readonly store: MailStore,
  ) {}

  isRunning(accountId: string) {
    return this.runs.has(accountId);
  }

  async tick(): Promise<void> {
    if (this.stopping.signal.aborted) return;
    const free = MAX_PARALLEL_ACCOUNTS - this.runs.size;
    if (free <= 0) return;
    const now = Date.now();
    const busy = await this.c.sync
      .find({ 'lease.until': { $gt: now } }, { projection: { _id: 1 } })
      .toArray();
    const due = await this.accounts
      .find(
        {
          status: { $in: ['connected', 'error'] },
          credentials: { $exists: true },
          _id: { $nin: [...this.runs.keys(), ...busy.map((b) => b._id)] },
        },
        { projection: { _id: 1 }, limit: free },
      )
      .toArray();
    for (const { _id } of due) void this.syncAccount(_id).catch(() => undefined);
  }

  syncAccount(accountId: string): Promise<FetchSummary | undefined> {
    if (this.runs.has(accountId)) return Promise.reject(new Error('Mailbox download already running'));
    const run = this.run(accountId).finally(() => this.runs.delete(accountId));
    this.runs.set(accountId, run);
    return run;
  }

  async stop(): Promise<void> {
    this.stopping.abort(new Error('Server is shutting down'));
    await Promise.allSettled(this.runs.values());
  }

  private async run(accountId: string): Promise<FetchSummary | undefined> {
    const account = await this.accounts.findOne({ _id: accountId, credentials: { $exists: true } });
    if (!account) return undefined;
    const owner = randomUUID();
    const now = Date.now();
    await this.c.sync
      .updateOne(
        { _id: accountId },
        {
          $setOnInsert: {
            _id: accountId,
            userId: account.userId,
            historyId: null,
            startHistoryId: null,
            listing: { query: floorQuery(), pageToken: null, done: false, listed: 0, estimatedTotal: null, startedAt: new Date(), finishedAt: null },
            failedIds: [],
            lease: null,
            lastRunAt: null,
            lastError: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
        { upsert: true },
      )
      .catch((error) => { if (error?.code !== 11000) throw error; });
    const state = await this.c.sync.findOneAndUpdate(
      { _id: accountId, $or: [{ lease: null }, { 'lease.until': { $lt: now } }] },
      { $set: { lease: { owner, until: now + LEASE_MS }, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!state) return undefined;

    const lost = new AbortController();
    const signal = AbortSignal.any([this.stopping.signal, lost.signal]);
    const renew = setInterval(() => {
      this.c.sync
        .updateOne({ _id: accountId, 'lease.owner': owner }, { $set: { 'lease.until': Date.now() + LEASE_MS } })
        .then((r) => r.matchedCount || lost.abort(new LeaseLostError()))
        .catch(() => undefined);
    }, LEASE_MS / 5);
    renew.unref();
    const save = async (set: Partial<MailSyncState> | Record<string, unknown>) => {
      const r = await this.c.sync.updateOne({ _id: accountId, 'lease.owner': owner }, { $set: { ...set, updatedAt: new Date() } });
      if (!r.matchedCount) throw new LeaseLostError();
    };

    const summary: FetchSummary = { listed: 0, stored: 0, skipped: 0, failed: 0, deleted: 0 };
    let failedIds = new Set(state.failedIds);
    try {
      // Mail that failed before is retried first.
      if (failedIds.size) {
        const retry = [...failedIds];
        const result = await this.fetchIds(account, retry, signal, summary);
        failedIds = new Set([...failedIds].filter((id) => !result.done.has(id)));
        await save({ failedIds: [...failedIds] });
      }

      let current = state;
      if (!current.listing.done) {
        if (!current.startHistoryId) {
          const profile = await this.gmail.getProfile(account);
          await save({ startHistoryId: profile.historyId });
          current = { ...current, startHistoryId: profile.historyId };
        }
        let pageToken = current.listing.pageToken ?? undefined;
        let listed = current.listing.listed;
        for (;;) {
          signal.throwIfAborted();
          const page = await this.gmail.listMessagePage(account, current.listing.query, PAGE_SIZE, pageToken);
          const ids = (page.messages ?? []).map((m) => m.id);
          const result = await this.fetchIds(account, ids, signal, summary);
          for (const id of result.failed) failedIds.add(id);
          listed += ids.length;
          summary.listed += ids.length;
          const next = page.nextPageToken;
          if (next && next === pageToken) throw new Error('Gmail returned a repeated page token');
          await save({
            'listing.pageToken': next ?? null,
            'listing.listed': listed,
            ...(current.listing.estimatedTotal === null && page.resultSizeEstimate !== undefined
              ? { 'listing.estimatedTotal': Math.max(page.resultSizeEstimate, listed) }
              : {}),
            failedIds: [...failedIds].slice(-MAX_FAILED_IDS),
          });
          if (!next) break;
          pageToken = next;
        }
        // Listing finished: live changes continue from where it started.
        await save({ 'listing.done': true, 'listing.finishedAt': new Date(), 'listing.pageToken': null, historyId: current.startHistoryId });
        current = { ...current, historyId: current.startHistoryId };
      }

      if (current.historyId) await this.followHistory(account, current.historyId, signal, summary, failedIds, save);

      await save({ failedIds: [...failedIds].slice(-MAX_FAILED_IDS), lastRunAt: new Date(), lastError: failedIds.size ? `${failedIds.size} messages could not be downloaded; retrying.` : null, lease: null });
      return summary;
    } catch (error) {
      if (!(error instanceof LeaseLostError)) {
        const message = error instanceof GmailAuthError
          ? 'Gmail access was revoked or expired. Reconnect this mailbox.'
          : error instanceof Error ? error.message.slice(0, 300) : 'Download failed';
        if (!this.stopping.signal.aborted) logger.warn({ event: 'mail_fetch_failed', accountId, reason: message });
        await this.c.sync.updateOne(
          { _id: accountId, 'lease.owner': owner },
          { $set: { failedIds: [...failedIds].slice(-MAX_FAILED_IDS), lastRunAt: new Date(), lastError: this.stopping.signal.aborted ? null : message, lease: null, updatedAt: new Date() } },
        );
      }
      throw error;
    } finally {
      clearInterval(renew);
    }
  }

  /** Applies Gmail's change log since `historyId`; a gap Gmail no longer remembers is re-listed. */
  private async followHistory(
    account: EmailAccount,
    historyId: string,
    signal: AbortSignal,
    summary: FetchSummary,
    failedIds: Set<string>,
    save: (set: Record<string, unknown>) => Promise<void>,
  ) {
    let pageToken: string | undefined;
    let latest = historyId;
    const added = new Set<string>();
    const deleted = new Set<string>();
    const labelOps: { id: string; add?: string[]; remove?: string[] }[] = [];
    try {
      do {
        signal.throwIfAborted();
        const page = await this.gmail.listHistory(account, historyId, pageToken);
        for (const h of page.history ?? []) {
          for (const a of h.messagesAdded ?? []) {
            if (!(a.message.labelIds ?? []).some((l) => SKIP_LABELS.has(l))) added.add(a.message.id);
          }
          for (const d of h.messagesDeleted ?? []) deleted.add(d.message.id);
          for (const l of h.labelsAdded ?? []) labelOps.push({ id: l.message.id, add: l.labelIds });
          for (const l of h.labelsRemoved ?? []) labelOps.push({ id: l.message.id, remove: l.labelIds });
        }
        if (page.historyId) latest = page.historyId;
        pageToken = page.nextPageToken;
      } while (pageToken);
    } catch (error) {
      if (error instanceof GmailApiError && error.status === 404) {
        // Gmail forgot this point in history: list the gap again (stored mail is skipped).
        const lastRun = (await this.c.sync.findOne({ _id: account._id }))?.lastRunAt?.getTime() ?? Date.now();
        const since = Math.max(EMAIL_SYNC_FLOOR, lastRun - 2 * 86_400_000);
        const profile = await this.gmail.getProfile(account);
        await save({
          historyId: null,
          startHistoryId: profile.historyId,
          listing: { query: `after:${Math.floor(since / 1000) - 1}`, pageToken: null, done: false, listed: 0, estimatedTotal: null, startedAt: new Date(), finishedAt: null },
        });
        return;
      }
      throw error;
    }

    for (const id of deleted) added.delete(id);
    const result = await this.fetchIds(account, [...added], signal, summary);
    for (const id of result.failed) failedIds.add(id);
    if (deleted.size) {
      const r = await this.c.messages.updateMany(
        { userId: account.userId, accountId: account._id, gmailId: { $in: [...deleted] } },
        { $set: { deletedInGmail: true, updatedAt: new Date() } },
      );
      summary.deleted += r.modifiedCount;
    }
    for (const op of labelOps) {
      const filter = { userId: account.userId, accountId: account._id, gmailId: op.id };
      if (op.add?.length) await this.c.messages.updateOne(filter, { $addToSet: { labelIds: { $each: op.add } } });
      if (op.remove?.length) await this.c.messages.updateOne(filter, { $pull: { labelIds: { $in: op.remove } } });
    }
    await save({ historyId: latest, failedIds: [...failedIds].slice(-MAX_FAILED_IDS) });
  }

  /** Downloads and stores the ids not already stored or purged, a few at a time. */
  private async fetchIds(account: EmailAccount, ids: string[], signal: AbortSignal, summary: FetchSummary) {
    const done = new Set<string>();
    const failed: string[] = [];
    if (!ids.length) return { done, failed };
    const [have, gone] = await Promise.all([
      this.c.messages.find({ userId: account.userId, accountId: account._id, gmailId: { $in: ids } }, { projection: { gmailId: 1 } }).toArray(),
      this.c.tombstones.find({ _id: { $in: ids.map((id) => `${account._id}:${id}`) } }, { projection: { gmailId: 1 } }).toArray(),
    ]);
    for (const d of [...have, ...gone]) done.add(d.gmailId);
    summary.skipped += done.size;
    const todo = ids.filter((id) => !done.has(id));
    let next = 0;
    let halted: unknown;
    const worker = async () => {
      while (halted === undefined && next < todo.length) {
        if (signal.aborted) {
          halted = signal.reason;
          return;
        }
        const id = todo[next++];
        for (let attempt = 1; ; attempt++) {
          try {
            const m = await this.gmail.getMessage(account, id);
            if (!m.labelIds.some((l) => SKIP_LABELS.has(l))) {
              const r = await this.store.save(account, m);
              if (r.inserted) summary.stored++;
            }
            done.add(id);
            break;
          } catch (error) {
            if (error instanceof GmailAuthError) {
              halted = error;
              return;
            }
            if (error instanceof GmailApiError && error.status === 404) {
              done.add(id); // deleted since it was listed
              break;
            }
            if (attempt >= FETCH_ATTEMPTS || signal.aborted) {
              failed.push(id);
              summary.failed++;
              break;
            }
            await delay(1000 * attempt);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));
    if (halted !== undefined) throw halted;
    return { done, failed };
  }
}
