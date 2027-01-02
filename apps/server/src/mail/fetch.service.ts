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
/** Messages downloaded at once per mailbox; the Gmail client's throttle keeps them inside Gmail's quota. */
const DEFAULT_CONCURRENCY = 16;
/** Mailboxes downloading their history at once (each one runs for hours on a big mailbox). */
const DEFAULT_BACKFILLS = 4;
/** Mailboxes being brought up to date (new mail only) at once; these runs take seconds. */
const MAX_LIVE_RUNS = 25;
/** Gmail errors are already retried by the client; this covers storage hiccups. Then the id waits for the next run. */
const FETCH_ATTEMPTS = 2;
const LEASE_MS = 5 * 60_000;
/** Time one run spends on failed attachments, so the mailbox is soon free to check for new mail again. */
const ATTACHMENT_RETRY_BUDGET_MS = 20_000;
/**
 * Raise to list every mailbox once more (stored mail is skipped). 1: earlier versions could drop ids that failed
 * to download and never fetched mail the user moved out of Spam or Trash.
 */
const LISTING_VERSION = 1;
/** How often new mail is fetched while a mailbox's history is still downloading. */
const LIVE_EVERY_MS = 60_000;
/** After a gap in Gmail's history, mail is listed again from this long before the last good check. */
const GAP_MARGIN_MS = 2 * 86_400_000;
/** Labels whose mail is not kept: drafts change constantly, spam and trash are not the user's records. */
const SKIP_LABELS = new Set(['DRAFT', 'SPAM', 'TRASH']);

export const floorQuery = () => `after:${Math.floor(EMAIL_SYNC_FLOOR / 1000) - 1}`;

type Gmail = Pick<GmailService, 'listMessagePage' | 'getMessage' | 'listHistory' | 'getProfile' | 'getAttachmentBytes'>;
type Save = (set: Partial<MailSyncState> | Record<string, unknown>) => Promise<void>;

class LeaseLostError extends Error {
  constructor() {
    super('Another server took over this mailbox');
    this.name = 'LeaseLostError';
  }
}

export type FetchSummary = { listed: number; stored: number; skipped: number; failed: number; deleted: number };

export type FetchOptions = {
  /** Messages downloaded at once per mailbox. */
  concurrency?: number;
  /** Mailboxes downloading their history at once on this server. */
  backfills?: number;
  /** How often new mail is fetched during a history download (tests). */
  liveEveryMs?: number;
};

const reason = (error: unknown) => (error instanceof Error ? error.message.slice(0, 200) : 'unknown');

/** Something that went wrong or changed course during a download, kept in memory for the admin page. */
export type SyncEvent = { at: string; accountId: string; kind: string; message: string };
const MAX_EVENTS = 300;

type Run = { done: Promise<FetchSummary | undefined>; backfill: boolean; startedAt: Date; summary?: FetchSummary };

/**
 * Downloads every message of a mailbox from EMAIL_SYNC_FLOOR to now and keeps
 * it current. The history is listed newest first (so recent months arrive
 * first), page by page and resumable; the next page is listed while one
 * downloads. New mail is followed through Gmail's history every minute, also
 * while the history download is still running. A message the user purged is
 * never fetched again.
 *
 * History downloads take a few slots per server; keeping mailboxes up to date
 * has its own, larger pool, so big downloads never hold up other users' new mail.
 */
export class MailFetchService {
  private readonly runs = new Map<string, Run>();
  private readonly events: SyncEvent[] = [];
  private readonly stopping = new AbortController();
  private readonly concurrency: number;
  private readonly backfills: number;
  private readonly liveEveryMs: number;

  constructor(
    private readonly accounts: Collection<EmailAccount>,
    private readonly c: MailCollections,
    private readonly gmail: Gmail,
    private readonly store: MailStore,
    options: FetchOptions = {},
  ) {
    this.concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
    this.backfills = Math.max(1, options.backfills ?? DEFAULT_BACKFILLS);
    this.liveEveryMs = Math.max(10, options.liveEveryMs ?? LIVE_EVERY_MS);
  }

  isRunning(accountId: string) {
    return this.runs.has(accountId);
  }

  /** What this server is doing right now (admin page). */
  status() {
    return {
      concurrency: this.concurrency,
      backfills: this.backfills,
      liveEveryMs: this.liveEveryMs,
      runs: [...this.runs.entries()].map(([accountId, r]) => ({
        accountId, backfill: r.backfill, startedAt: r.startedAt.toISOString(), summary: r.summary ? { ...r.summary } : null,
      })),
      events: [...this.events].reverse(),
    };
  }

