import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Collection, Db, Document, Filter } from 'mongodb';
import { z } from 'zod';
import type { AuthModule, Session, User } from '../auth/index.js';
import type { EmailAccount } from '../email/models.js';
import type { BlobStore } from '../shared/blob-store.js';
import { ApiError, ok, parse, rateLimit } from '../shared/http.js';
import { syncReport, type SyncSources } from './sync-status.js';
import { AI_COST_MAX_DAYS, aiCostReport } from './ai-cost.js';

const assets = fileURLToPath(new URL('./ui/', import.meta.url));
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const query = z.object({
  after: id.optional(),
  limit: z.string().regex(/^\d{1,2}$/).transform(Number).pipe(z.number().int().min(1).max(50)).optional(),
}).strict();
const availableUsers = { deletingAt: { $exists: false } };
const connectedAccounts: Filter<EmailAccount> = { status: { $in: ['connected', 'error'] }, credentials: { $exists: true } };
const dbOptions = { maxTimeMS: 5_000 };
const aiCostQuery = z.object({
  days: z.string().regex(/^\d{1,2}$/).transform(Number).pipe(z.number().int().min(1).max(AI_COST_MAX_DAYS)).optional(),
}).strict();

type CountByUser = { _id: string; count: number };
type MailRollup = { _id: string | null; count: number; oldest: Date | null; newest: Date | null };

function mailUsage(accounts: number, full?: MailRollup, financial?: MailRollup) {
  const oldest = [full?.oldest, financial?.oldest].flatMap((date) => date ? [date.getTime()] : []);
  const newest = [full?.newest, financial?.newest].flatMap((date) => date ? [date.getTime()] : []);
  return {
    connectedAccounts: accounts,
    syncedMails: full?.count ?? 0,
    financialEmailRecords: financial?.count ?? 0,
    oldestMailAt: oldest.length ? new Date(Math.min(...oldest)).toISOString() : null,
    newestMailAt: newest.length ? new Date(Math.max(...newest)).toISOString() : null,
  };
}

function rollupMail(collection: Collection, field: string, filter: Document, groupId: string | Document | null) {
  return collection.aggregate<MailRollup>([
    { $match: filter },
    { $group: { _id: groupId, count: { $sum: 1 }, oldest: { $min: field }, newest: { $max: field } } },
  ], dbOptions);
}

function mailDateRange(rollup?: MailRollup) {
  return {
    count: rollup?.count ?? 0,
    oldestMailAt: rollup?.oldest?.toISOString() ?? null,
    newestMailAt: rollup?.newest?.toISOString() ?? null,
  };
}

function mailBytes(collection: Collection, filter: Document) {
  return collection.aggregate<{ bytes: number }>([
    { $match: filter },
    { $group: { _id: null, bytes: { $sum: { $bsonSize: '$$ROOT' } } } },
  ], dbOptions).next();
}

type AccountWork = {
  sync(userId: string): Promise<number>;
  resumeAi?: (userId: string) => Promise<{ requeued: number; processing: boolean }>;
};

const workInput = z.object({
  action: z.enum(['sync', 'resume-ai']),
  accountToken: z.string().regex(/^fbx_[A-Za-z0-9_-]{43}$/),
}).strict();

