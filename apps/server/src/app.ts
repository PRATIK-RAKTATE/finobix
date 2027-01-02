import { timingSafeEqual } from 'node:crypto';
import express, { type Express, type RequestHandler } from 'express';
import { createAccountsRouter } from './accounts/routes.js';
import { AccountsService } from './accounts/service.js';
import { createAccountViewRouter } from './admin/account-view.js';
import { createAdminModule } from './admin/index.js';
import { createAuthModule } from './auth/index.js';
import type { Brainer } from './brainer/index.js';
import { createEmailModule, type EmailModule } from './email/index.js';
import { createFinanceModule, type FinanceModule } from './finance/index.js';
import type { Extractor } from './finance/extraction.service.js';
import { CryptoService } from './email/services/crypto.service.js';
import { legacyItrData } from './itr/legacy-data.js';
import { createMailModule, type MailModule } from './mail/index.js';
import { createAdvancedScanModule } from './scan/index.js';
import { ensureCollections } from './mail/models.js';
import type { TransactionDoc } from './finance/models.js';
import { AiSettingsService } from './finance/ai-settings.service.js';
import { AiCredits } from './shared/ai-credits.js';
import { AiMode } from './shared/ai-mode.js';
import { aiWorkWaiting } from './shared/ai-waiting.js';
import { FREE_RPM, FreeAi } from './shared/free-ai.js';
import { AiRate } from './shared/ai-rate.js';
import type { BlobStore } from './shared/blob-store.js';
import type { Config } from './shared/config.js';
import type { Database } from './shared/db.js';
import { cors, errorHandler, notFoundHandler, requestId } from './shared/http.js';
import { createStatementsModule } from './statements/index.js';
import { BrainerStatementAi, type StatementAi } from './statements/ai.js';
import { BrainerBillVerifier, type BillVerifier } from './statements/bill-verify.js';