  private note(accountId: string, kind: string, message: string) {
    this.events.push({ at: new Date().toISOString(), accountId, kind, message: message.slice(0, 300) });
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
  }

  /** Mailboxes whose history is still downloading. */
  async backfilling(): Promise<string[]> {
    return (await this.c.sync.find({ 'listing.done': false }, { projection: { _id: 1 } }).toArray()).map((s) => s._id);
  }

  async tick(userId?: string): Promise<number> {
    if (this.stopping.signal.aborted) return 0;
    const now = Date.now();
    const busy = await this.c.sync
      .find({ 'lease.until': { $gt: now } }, { projection: { _id: 1 } })
      .toArray();
    const due = await this.accounts
      .find(
        {
          status: { $in: ['connected', 'error'] },
          credentials: { $exists: true },
          ...(userId ? { userId } : {}),
          _id: { $nin: [...this.runs.keys(), ...busy.map((b) => b._id)] },
        },
        { projection: { _id: 1 } },
      )
      .toArray();
    if (!due.length) return 0;
    const states = new Map(
      (await this.c.sync
        .find({ _id: { $in: due.map((d) => d._id) } }, { projection: { listing: 1, lastRunAt: 1 } })
        .toArray()).map((s) => [s._id, s]),
    );
    const live: string[] = [];
    const backfill: string[] = [];
    for (const { _id } of due) (states.get(_id)?.listing?.done ? live : backfill).push(_id);
    // The mailbox that waited longest goes first.
    const lastRun = (id: string) => states.get(id)?.lastRunAt?.getTime() ?? 0;
    backfill.sort((a, b) => lastRun(a) - lastRun(b));
    live.sort((a, b) => lastRun(a) - lastRun(b));

    const running = [...this.runs.values()];
    const liveFree = MAX_LIVE_RUNS - running.filter((r) => !r.backfill).length;
    const backfillFree = this.backfills - running.filter((r) => r.backfill).length;
    const liveRuns = live.slice(0, Math.max(0, liveFree));
    const backfills = backfill.slice(0, Math.max(0, backfillFree));
    for (const id of liveRuns) void this.syncAccount(id, false).catch(() => undefined);
    for (const id of backfills) void this.syncAccount(id, true).catch(() => undefined);
    return liveRuns.length + backfills.length;
  }

  syncAccount(accountId: string, backfill = true): Promise<FetchSummary | undefined> {
    if (this.runs.has(accountId)) return Promise.reject(new Error('Mailbox download already running'));
    const entry = { backfill, startedAt: new Date() } as Run;
    entry.done = this.run(accountId, entry).finally(() => this.runs.delete(accountId));
    this.runs.set(accountId, entry);
    return entry.done;
  }

  async stop(): Promise<void> {
    this.stopping.abort(new Error('Server is shutting down'));
    await Promise.allSettled([...this.runs.values()].map((r) => r.done));
  }

