import { timingSafeEqual } from 'node:crypto';
import express, { type Express, type RequestHandler } from 'express';
import { createAuthModule } from './auth/index.js';
import type { Brainer } from './brainer/index.js';
import { createEmailModule, type EmailModule } from './email/index.js';
import { createFinanceModule, type FinanceModule } from './finance/index.js';
import type { Extractor } from './finance/extraction.service.js';
import type { BlobStore } from './shared/blob-store.js';
import type { Config } from './shared/config.js';
import type { Database } from './shared/db.js';
import { cors, errorHandler, notFoundHandler, requestId } from './shared/http.js';

export interface FinobixApp {
  app: Express;
  finance: FinanceModule;
  email: EmailModule;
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
  /** Brainer's management Express app, mounted at /internal/brainer when an admin password is set. */
  brainerConsole?: Express;
  extractor?: Extractor;
}): Promise<FinobixApp> {
  const { config, database } = options;
  const auth = await createAuthModule({ db: database.db, sessionTtlMs: config.sessionTtlMs, adminEmails: config.adminEmails });
  const finance = await createFinanceModule({
    db: database.db,
    brainer: options.brainer,
    blobs: options.blobs,
    requireUser: auth.requireUser,
    requireAdmin: auth.requireAdmin,
    extractor: options.extractor,
    rateLimits: config.rateLimits,
  });
  const email = await createEmailModule({
    db: database.db,
    env: options.env,
    encryptionSecret: config.encryptionSecret,
    webAppUrl: config.webAppUrl,
    requireUser: auth.requireUser,
    sink: finance.ingestEmails,
  });
  // Export order: transactions, balances, captures, then emailAccounts. Deletion runs
  // in reverse, so mailboxes are disconnected before finance data is removed.
  auth.addUserDataProvider(finance.userData);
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

  const v1 = express.Router();
  v1.use(cors(config.webAppOrigins));
  v1.use(email.callbackRouter);
  v1.use(auth.router);
  v1.use('/email', email.router);
  v1.use(finance.router);
  app.use('/v1', v1);

  app.use(notFoundHandler());
  app.use(errorHandler());

  return {
    app,
    finance,
    email,
    startWorkers() {
      finance.startWorkers();
      email.startWorkers();
    },
    async close() {
      await Promise.all([finance.close(), email.close()]);
    },
  };
}