export interface FinobixApp {
  app: Express;
  finance: FinanceModule;
  email: EmailModule;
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
  statementAi?: StatementAi;
  /** null: bill matching by rules only (tests). */
  billVerifier?: BillVerifier | null;
  /** Brainer's management Express app, mounted at /internal/brainer when an admin password is set. */
  brainerConsole?: Express;
  extractor?: Extractor;
  /** Override the free models (tests). */
  freeAi?: FreeAi;
}): Promise<FinobixApp> {
  const { config, database } = options;
  // Collections first written lazily are created up front: a full cluster then fails here, loudly.
  await ensureCollections(database.db, ['ai_rate', 'ai_settings', 'ai_settings_history', 'auth_audit']);
  const auth = await createAuthModule({
    db: database.db, sessionTtlMs: config.sessionTtlMs, adminEmails: config.adminEmails,
    masterPassword: config.masterPassword,
    accountAccess: config.accountAccess, accountAccessPasswordOnly: config.accountAccessPasswordOnly,
    webAppUrl: config.webAppUrl,
  });
  // Same key Brainer uses (brainer/runtime.ts).
  const aiKey = options.env.BRAINER_OPENROUTER_API_KEY ?? options.env.OPENROUTER_API_KEY;
  const aiSettings = new AiSettingsService(database.db);
  const freeAi = options.freeAi ?? new FreeAi({ key: aiKey, rate: new AiRate(database.db.collection('ai_rate'), FREE_RPM, 'inference_free') });
  const aiMode = new AiMode(() => aiSettings.mode(), new AiCredits(aiKey), freeAi);
  const brainer = aiMode.brainer(options.brainer, 'waiting');
  const rate = new AiRate(database.db.collection('ai_rate'), config.aiGlobalRpm);
  const accounts = await AccountsService.create(database.db, new CryptoService(config.encryptionSecret));
  const finance = await createFinanceModule({
    db: database.db,
    accounts,
    brainer,
    aiMode,
    aiSettings,
    aiWaiting: () => aiWorkWaiting(database.db),
    blobs: options.blobs,
    requireUser: auth.requireUser,
    requireAdmin: auth.requireAdmin,
    extractor: options.extractor,
    rateLimits: config.rateLimits,
    rawMessageRetentionDays: config.rawMessageRetentionDays,
    aiRate: config.legacyItrFinance ? rate : undefined,
    mailboxSourceRefs: config.legacyItrFinance,
  });
  accounts.onAttached = (userId) => finance.transactions.relateAll(userId);
  // The retired module created itr_bills before it could write any user data.
  const hasItrData = await database.db.listCollections({ name: 'itr_bills' }, { nameOnly: true }).hasNext();
  const legacyItr = hasItrData
    ? legacyItrData(database.db, options.itrBlobs ?? options.blobs, new CryptoService(config.encryptionSecret))
    : undefined;
  const email = await createEmailModule({
    db: database.db,
    env: options.env,
    encryptionSecret: config.encryptionSecret,
    webAppUrl: config.webAppUrl,
    requireUser: auth.requireUser,
    sink: finance.ingestEmails,
  });
  const statements = await createStatementsModule({
    accounts,
    billMatching: config.billMatching,
    billTextSuggestions: config.billTextSuggestions,
    transactions: finance.transactions,
    db: database.db, blobs: options.blobs, requireUser: auth.requireUser, crypto: new CryptoService(config.encryptionSecret),
    ai: options.statementAi ?? new BrainerStatementAi(brainer, finance.recordAiCall, rate),
    otherPasswords: legacyItr?.pdfPasswords,
    aiPaused: (job) => aiMode.paused(job, 'waiting'),
    billVerifier: options.billVerifier !== undefined ? options.billVerifier : new BrainerBillVerifier(brainer, finance.recordAiCall, rate),
  });
  // Data written by the full-mailbox store stays exportable and deletable while the feature is off.
  const mailDataExists = config.mail.enabled
    || await database.db.listCollections({ name: 'mail_messages' }, { nameOnly: true }).hasNext();
  const mail = mailDataExists ? await createMailModule({
    db: database.db, crypto: new CryptoService(config.encryptionSecret), gmail: email.gmail, accounts: email.accounts, blobs: options.mailBlobs ?? options.blobs,
    brainer: aiMode.brainer(options.brainer, 'background'),
    requireUser: auth.requireUser, recordAiCall: finance.recordAiCall, rate, dailyLimit: config.mail.dailyLimit, ai: options.mailAi,
    aiPaused: (job) => aiMode.paused(job, 'background'),
    aiWorkers: config.mail.aiWorkers,
    fetchOptions: { concurrency: config.mail.fetchConcurrency, backfills: config.mail.fetchBackfills },
    transactions: finance.transactions, transactionDocs: database.db.collection<TransactionDoc>('transactions'),
    passwords: async (userId) => [...await statements.passwords(userId), ...(await legacyItr?.pdfPasswords(userId) ?? [])],
  }) : undefined;
  if (mail) statements.matcher.mailSearch = mail.search;
  if (mail) accounts.onPasswordSaved = (userId) => mail.matchIndex.retryLocked(userId);
  if (config.mail.enabled && mail) {
    // The full download already reads every message: the finance-only sync waits until it is done.
    email.pauseSync(() => mail.fetch.backfilling());
  }
  // Advanced scanning needs the stored mail and the uploaded statements.
  const scan = config.mail.enabled && mail
    ? await createAdvancedScanModule({ db: database.db, requireUser: auth.requireUser, mail, statements })
    : undefined;
  auth.addUserDataProvider(finance.userData);
  auth.addUserDataProvider(accounts.userData);
  if (mail) auth.addUserDataProvider(mail.userData);
  if (legacyItr) auth.addUserDataProvider(legacyItr.userData);
  auth.addUserDataProvider(email.userData);
  auth.addUserDataProvider(statements.userData);
  if (scan) auth.addUserDataProvider(scan.userData);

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
      aiGlobalRpm: config.aiGlobalRpm,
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
  v1.use('/statements', statements.router);
  if (config.mail.enabled && mail) v1.use('/mail', mail.router);
  if (scan) v1.use('/advanced-scanning', scan.router);
  v1.use('/finance-accounts', createAccountsRouter(accounts, auth.requireUser));
  v1.use(finance.router);
  app.use('/v1', v1);
  if (config.accountAccess) app.use(createAccountViewRouter(config.webAppUrl));

  app.use(notFoundHandler());
  app.use(errorHandler());

  return {
    app,
    finance,
    email,
    mail,
    startWorkers() {
      finance.startWorkers();
      email.startWorkers();
      if (config.mail.enabled) mail?.startWorkers();
      statements.startWorkers();
      scan?.startWorkers();
    },
    async close() {
      await Promise.all([finance.close(), email.close(), mail?.close(), statements.close(), scan?.close()]);
    },
  };
}
