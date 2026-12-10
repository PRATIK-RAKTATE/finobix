import { createHash } from 'node:crypto';
import express, { type RequestHandler, type Router } from 'express';
import type { Collection, Db } from 'mongodb';
import { z } from 'zod';
import { logger } from '../brainer/observe.js';
import { ApiError, ok, parse } from '../shared/http.js';
import type { UserDataProvider } from '../shared/user-data.js';
import { emailAccounts, type EmailAccount } from './models.js';
import { repairImpossibleMailDates } from './repair-mail-dates.js';
import { CryptoService } from './services/crypto.service.js';
import { GmailAuthError, GmailService, isReadOnlyGmailGrant, type OAuthCredentials } from './services/gmail.service.js';
import { EMAIL_SYNC_FLOOR, EmailSyncService, type EmailSink } from './services/sync.service.js';

const SYNC_INTERVAL_MS = 2 * 60_000;

export interface EmailModule {
  /** Authenticated routes; mount at /v1/email. */
  router: Router;
  /** Public OAuth callback route (Google redirects the browser here). */
  callbackRouter: Router;
  /** Export / deletion of the user's connected mailboxes (tokens are revoked on delete). */
  userData: UserDataProvider;
  /** Read-only Gmail client and the mailbox rows, for the full-mailbox store (`mail` module). */
  gmail: GmailService;
  accounts: Collection<EmailAccount>;
  /** Mailboxes the finance-only sync skips for now (the full-mailbox store is downloading them). */
  pauseSync(paused: () => Promise<string[]>): void;
  syncUser(userId: string): Promise<number>;
  startWorkers(): void;
  close(): Promise<void>;
}

/**
 * The same mailbox of the same user always gets the same id (a name-based UUID),
 * so disconnecting and reconnecting keeps its stored mail and download progress.
 */