export function createAdminModule(db: Db, blobs: BlobStore, auth: AuthModule, syncSources?: SyncSources, work?: AccountWork) {
  const { requireAdmin } = auth;
  const users = db.collection<User>('users');
  const sessions = db.collection<Session>('sessions');
  const accounts = db.collection<EmailAccount>('email_accounts');
  const fullMail = db.collection('mail_messages');
  const financialMail = db.collection('raw_messages');
  const emailRecords = { source: 'email' };

  async function loadSummary() {
    const now = new Date();
    const [registeredUsers, signedIn, accountsCount, full, financial] = await Promise.all([
      users.countDocuments(availableUsers, dbOptions),
      sessions.aggregate<{ count: number }>([
        { $match: { expiresAt: { $gt: now }, delegatedBy: { $exists: false } } },
        { $group: { _id: '$userId' } },
        {
          $lookup: {
            from: users.collectionName,
            localField: '_id',
            foreignField: '_id',
            pipeline: [{ $match: availableUsers }, { $project: { _id: 1 } }],
            as: 'user',
          },
        },
        { $match: { 'user.0': { $exists: true } } },
        { $count: 'count' },
      ], dbOptions).next(),
      accounts.countDocuments(connectedAccounts, dbOptions),
      rollupMail(fullMail, '$date', {}, null).next(),
      rollupMail(financialMail, '$receivedAt', emailRecords, null).next(),
    ]);
    return {
      registeredUsers,
      signedInUsers: signedIn?.count ?? 0,
      asOf: now.toISOString(),
      ...mailUsage(accountsCount, full ?? undefined, financial ?? undefined),
    };
  }

  // Coalesce requests for the same summary so paging doesn't rescan all mail.
  let summary: { result: ReturnType<typeof loadSummary>; expiresAt: number } | undefined;
  function getSummary() {
    if (summary && summary.expiresAt > Date.now()) return summary.result;
    const result = loadSummary().catch((error) => {
      summary = undefined;
      throw error;
    });
    summary = { result, expiresAt: Date.now() + 60_000 };
    return result;
  }

  const api = express.Router();
  const adminLimit = rateLimit({ windowMs: 60_000, max: 60, key: (_req, res) => res.locals.user!.id });
  const storageLimit = rateLimit({ windowMs: 60_000, max: 15, key: (_req, res) => res.locals.user!.id });
  api.get('/overview', requireAdmin, adminLimit, async (req, res) => {
    const { after, limit = 25 } = parse(query, req.query);
    const [totals, results] = await Promise.all([
      getSummary(),
      users.find<Pick<User, '_id' | 'email' | 'name'>>(
        { ...availableUsers, ...(after ? { _id: { $gt: after } } : {}) },
        { ...dbOptions, projection: { _id: 1, email: 1, name: 1 }, sort: { _id: 1 }, limit: limit + 1 },
      ).toArray(),
    ]);
    const page = results.slice(0, limit);
    const nextCursor = results.length > limit ? page.at(-1)!._id : null;
    const accountAccess = auth.canOpenAccounts(res.locals.user!.id);
    const accountAccessPasswordOnly = accountAccess && auth.accountAccessPasswordOnly;
    if (!page.length) return ok(res, { summary: totals, users: [], nextCursor, accountAccess, accountAccessPasswordOnly });

    const userId = { $in: page.map((user) => user._id) };
    const [signedIn, counts, full, financial, aiCost] = await Promise.all([
      sessions.distinct('userId', { userId, expiresAt: { $gt: new Date() }, delegatedBy: { $exists: false } }, dbOptions),
      accounts.aggregate<CountByUser>([
        { $match: { userId, ...connectedAccounts } },
        { $group: { _id: '$userId', count: { $sum: 1 } } },
      ], dbOptions).toArray(),
      rollupMail(fullMail, '$date', { userId }, '$userId').toArray(),
      rollupMail(financialMail, '$receivedAt', { userId, ...emailRecords }, '$userId').toArray(),
      db.collection('ai_calls').aggregate<{ _id: string; costUsd: number; calls: number }>([
        { $match: { userId, createdAt: { $gte: new Date(Date.now() - 30 * 86_400_000) } } },
        { $group: { _id: '$userId', costUsd: { $sum: { $ifNull: ['$costUsd', 0] } }, calls: { $sum: 1 } } },
      ], dbOptions).toArray(),
    ]);
    const aiByUser = new Map(aiCost.map((row) => [row._id, row]));
    const signedInIds = new Set(signedIn);
    const countByUser = new Map(counts.map((row) => [row._id, row.count]));
    const fullByUser = new Map(full.map((row) => [row._id, row]));
    const financialByUser = new Map(financial.map((row) => [row._id, row]));
    ok(res, {
      summary: totals,
      accountAccess,
      accountAccessPasswordOnly,
      users: page.map((user) => ({
        id: user._id,
        email: user.email,
        name: user.name ?? null,
        signedIn: signedInIds.has(user._id),
        ...mailUsage(countByUser.get(user._id) ?? 0, fullByUser.get(user._id), financialByUser.get(user._id)),
        aiCalls30d: aiByUser.get(user._id)?.calls ?? 0,
        aiCostUsd30d: Math.round((aiByUser.get(user._id)?.costUsd ?? 0) * 1e6) / 1e6,
      })),
      nextCursor,
    });
  });

  // One scan of stored mail serves every admin for a few seconds.
  let sync: { result: ReturnType<typeof syncReport>; expiresAt: number } | undefined;
  api.get('/sync', requireAdmin, adminLimit, async (_req, res) => {
    if (!sync || sync.expiresAt <= Date.now()) {
      const result = syncReport(db, syncSources ?? { mailEnabled: false, workersEnabled: false, settings: {} }).catch((error) => {
        sync = undefined;
        throw error;
      });
      sync = { result, expiresAt: Date.now() + 10_000 };
    }
    ok(res, await sync.result);
  });

  // AI cost: totals, per day, per user, per kind of work and per model (India time days).
  const aiCost = new Map<number, { result: ReturnType<typeof aiCostReport>; expiresAt: number }>();
  api.get('/ai-cost', requireAdmin, adminLimit, async (req, res) => {
    const { days = 30 } = parse(aiCostQuery, req.query);
    let cached = aiCost.get(days);
    if (!cached || cached.expiresAt <= Date.now()) {
      const result = aiCostReport(db, days).catch((error) => {
        aiCost.delete(days);
        throw error;
      });
      cached = { result, expiresAt: Date.now() + 30_000 };
      aiCost.set(days, cached);
    }
    ok(res, await cached.result);
  });

  api.get('/users/:id/mailboxes', requireAdmin, adminLimit, async (req, res) => {
    const userId = parse(id, req.params.id);
    const user = await users.findOne({ _id: userId, ...availableUsers }, { ...dbOptions, projection: { _id: 1 } });
    if (!user) throw new ApiError('RESOURCE_NOT_FOUND');

    const mailboxes = await accounts.find<Pick<EmailAccount, '_id' | 'email' | 'status'>>(
      { userId, ...connectedAccounts },
      { ...dbOptions, projection: { _id: 1, email: 1, status: 1 }, sort: { email: 1 } },
    ).toArray();
    const mailboxIds = mailboxes.map((mailbox) => mailbox._id);
    const connectedMailbox = (field: string) => ({ $cond: [{ $in: [field, mailboxIds] }, field, null] });
    const [full, financial] = await Promise.all([
      rollupMail(fullMail, '$date', { userId }, connectedMailbox('$accountId')).toArray(),
      rollupMail(financialMail, '$receivedAt', { userId, ...emailRecords }, {
        // Older finance records may have a bare Gmail ID or a legacy: prefix.
        $let: {
          vars: { ref: { $split: [{ $ifNull: ['$sourceRef', ''] }, ':'] } },
          in: {
            $cond: [
              { $gt: [{ $size: '$$ref' }, 1] },
              { $let: { vars: { mailbox: { $arrayElemAt: ['$$ref', 0] } }, in: connectedMailbox('$$mailbox') } },
              null,
            ],
          },
        },
      }).toArray(),
    ]);
    const fullByMailbox = new Map(full.map((row) => [row._id, row]));
    const financialByMailbox = new Map(financial.map((row) => [row._id, row]));
    const usage = (mailboxId: string | null) => ({
      mailCopies: mailDateRange(fullByMailbox.get(mailboxId)),
      financialEmails: mailDateRange(financialByMailbox.get(mailboxId)),
    });
    ok(res, {
      mailboxes: mailboxes.map(({ _id, email, status }) => ({ id: _id, email, status, ...usage(_id) })),
      unassigned: usage(null),
    });
  });

  api.get('/users/:id/storage', requireAdmin, storageLimit, async (req, res) => {
    const userId = parse(id, req.params.id);
    const user = await users.findOne({ _id: userId, ...availableUsers }, { ...dbOptions, projection: { _id: 1 } });
    if (!user) throw new ApiError('RESOURCE_NOT_FOUND');
    if (!blobs.bytesUsed) throw new ApiError('SERVICE_UNAVAILABLE', 'Object storage usage is unavailable.');

    const [objectBytes, full, financial] = await Promise.all([
      blobs.bytesUsed(userId, AbortSignal.timeout(15_000)).catch(() => {
        throw new ApiError('SERVICE_UNAVAILABLE', 'Object storage usage could not be measured. Try again.');
      }),
      mailBytes(fullMail, { userId }),
      mailBytes(financialMail, { userId, ...emailRecords }),
    ]);
    ok(res, { objectBytes, mailDatabaseBytes: (full?.bytes ?? 0) + (financial?.bytes ?? 0) });
  });

  const workLimit = rateLimit({ windowMs: 60_000, max: 8, key: (_req, res) => res.locals.user!.id });
  api.post('/account-access/work', requireAdmin, workLimit, express.json({ limit: '2kb' }), async (req, res) => {
    const { action, accountToken } = parse(workInput, req.body);
    const adminUserId = res.locals.user!.id;
    const userId = await auth.accountAccessTarget(accountToken, adminUserId, res.locals.sessionId!);
    const user = await users.findOne({ _id: userId, ...availableUsers }, { projection: { _id: 1 } });
    if (!user) throw new ApiError('RESOURCE_NOT_FOUND');
    if (!work || (action === 'resume-ai' && !work.resumeAi)) {
      throw new ApiError('SERVICE_UNAVAILABLE', 'Mail AI processing is disabled on this server.');
    }
    await db.collection<{
      _id: string; adminUserId: string; targetUserId: string; action: typeof action; authorizedAt: Date;
    }>('admin_account_work_audit').insertOne({
      _id: randomUUID(), adminUserId, targetUserId: userId, action, authorizedAt: new Date(),
    });
    const result = action === 'sync' ? { started: await work.sync(userId) } : await work.resumeAi!(userId);
    ok(res, result, undefined, 202);
  });

  const ui = express.Router();
  ui.use((_req, res, next) => {
    res.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    next();
  });
  ui.get('/', (_req, res) => res.sendFile('index.html', { root: assets }));
  ui.get('/account-view', (_req, res) => {
    res.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; frame-ancestors 'self'; base-uri 'none'");
    res.sendFile('account-view.html', { root: assets });
  });
  ui.use('/assets', express.static(assets, { index: false, redirect: false, cacheControl: false }));
  return { api, ui };
}
