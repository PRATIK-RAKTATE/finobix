import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import type { Db } from 'mongodb';
import type { User } from '../auth/index.js';
import type { EmailAccount } from '../email/models.js';
import type { GmailThrottle } from '../email/services/gmail-throttle.js';
import type { MailFetchService } from '../mail/fetch.service.js';
import type { MailSyncState } from '../mail/models.js';
import { MAX_ATTEMPTS } from '../mail/pipeline.service.js';

/** No new mail copy for this long while a download holds its mailbox: shown as stalled. */
const STALL_MS = 10 * 60_000;
const startedAt = new Date();
/** The checked-out commit when this server started; null outside a git checkout. */
const commit = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000 }).trim() || null;
  } catch {
    return null;
  }
})();

/** Live parts of this server the sync page reads (not in the database). */
export type SyncSources = {
  fetch?: Pick<MailFetchService, 'status'>;
  throttle?: Pick<GmailThrottle, 'state'>;
  mailEnabled: boolean;
  workersEnabled: boolean;
  settings: Record<string, number | string | boolean>;
};

type Verdict = { state: 'off' | 'reconnect' | 'not_started' | 'waiting' | 'downloading' | 'stalled' | 'error' | 'up_to_date' | 'behind'; text: string };

type MailRow = {
  _id: string;
  total: number;
  oldest: Date | null;
  newest: Date | null;
  lastSavedAt: Date | null;
  last5m: number;
  last60m: number;
  waiting: number;
  waitingLow: number;
  toExtract: number;
  extracted: number;
  done: number;
  failed: number;
  sorted: number;
  classifiedLast24h: number;
  classifiedLast15m: number;
};

/** The Gmail tabs stored copies are counted under, from their saved labels. */
export const GMAIL_TABS = ['primary', 'promotions', 'social', 'updates', 'forums', 'sent', 'archived'] as const;
type GmailTab = (typeof GMAIL_TABS)[number];
const hasLabel = (label: string) => ({ $in: [label, { $ifNull: ['$labelIds', []] }] });
const gmailTab = {
  $switch: {
    branches: [
      { case: hasLabel('CATEGORY_PROMOTIONS'), then: 'promotions' },
      { case: hasLabel('CATEGORY_SOCIAL'), then: 'social' },
      { case: hasLabel('CATEGORY_UPDATES'), then: 'updates' },
      { case: hasLabel('CATEGORY_FORUMS'), then: 'forums' },
      { case: { $or: [hasLabel('CATEGORY_PERSONAL'), hasLabel('INBOX')] }, then: 'primary' },
      { case: hasLabel('SENT'), then: 'sent' },
    ],
    default: 'archived',
  },
};
type TabRow = { _id: { accountId: string; tab: GmailTab }; count: number };

/** Mail AI calls (from ai_calls, which keeps 90 days) for one user. */
type AiCallRow = { _id: string; classify: number; extract: number; failed: number; costUsd: number };
const EMPTY_CALLS = { classify: 0, extract: 0, failed: 0, costUsd: 0 };
/** How long ai_calls are kept (TTL index in finance/models.ts). */
export const AI_CALLS_KEPT_DAYS = 90;

const iso = (d: Date | number | null | undefined) => (d === null || d === undefined ? null : new Date(d).toISOString());