export function mailboxId(userId: string, email: string): string {
  const h = createHash('sha256').update(`finobix-mailbox:${userId}:${email.toLowerCase()}`).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function accountToApi(a: EmailAccount, syncing: boolean) {
  return {
    id: a._id,
    email: a.email,
    displayName: a.displayName ?? null,
    status: a.status,
    syncStatus: syncing ? 'syncing' : a.syncStatus,
    lastSyncedAt: a.lastSyncedAt ? new Date(a.lastSyncedAt).toISOString() : null,
    lastSyncError: a.lastSyncError ?? null,
    lastSyncResult: a.lastSyncResult ?? null,
    syncProgress: {
      // Mail is read from this date onwards, never earlier.
      from: new Date(EMAIL_SYNC_FLOOR).toISOString(),
      syncedThrough: a.syncFloor === EMAIL_SYNC_FLOOR && a.syncCursor ? new Date(a.syncCursor).toISOString() : null,
      failedMessages: a.syncFailedIds?.length ?? 0,
    },
    createdAt: new Date(a.createdAt).toISOString(),
  };
}

/**
 * Gmail connection for the web dashboard (SOW: email reading is web-only).
 * Reused from amailer: OAuth flow, encrypted token storage, token refresh,
 * Gmail parsing and the 2-minute sync worker. Removed: compose, drafts,
 * labels, projects and the AI assistant. Access is read-only: the `gmail.readonly`
 * scope only, and a grant that carries any write scope is refused.
 */
export async function createEmailModule(options: {
  db: Db;
  env: NodeJS.ProcessEnv;
  encryptionSecret: string;
  webAppUrl: string;
  requireUser: RequestHandler;
  sink: EmailSink;
}): Promise<EmailModule> {
  const accounts = await emailAccounts(options.db);
  // In the background: a slow repair must not hold up the server start.
  void repairImpossibleMailDates(options.db).then(
    (fixed) => { if (fixed.mailCopies || fixed.financialEmails) logger.info({ event: 'mail_dates_repaired', ...fixed }); },
    (error) => logger.warn({ event: 'mail_dates_repair_failed', reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }),
  );
  const crypto = new CryptoService(options.encryptionSecret);
  const gmail = new GmailService(accounts, crypto, options.env);
  const sync = new EmailSyncService(accounts, gmail, options.sink);

  const returnUrl = (path: string, params: Record<string, string>) => {
    const url = new URL(path, options.webAppUrl);
    if (url.origin !== new URL(options.webAppUrl).origin) throw new Error('Invalid return path');
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return url.toString();
  };

  const router = express.Router();
  router.use(options.requireUser);
  const userId = (res: express.Response) => res.locals.user!.id;

  router.get('/accounts', async (_req, res) => {
    const list = await accounts.find({ userId: userId(res) }, { projection: { credentials: 0 } }).sort({ createdAt: 1 }).toArray();
    ok(res, list.map((a) => accountToApi(a, sync.isSyncing(a._id))));
  });

  router.post('/accounts/oauth-url', express.json({ limit: '8kb' }), (req, res) => {
    const body = parse(z.object({ returnTo: z.string().regex(/^\/[A-Za-z0-9/_-]*$/).default('/settings') }).strict(), req.body ?? {});
    if (!gmail.getOAuthConfig()) throw new ApiError('EMAIL_NOT_CONFIGURED');
    const redirectUri = `${req.protocol}://${req.get('host')}/v1/email/oauth/callback`;
    ok(res, { url: gmail.buildAuthUrl(userId(res), redirectUri, body.returnTo) });
  });

  router.post('/accounts/:id/sync', async (req, res) => {
    const account = await accounts.findOne({ _id: req.params.id, userId: userId(res) });
    if (!account) throw new ApiError('RESOURCE_NOT_FOUND', 'Mailbox not found.');
    if (sync.isSyncing(account._id) || (account.syncLease && account.syncLease.until > Date.now())) {
      throw new ApiError('RESOURCE_CONFLICT', 'A sync is already running for this mailbox.');
    }
    void sync.syncAccount(account._id).catch(() => undefined);
    res.status(202);
    ok(res, accountToApi(account, true), undefined, 202);
  });

  router.delete('/accounts/:id', async (req, res) => {
    const account = await accounts.findOne({ _id: req.params.id, userId: userId(res) });
    if (!account) throw new ApiError('RESOURCE_NOT_FOUND', 'Mailbox not found.');
    await gmail.revokeAccountToken(account);
    await accounts.deleteOne({ _id: account._id });
    res.status(204).end();
  });

  // Google redirects the browser here; it carries no bearer token, so identity comes from the signed state.
  const callbackRouter = express.Router();
  callbackRouter.get('/email/oauth/callback', async (req, res) => {
    const q = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }).safeParse(req.query);
    let returnTo = '/settings';
    try {
      if (!q.success || !q.data.state) throw new GmailAuthError('Missing OAuth state');
      const state = crypto.verifyState<{ userId: string; redirectUri: string; returnTo: string }>(q.data.state);
      returnTo = state.returnTo;
      if (q.data.error || !q.data.code) throw new GmailAuthError(q.data.error ?? 'Missing authorization code');
      const { credentials, email, displayName } = await gmail.exchangeCode(q.data.code, state.redirectUri);
      if (!isReadOnlyGmailGrant(credentials.scope)) {
        // Missing read access, or more than read access: keep nothing.
        await gmail.revokeCredentials(credentials);
        throw new GmailAuthError('Only read-only Gmail access is accepted');
      }
      const now = Date.now();
      const encrypted = crypto.encryptJson<OAuthCredentials>(credentials);
      const result = await accounts.findOneAndUpdate(
        { userId: state.userId, email },
        {
          $set: { credentials: encrypted, status: 'connected', displayName, updatedAt: now },
          $setOnInsert: { _id: mailboxId(state.userId, email), userId: state.userId, email, syncStatus: 'idle', createdAt: now },
        },
        { upsert: true, returnDocument: 'after' },
      );
      if (result) void sync.syncAccount(result._id).catch(() => undefined);
      res.redirect(303, returnUrl(returnTo, { gmail: 'connected' }));
    } catch (error) {
      logger.warn({ event: 'gmail_oauth_failed', reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown' });
      res.redirect(303, returnUrl(returnTo, { gmail: 'error' }));
    }
  });

  const userData: UserDataProvider = {
    async export(userId) {
      const list = await accounts.find({ userId }, { projection: { credentials: 0 } }).sort({ createdAt: 1 }).toArray();
      return { emailAccounts: list.map((a) => accountToApi(a, sync.isSyncing(a._id))) };
    },
    async delete(userId) {
      // Same as disconnect: revoke at Google (best-effort), then forget the mailbox.
      for (const account of await accounts.find({ userId }).toArray()) {
        await gmail.revokeAccountToken(account);
        await accounts.deleteOne({ _id: account._id });
      }
    },
  };

  let timer: NodeJS.Timeout | undefined;
  return {
    router,
    callbackRouter,
    userData,
    gmail,
    accounts,
    pauseSync(paused) {
      sync.pauseWhile(paused);
    },
    syncUser: (userId) => sync.tick(userId),
    startWorkers() {
      if (timer) return;
      const tick = () => void sync.tick().catch((error: unknown) => {
        logger.warn({ event: 'gmail_sync_tick_failed', reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown' });
      });
      // Start at once so a restart resumes interrupted syncs without waiting for the first interval.
      tick();
      timer = setInterval(tick, SYNC_INTERVAL_MS);
      timer.unref();
    },
    async close() {
      if (timer) clearInterval(timer);
      await sync.stop();
    },
  };
}
