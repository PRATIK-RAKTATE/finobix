import { timingSafeEqual } from 'node:crypto';
import express, { type Express, type RequestHandler } from 'express';
import { createAccountViewRouter } from './admin/account-view.js';
import { createAdminModule } from './admin/index.js';
import { createAuthModule } from './auth/index.js';
import type { Brainer } from './brainer/index.js';
import { createEmailModule, type EmailModule } from './email/index.js';
import { createFinanceModule, type FinanceModule } from './finance/index.js';
import type { Extractor } from './finance/extraction.service.js';
import { createItrModule } from './itr/index.js';
import { createMailModule, type MailModule } from './mail/index.js';
import { ensureCollections } from './mail/models.js';
import type { StoredMailBills } from './mail/post.service.js';
import type { TransactionDoc } from './finance/models.js';
import { AiRate } from './shared/ai-rate.js';
import type { BlobStore } from './shared/blob-store.js';
import type { Config } from './shared/config.js';
import type { Database } from './shared/db.js';
import { cors, errorHandler, notFoundHandler, requestId } from './shared/http.js';

export interface FinobixApp {
  app: Express;
  finance: FinanceModule;
  email: EmailModule;
  itr?: Awaited<ReturnType<typeof createItrModule>>;
  mail?: MailModule;
  startWorkers(): void;
  close(): Promise<void>;
}

function basicAuth(password: string): RequestHandler {
  const expected = Buffer.from(password);
  return (req, res, next) => {
    const header = req.get('authorization') ?? '';
    const given = header.startsWith('Basic ') ? Buffer.from(header.slice(6), 'base64').toString().split(':').slice(1).join(':') : '';
    const g = Buffer.from(given);
    if (g.length === expected.length && timingSafeEqual(g, expected)) return next();
    res.set('WWW-Authenticate', 'Basic realm="Finobix admin"').status(401).end();
  };
}

/**
 * Composes the modules into one Express app (modular monolith, as in amailer):
 * auth, finance (SMS / manual / captures / transactions), email (Gmail) and
 * the Brainer management console.
 */