function minutes(ms: number) {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} days`;
}

/** Date window of a listing query such as `after:1740767399 before:1765000000`. */
function queryWindow(query: string | undefined) {
  const after = /after:(\d+)/.exec(query ?? '')?.[1];
  const before = /before:(\d+)/.exec(query ?? '')?.[1];
  return { after: after ? iso(Number(after) * 1000) : null, before: before ? iso(Number(before) * 1000) : null };
}

/**
 * Everything about Gmail syncing in one report: per mailbox, the full
 * download (progress, speed, lease, errors), new-mail checks, the AI backlog,
 * the finance-only sync, and this server's live Gmail throttle and recent
 * problems. Each mailbox gets a plain-words verdict.
 */
export async function syncReport(db: Db, sources: SyncSources) {
  const now = Date.now();
  const dbOptions = { maxTimeMS: 30_000 };
  const accounts = await db.collection<EmailAccount>('email_accounts')
    .find({ status: { $ne: 'disconnected' } }, { ...dbOptions, projection: { credentials: 0 } })
    .sort({ createdAt: 1 })
    .toArray();
  const ids = accounts.map((a) => a._id);
  const userIds = [...new Set(accounts.map((a) => a.userId))];
  const since24h = new Date(now - 86_400_000);
  const [states, users, mail, aiCalls, tabRows] = await Promise.all([
    db.collection<MailSyncState>('mail_sync').find({ _id: { $in: ids } }, dbOptions).toArray(),
    db.collection<User>('users').find({ _id: { $in: userIds } }, { ...dbOptions, projection: { _id: 1, email: 1, name: 1 } }).toArray(),
    db.collection('mail_messages').aggregate<MailRow>([
      { $match: { accountId: { $in: ids } } },
      {
        $group: {
          _id: '$accountId',
          total: { $sum: 1 },
          oldest: { $min: '$date' },
          newest: { $max: '$date' },
          lastSavedAt: { $max: '$createdAt' },
          last5m: { $sum: { $cond: [{ $gte: ['$createdAt', new Date(now - 5 * 60_000)] }, 1, 0] } },
          last60m: { $sum: { $cond: [{ $gte: ['$createdAt', new Date(now - 60 * 60_000)] }, 1, 0] } },
          waiting: { $sum: { $cond: [{ $and: [{ $eq: ['$stage', 'stored'] }, { $lt: ['$attempts', MAX_ATTEMPTS] }] }, 1, 0] } },
          waitingLow: { $sum: { $cond: [{ $and: [{ $eq: ['$stage', 'stored'] }, { $lt: ['$attempts', MAX_ATTEMPTS] }, { $eq: ['$aiPriority', 1] }] }, 1, 0] } },
          toExtract: { $sum: { $cond: [{ $and: [{ $eq: ['$stage', 'classified'] }, { $lt: ['$attempts', MAX_ATTEMPTS] }] }, 1, 0] } },
          extracted: { $sum: { $cond: [{ $eq: ['$stage', 'extracted'] }, 1, 0] } },
          done: { $sum: { $cond: [{ $eq: ['$stage', 'done'] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $and: [{ $gte: ['$attempts', MAX_ATTEMPTS] }, { $ne: ['$error', null] }] }, 1, 0] } },
          sorted: { $sum: { $cond: [{ $in: ['$stage', ['classified', 'extracted', 'done']] }, 1, 0] } },
          classifiedLast24h: { $sum: { $cond: [{ $gte: ['$classifiedAt', since24h] }, 1, 0] } },
          classifiedLast15m: { $sum: { $cond: [{ $gte: ['$classifiedAt', new Date(now - 15 * 60_000)] }, 1, 0] } },
        },
      },
    ], { ...dbOptions, allowDiskUse: true }).toArray(),
    db.collection('ai_calls').aggregate<AiCallRow>([
      { $match: { userId: { $in: userIds }, kind: { $in: ['mail_classify', 'mail_extract'] } } },
      {
        $group: {
          _id: '$userId',
          classify: { $sum: { $cond: [{ $eq: ['$kind', 'mail_classify'] }, 1, 0] } },
          extract: { $sum: { $cond: [{ $eq: ['$kind', 'mail_extract'] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $eq: ['$status', 'error'] }, 1, 0] } },
          costUsd: { $sum: { $ifNull: ['$costUsd', 0] } },
        },
      },
    ], dbOptions).toArray(),
    db.collection('mail_messages').aggregate<TabRow>([
      { $match: { accountId: { $in: ids } } },
      { $group: { _id: { accountId: '$accountId', tab: gmailTab }, count: { $sum: 1 } } },
    ], { ...dbOptions, allowDiskUse: true }).toArray(),
  ]);
  const tabsBy = new Map<string, Record<GmailTab, number>>();
  for (const { _id, count } of tabRows) {
    const tabs = tabsBy.get(_id.accountId) ?? Object.fromEntries(GMAIL_TABS.map((tab) => [tab, 0])) as Record<GmailTab, number>;
    tabs[_id.tab] += count;
    tabsBy.set(_id.accountId, tabs);
  }

  const stateBy = new Map(states.map((s) => [s._id, s]));
  const userBy = new Map(users.map((u) => [u._id, u]));
  const mailBy = new Map(mail.map((m) => [m._id, m]));
  const callsBy = new Map(aiCalls.map(({ _id, ...calls }) => [_id, calls]));
  const live = sources.fetch?.status();
  const runningHere = new Map((live?.runs ?? []).map((r) => [r.accountId, r]));
  const dailyLimit = Number(sources.settings.mailAiDailyLimit ?? 0);
  const classifiedByUser = new Map<string, number>();
  for (const a of accounts) classifiedByUser.set(a.userId, (classifiedByUser.get(a.userId) ?? 0) + (mailBy.get(a._id)?.classifiedLast24h ?? 0));
  const backfillsBusy = states.filter((s) => !s.listing.done && s.lease && s.lease.until > now).length;
  const backfillSlots = Number(sources.settings.fetchBackfills ?? 0);

  const mailboxes = accounts.map((a) => {
    const s = stateBy.get(a._id);
    const m = mailBy.get(a._id);
    const here = runningHere.get(a._id);
    const leaseActive = !!(s?.lease && s.lease.until > now);
    const lastSaved = m?.lastSavedAt?.getTime() ?? null;
    const perMinute = m ? Math.round((m.last5m / 5) * 10) / 10 : 0;
    const aiPerMinute = m ? Math.round((m.classifiedLast15m / 15) * 10) / 10 : 0;
    const remaining = s && !s.listing.done && s.listing.estimatedTotal ? Math.max(0, s.listing.estimatedTotal - s.listing.listed) : null;

    let verdict: Verdict;
    const authProblem = a.status === 'error' || /revoked|reconnect|refresh token|Token refresh failed/i.test(`${s?.lastError ?? ''} ${a.lastSyncError ?? ''}`);
    if (!sources.mailEnabled) verdict = { state: 'off', text: 'The full-mailbox download is turned off on this server (MAIL_PIPELINE_ENABLED).' };
    else if (!sources.workersEnabled) verdict = { state: 'off', text: 'Background workers are off on this server (WORKERS_ENABLED=false).' };
    else if (authProblem) verdict = { state: 'reconnect', text: `Gmail access failed: ${s?.lastError ?? a.lastSyncError ?? 'token refresh failed'}. The user must reconnect this mailbox.` };
    else if (!s) verdict = { state: 'not_started', text: `Not started yet: waiting for a download slot (${backfillsBusy} of ${backfillSlots} busy).` };
    else if (!s.listing.done) {
      if (leaseActive && m?.last5m) verdict = { state: 'downloading', text: `Downloading history: ${perMinute}/min over the last 5 min.` };
      else if (leaseActive && (lastSaved === null || now - lastSaved > STALL_MS)) {
        const throttle = sources.throttle?.state(a._id);
        const why = throttle?.pausedForMs ? ` Gmail rate-limited it; paused ${Math.ceil(throttle.pausedForMs / 1000)} s more.` : '';
        verdict = { state: 'stalled', text: `Download is running but no new mail copy for ${lastSaved ? minutes(now - lastSaved) : 'its whole run'}.${why} It may be listing mail that is already stored.` };
      } else if (leaseActive) verdict = { state: 'downloading', text: 'Downloading history (no copies in the last 5 min yet).' };
      else if (s.lastError) verdict = { state: 'error', text: `Last run stopped with an error; it is retried within a minute: ${s.lastError}` };
      else verdict = { state: 'waiting', text: `Waiting for a download slot (${backfillsBusy} of ${backfillSlots} busy).` };
    } else {
      const checked = (s.liveAt ?? s.lastRunAt)?.getTime() ?? 0;
      if (s.lastError && !leaseActive) verdict = { state: 'error', text: `History downloaded, but the last new-mail check failed: ${s.lastError}` };
      else if (now - checked < STALL_MS) verdict = { state: 'up_to_date', text: `History downloaded. New mail checked ${minutes(now - checked)} ago.` };
      else verdict = { state: 'behind', text: `History downloaded, but new mail was last checked ${checked ? minutes(now - checked) + ' ago' : 'never'}.` };
    }

    const user = userBy.get(a.userId);
    const classified = classifiedByUser.get(a.userId) ?? 0;
    return {
      accountId: a._id,
      email: a.email,
      user: { id: a.userId, email: user?.email ?? null, name: user?.name ?? null },
      accountStatus: a.status,
      connectedAt: iso(a.createdAt),
      verdict,
      download: s ? {
        done: s.listing.done,
        listed: s.listing.listed,
        estimatedTotal: s.listing.estimatedTotal,
        percent: s.listing.done ? 100 : s.listing.estimatedTotal ? Math.min(99, Math.round((s.listing.listed / s.listing.estimatedTotal) * 100)) : null,
        etaMinutes: remaining !== null && perMinute > 0 ? Math.round(remaining / perMinute) : null,
        window: queryWindow(s.listing.query),
        hasSavedPosition: !!s.listing.pageToken,
        startedAt: iso(s.listing.startedAt),
        finishedAt: iso(s.listing.finishedAt),
        lastRunAt: iso(s.lastRunAt),
        newMailCheckedAt: iso(s.liveAt ?? null),
        lastError: s.lastError,
        failedMessages: s.failedIds.length,
        lease: { active: leaseActive, until: s.lease ? iso(s.lease.until) : null },
        runningOnThisServer: here ? { backfill: here.backfill, startedAt: here.startedAt, thisRun: here.summary } : null,
      } : null,
      copies: {
        total: m?.total ?? 0,
        oldestMailAt: iso(m?.oldest),
        newestMailAt: iso(m?.newest),
        lastSavedAt: iso(m?.lastSavedAt),
        last5m: m?.last5m ?? 0,
        last60m: m?.last60m ?? 0,
        perMinute,
        /** Stored copies per Gmail tab (Promotions/Social/Updates/Forums first, then Primary, Sent, everything else). */
        tabs: tabsBy.get(a._id) ?? Object.fromEntries(GMAIL_TABS.map((tab) => [tab, 0])),
      },
      ai: {
        waiting: m?.waiting ?? 0,
        waitingLowPriority: m?.waitingLow ?? 0,
        toExtract: m?.toExtract ?? 0,
        extracted: m?.extracted ?? 0,
        notFinance: m?.done ?? 0,
        failed: m?.failed ?? 0,
        /** Mail the AI has sorted (finance or not), out of copies.total. */
        processed: m?.sorted ?? 0,
        /** AI calls for this mailbox's user over the last AI_CALLS_KEPT_DAYS (sorting runs up to 15 mails per call). */
        userCalls: callsBy.get(a.userId) ?? EMPTY_CALLS,
        classifiedLast24h: m?.classifiedLast24h ?? 0,
        /** Mail sorted per minute over the last 15 min, and how long the waiting mail takes at that speed. */
        perMinute: aiPerMinute,
        etaMinutes: !m?.waiting ? 0 : aiPerMinute > 0 ? Math.ceil(m.waiting / aiPerMinute) : null,
        userClassifiedLast24h: classified,
        dailyLimit,
        dailyLimitReached: dailyLimit > 0 && classified >= dailyLimit,
      },
      financeSync: {
        status: a.syncStatus,
        pausedForFullDownload: sources.mailEnabled && !!s && !s.listing.done,
        readThrough: iso(a.syncCursor ?? null),
        lastSyncedAt: iso(a.lastSyncedAt ?? null),
        lastError: a.lastSyncError ?? null,
        failedMessages: a.syncFailedIds?.length ?? 0,
        leaseActive: !!(a.syncLease && a.syncLease.until > now),
      },
      gmailThrottle: sources.throttle?.state(a._id) ?? null,
      events: (live?.events ?? []).filter((e) => e.accountId === a._id).slice(0, 15),
    };
  });

  const count = (state: Verdict['state']) => mailboxes.filter((b) => b.verdict.state === state).length;
  return {
    asOf: new Date(now).toISOString(),
    server: {
      instance: hostname(),
      commit,
      startedAt: startedAt.toISOString(),
      uptimeMinutes: Math.round(process.uptime() / 60),
      memoryMb: Math.round(process.memoryUsage().rss / 1048576),
      mailEnabled: sources.mailEnabled,
      workersEnabled: sources.workersEnabled,
      settings: sources.settings,
      downloadsRunningHere: live?.runs.length ?? 0,
      backfillsRunning: backfillsBusy,
    },
    totals: {
      mailboxes: mailboxes.length,
      downloading: count('downloading'),
      waiting: count('waiting') + count('not_started'),
      upToDate: count('up_to_date'),
      needsAttention: count('stalled') + count('error') + count('reconnect') + count('behind'),
      copiesLast5m: mailboxes.reduce((n, b) => n + b.copies.last5m, 0),
      copiesLast60m: mailboxes.reduce((n, b) => n + b.copies.last60m, 0),
      aiWaiting: mailboxes.reduce((n, b) => n + b.ai.waiting, 0),
      aiFailed: mailboxes.reduce((n, b) => n + b.ai.failed, 0),
      collected: mailboxes.reduce((n, b) => n + b.copies.total, 0),
      processed: mailboxes.reduce((n, b) => n + b.ai.processed, 0),
      financeRead: mailboxes.reduce((n, b) => n + b.ai.extracted, 0),
      /** Summed per user, not per mailbox, so a user with two mailboxes is counted once. */
      aiCalls: {
        days: AI_CALLS_KEPT_DAYS,
        classify: aiCalls.reduce((n, c) => n + c.classify, 0),
        extract: aiCalls.reduce((n, c) => n + c.extract, 0),
        failed: aiCalls.reduce((n, c) => n + c.failed, 0),
        costUsd: aiCalls.reduce((n, c) => n + c.costUsd, 0),
      },
    },
    mailboxes,
    recentEvents: (live?.events ?? []).slice(0, 50),
  };
}