  private async run(accountId: string, entry?: Run): Promise<FetchSummary | undefined> {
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
            listing: { query: floorQuery(), pageToken: null, done: false, listed: 0, estimatedTotal: null, startedAt: new Date(), finishedAt: null, version: LISTING_VERSION },
            failedIds: [],
            lease: null,
            lastRunAt: null,
            liveAt: null,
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
    const save: Save = async (set) => {
      const r = await this.c.sync.updateOne({ _id: accountId, 'lease.owner': owner }, { $set: { ...set, updatedAt: new Date() } });
      if (!r.matchedCount) throw new LeaseLostError();
    };

    const summary: FetchSummary = { listed: 0, stored: 0, skipped: 0, failed: 0, deleted: 0 };
    if (entry) entry.summary = summary;
    const failedIds = new Set(state.failedIds);
    try {
      // Mail that failed before is retried first.
      if (failedIds.size) {
        // A page per run, so a long list never holds up new mail; what fails again goes to the end.
        const batch = [...failedIds].slice(0, PAGE_SIZE);
        const result = await this.fetchIds(account, batch, signal, summary);
        for (const id of batch) failedIds.delete(id);
        for (const id of result.failed) failedIds.add(id);
        await save({ failedIds: [...failedIds] });
      }

      // A listing that reaches further back than the floor (the floor moved later) starts again at the floor.
      // Its page token belongs to the old query; stored mail is skipped, so this only costs list calls.
      const listingAfter = Number(/after:(\d+)/.exec(state.listing.query)?.[1] ?? 0) * 1000;
      const oldVersion = state.listing.version !== LISTING_VERSION;
      if (oldVersion || (!state.listing.done && listingAfter < EMAIL_SYNC_FLOOR - 1000)) {
        state.listing = { query: floorQuery(), pageToken: null, done: false, listed: 0, estimatedTotal: null, startedAt: state.listing.startedAt, finishedAt: null, version: LISTING_VERSION };
        await save({ listing: state.listing });
        if (oldVersion) this.note(accountId, 'listed_again', 'Listing the mailbox once more to find mail that was missed');
        else this.note(accountId, 'floor_moved', `Download now starts at ${new Date(EMAIL_SYNC_FLOOR).toISOString()}; listing again from the newest mail`);
      }

      let historyId = state.historyId;
      if (!state.listing.done) {
        let startHistoryId = state.startHistoryId;
        if (!startHistoryId) {
          startHistoryId = (await this.gmail.getProfile(account)).historyId;
          await save({ startHistoryId });
        }
        // New mail is followed from the moment the listing started, while it runs too.
        if (!historyId) {
          historyId = startHistoryId;
          await save({ historyId });
        }
        const liveStop = new AbortController();
        const live = (async () => {
          for (;;) {
            try {
              await delay(this.liveEveryMs, undefined, { signal: AbortSignal.any([signal, liveStop.signal]) });
            } catch {
              return;
            }
            try {
              historyId = await this.followHistory(account, historyId!, signal, summary, failedIds, save);
            } catch (error) {
              if (signal.aborted || liveStop.signal.aborted) return;
              logger.warn({ event: 'mail_live_failed', accountId, reason: reason(error) });
              this.note(accountId, 'new_mail_check_failed', reason(error));
            }
          }
        })();
        try {
          await this.backfill(account, state, signal, summary, failedIds, save);
        } finally {
          liveStop.abort();
          await live;
        }
        await save({ 'listing.done': true, 'listing.finishedAt': new Date(), 'listing.pageToken': null });
      }

      if (historyId) await this.followHistory(account, historyId, signal, summary, failedIds, save);
      await this.retryAttachments(account, signal);

      await save({ failedIds: [...failedIds], lastRunAt: new Date(), lastError: failedIds.size ? `${failedIds.size} messages could not be downloaded; retrying.` : null, lease: null });
      return summary;
    } catch (error) {
      if (!(error instanceof LeaseLostError)) {
        const message = error instanceof GmailAuthError
          ? 'Gmail access was revoked or expired. Reconnect this mailbox.'
          : error instanceof Error ? error.message.slice(0, 300) : 'Download failed';
        if (!this.stopping.signal.aborted) {
          logger.warn({ event: 'mail_fetch_failed', accountId, reason: message });
          this.note(accountId, 'run_failed', message);
        }
        await this.c.sync.updateOne(
          { _id: accountId, 'lease.owner': owner },
          { $set: { failedIds: [...failedIds], lastRunAt: new Date(), lastError: this.stopping.signal.aborted ? null : message, lease: null, updatedAt: new Date() } },
        );
      }
      throw error;
    } finally {
      clearInterval(renew);
    }
  }

  /** Downloads attachments that failed before again. Runs after new mail, one mail at a time. */
  private async retryAttachments(account: EmailAccount, signal: AbortSignal) {
    const until = Date.now() + ATTACHMENT_RETRY_BUDGET_MS;
    let arrived = 0;
    for (const doc of await this.store.attachmentsDue(account)) {
      signal.throwIfAborted();
      if (Date.now() >= until) break;
      const r = await this.store.retryAttachments(account, doc, () => this.gmail.getMessage(account, doc.gmailId, signal), signal);
      arrived += r.arrived;
      if (r.stop) break;
    }
    if (arrived) this.note(account._id, 'attachments_recovered', `${arrived} attachments that had failed are now stored`);
  }