export async function createApp(options: {
  config: Config;
  env: NodeJS.ProcessEnv;
  database: Database;
  brainer: Brainer;
  blobs: BlobStore;
  itrBlobs?: BlobStore;
  /** Storage for the full-mailbox store (bodies over 8 KB, attachments). Defaults to `blobs`. */
  mailBlobs?: BlobStore;
  /** Override the mail AI (tests). */
  mailAi?: Parameters<typeof createMailModule>[0]['ai'];
  /** Brainer's management Express app, mounted at /internal/brainer when an admin password is set. */
  brainerConsole?: Express;
  extractor?: Extractor;
}): Promise<FinobixApp> {
  const { config, database } = options;
  // Collections first written lazily are created up front: a full cluster then fails here, loudly.
  await ensureCollections(database.db, ['ai_rate', 'ai_settings', 'ai_settings_history']);
  const auth = await createAuthModule({
    db: database.db, sessionTtlMs: config.sessionTtlMs, adminEmails: config.adminEmails,
    accountAccess: config.accountAccess, accountAccessPasswordOnly: config.accountAccessPasswordOnly,
    webAppUrl: config.webAppUrl,
  });
  const rate = new AiRate(database.db.collection('ai_rate'), config.itr.aiRpm);
  let itr: FinobixApp['itr'];
  const finance = await createFinanceModule({
    db: database.db,
    brainer: options.brainer,
    blobs: options.blobs,
    requireUser: auth.requireUser,
    requireAdmin: auth.requireAdmin,
    extractor: options.extractor,
    rateLimits: config.rateLimits,
    rawMessageRetentionDays: config.rawMessageRetentionDays,
    aiRate: config.itr.enabled ? rate : undefined,
    mailboxSourceRefs: config.itr.enabled,
    ...(config.itr.enabled ? {
      transactionBill: (userId: string, id: string) => itr!.transactionBill(userId, id),
      forwardReceipts: true,
    } : {}),
  });
  // Existing prototype records remain eligible for account export/deletion while the API is disabled.
  const itrDataExists = config.itr.enabled
    || await database.db.listCollections({ name: 'itr_bills' }, { nameOnly: true }).hasNext();
  const itrBlobs = options.itrBlobs ?? options.blobs;
  const email = await createEmailModule({
    db: database.db,
    env: options.env,
    encryptionSecret: config.encryptionSecret,
    webAppUrl: config.webAppUrl,
    requireUser: auth.requireUser,
    sink: finance.ingestEmails,
    itrBlobs: itrDataExists ? itrBlobs : undefined,
  });
  // ITR is created before the mail store, which fills this in so statement rows can find their bills in stored mail.
  const storedMail: { current?: StoredMailBills } = {};
  if (email.source) itr = await createItrModule({
    db: database.db, email: email.source, blobs: itrBlobs, receiptBlobs: options.blobs, brainer: options.brainer, rate,
    monthlyMicros: config.itr.monthlyMicros, encryptionSecret: config.encryptionSecret,
    requireUser: auth.requireUser, recordAiCall: finance.recordAiCall, transactions: finance.transactions, storedMail,
  });
  // Data written by the full-mailbox store stays exportable and deletable while the feature is off.
  const mailDataExists = config.mail.enabled
    || await database.db.listCollections({ name: 'mail_messages' }, { nameOnly: true }).hasNext();
  const mail = mailDataExists ? await createMailModule({
    db: database.db, gmail: email.gmail, accounts: email.accounts, blobs: options.mailBlobs ?? options.blobs, brainer: options.brainer,
    requireUser: auth.requireUser, recordAiCall: finance.recordAiCall, rate, dailyLimit: config.mail.dailyLimit, ai: options.mailAi,
    aiWorkers: config.mail.aiWorkers,
    fetchOptions: { concurrency: config.mail.fetchConcurrency, backfills: config.mail.fetchBackfills },
    transactions: finance.transactions, transactionDocs: database.db.collection<TransactionDoc>('transactions'),
    bills: config.itr.enabled ? itr?.mailBills : undefined,
    passwords: itr ? (userId) => itr!.pdfPasswords(userId) : undefined,
  }) : undefined;
  if (config.mail.enabled && mail) {
    storedMail.current = mail.storedBills;
    // The full download already reads every message: the finance-only sync waits until it is done.
    email.pauseSync(() => mail.fetch.backfilling());
  }
  auth.addUserDataProvider(finance.userData);
  if (mail) auth.addUserDataProvider(mail.userData);
  if (itr) auth.addUserDataProvider(itr.userData);
  auth.addUserDataProvider(email.userData);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');
  app.use(requestId());
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store, private' });
    next();
  });

  app.get('/healthz', async (_req, res) => {
    try {
      await database.ping();
      res.json({ status: 'ok', storage: options.blobs.kind });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  if (options.brainerConsole) {
    if (config.adminPassword) app.use('/internal/brainer', basicAuth(config.adminPassword), options.brainerConsole);
    else if (!config.production) app.use('/internal/brainer', options.brainerConsole);
  }

  const admin = createAdminModule(database.db, options.blobs, auth, {
    fetch: mail?.fetch,
    throttle: email.gmail.throttle,
    mailEnabled: config.mail.enabled,
    workersEnabled: config.workersEnabled,
    settings: {
      mailAiDailyLimit: config.mail.dailyLimit,
      mailAiWorkers: config.mail.aiWorkers,
      fetchConcurrency: config.mail.fetchConcurrency,
      fetchBackfills: config.mail.fetchBackfills,
      aiGlobalRpm: config.itr.aiRpm,
    },
  }, {
    sync: config.mail.enabled && mail ? userId => mail.fetch.tick(userId) : email.syncUser,
    resumeAi: config.mail.enabled && mail ? userId => mail.resumeAi(userId) : undefined,
  });
  app.use('/admin', admin.ui);

  const v1 = express.Router();
  v1.use(cors(config.webAppOrigins));
  v1.use(email.callbackRouter);
  v1.use(auth.router);
  v1.use('/admin', admin.api);
  v1.use('/email', email.router);
  if (config.itr.enabled && itr) v1.use('/itr', itr.router);
  if (config.mail.enabled && mail) v1.use('/mail', mail.router);
  v1.use(finance.router);
  app.use('/v1', v1);
  if (config.accountAccess) app.use(createAccountViewRouter(config.webAppUrl));

  app.use(notFoundHandler());
  app.use(errorHandler());

  return {
    app,
    finance,
    email,
    itr,
    mail,
    startWorkers() {
      finance.startWorkers();
      email.startWorkers();
      if (config.itr.enabled) itr?.work.start();
      if (config.mail.enabled) mail?.startWorkers();
    },
    async close() {
      await Promise.all([finance.close(), email.close(), itr?.work.close(), mail?.close()]);
    },
  };
}