  /**
   * Lists the mailbox newest first from the saved page and downloads each page,
   * listing the next page meanwhile. Progress is saved after every page.
   */
  private async backfill(account: EmailAccount, state: MailSyncState, signal: AbortSignal, summary: FetchSummary, failedIds: Set<string>, save: Save) {
    let query = state.listing.query;
    let token = state.listing.pageToken ?? undefined;
    let listed = state.listing.listed;
    let estimated = state.listing.estimatedTotal;
    const list = (pageToken: string | undefined) => {
      const page = this.gmail.listMessagePage(account, query, PAGE_SIZE, pageToken);
      page.catch(() => undefined); // awaited below; this only keeps an abandoned page from being an unhandled rejection
      return page;
    };
    let pending = list(token);
    let restarted = false;
    for (;;) {
      signal.throwIfAborted();
      let page: Awaited<ReturnType<Gmail['listMessagePage']>>;
      try {
        page = await pending;
      } catch (error) {
        // A saved page token Gmail no longer accepts: list again from the newest mail. Stored mail is
        // skipped without downloading (one list call per 500), so nothing is missed and little is spent.
        if (error instanceof GmailApiError && error.status === 400 && token && !restarted) {
          restarted = true; // once per run: a second refusal ends the run, the next run tries again
          token = undefined;
          listed = 0;
          estimated = null;
          this.note(account._id, 'page_token_expired', 'Gmail no longer accepted the saved position; listing again from the newest mail (stored mail is skipped)');
          await save({ 'listing.pageToken': null, 'listing.listed': 0, 'listing.estimatedTotal': null });
          pending = list(undefined);
          continue;
        }
        throw error;
      }
      const ids = (page.messages ?? []).map((m) => m.id);
      const next = page.nextPageToken;
      if (next && next === token) throw new Error('Gmail returned a repeated page token');
      if (next) pending = list(next);
      const result = await this.fetchIds(account, ids, signal, summary);
      for (const id of result.failed) failedIds.add(id);
      listed += ids.length;
      summary.listed += ids.length;
      if (estimated === null && page.resultSizeEstimate !== undefined) estimated = Math.max(page.resultSizeEstimate, listed);
      await save({
        'listing.pageToken': next ?? null,
        'listing.listed': listed,
        'listing.estimatedTotal': estimated,
        failedIds: [...failedIds],
      });
      if (!next) return;
      token = next;
    }
  }

  /**
   * Applies Gmail's change log since `historyId` and returns the new history id.
   * A gap Gmail no longer remembers is listed again by date.
   */
  private async followHistory(
    account: EmailAccount,
    historyId: string,
    signal: AbortSignal,
    summary: FetchSummary,
    failedIds: Set<string>,
    save: Save,
  ): Promise<string> {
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
          for (const l of h.labelsRemoved ?? []) {
            labelOps.push({ id: l.message.id, remove: l.labelIds });
            // Moved out of Spam or Trash: mail that was never downloaded.
            if (l.labelIds?.some((x) => x === 'SPAM' || x === 'TRASH')) added.add(l.message.id);
          }
        }
        if (page.historyId) latest = page.historyId;
        pageToken = page.nextPageToken;
      } while (pageToken);
    } catch (error) {
      if (error instanceof GmailApiError && error.status === 404) return this.catchUp(account, signal, summary, failedIds, save);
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
    await save({ historyId: latest, liveAt: new Date(), failedIds: [...failedIds] });
    return latest;
  }

  /** Gmail forgot our point in history: list the mail since a little before the last good check (stored mail is skipped). */
  private async catchUp(account: EmailAccount, signal: AbortSignal, summary: FetchSummary, failedIds: Set<string>, save: Save): Promise<string> {
    const s = await this.c.sync.findOne({ _id: account._id });
    const base = s?.liveAt?.getTime() ?? (s && !s.listing.done ? s.listing.startedAt.getTime() : s?.lastRunAt?.getTime()) ?? Date.now();
    const since = Math.max(EMAIL_SYNC_FLOOR, base - GAP_MARGIN_MS);
    const profile = await this.gmail.getProfile(account);
    const query = `after:${Math.floor(since / 1000) - 1}`;
    let pageToken: string | undefined;
    do {
      signal.throwIfAborted();
      const page = await this.gmail.listMessagePage(account, query, PAGE_SIZE, pageToken);
      const result = await this.fetchIds(account, (page.messages ?? []).map((m) => m.id), signal, summary);
      for (const id of result.failed) failedIds.add(id);
      if (page.nextPageToken && page.nextPageToken === pageToken) throw new Error('Gmail returned a repeated page token');
      pageToken = page.nextPageToken;
    } while (pageToken);
    logger.info({ event: 'mail_history_gap_listed', accountId: account._id, since: new Date(since).toISOString() });
    this.note(account._id, 'history_gap', `Gmail's change log had a gap; listed mail since ${new Date(since).toISOString()} again`);
    await save({ historyId: profile.historyId, liveAt: new Date(), failedIds: [...failedIds] });
    return profile.historyId;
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
    let lastFailure = '';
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
            // Old mail can still arrive through history (restored from trash, imported): nothing before the floor is kept.
            if (!m.labelIds.some((l) => SKIP_LABELS.has(l)) && m.date >= EMAIL_SYNC_FLOOR - 86_400_000) {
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
              lastFailure = reason(error);
              failed.push(id);
              summary.failed++;
              break;
            }
            await delay(1000 * attempt, undefined, { signal }).catch(() => undefined);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, todo.length) }, worker));
    if (failed.length && !signal.aborted) this.note(account._id, 'messages_failed', `${failed.length} messages could not be downloaded (retried next run): ${lastFailure}`);
    if (halted !== undefined) throw halted;
    return { done, failed };
  }
}
