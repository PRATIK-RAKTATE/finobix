import { setTimeout as delay } from 'node:timers/promises';
import express, { type RequestHandler, type Router } from 'express';
import type { Db } from 'mongodb';
import { logger } from '../brainer/observe.js';
import type { MailCollections } from '../mail/models.js';
import type { MailStore } from '../mail/store.service.js';
import type { BillMatcher } from '../statements/bill-matcher.js';
import type { StatementCollections } from '../statements/extractor.js';
import { ok } from '../shared/http.js';
import type { UserDataProvider } from '../shared/user-data.js';
import { scanCollection } from './models.js';
import { AdvancedScan } from './service.js';

const IDLE_MS = 5_000;

export interface AdvancedScanModule {
  router: Router;
  scan: AdvancedScan;
  userData: UserDataProvider;
  startWorkers(): void;
  close(): Promise<void>;
}

/** Advanced scanning: re-runs mail → bill → statement-row finding over a user's existing data. */
export async function createAdvancedScanModule(options: {
  db: Db;
  requireUser: RequestHandler;
  mail: { collections: MailCollections; store: MailStore };
  statements: { collections: StatementCollections; matcher: BillMatcher };
}): Promise<AdvancedScanModule> {
  const scans = await scanCollection(options.db);
  const scan = new AdvancedScan({
    scans,
    mail: { c: options.mail.collections, store: options.mail.store },
    statements: { c: options.statements.collections, matcher: options.statements.matcher },
  });

  const router = express.Router();
  router.use(options.requireUser);
  const userId = (res: express.Response): string => res.locals.user!.id;
  router.get('/', async (_req, res) => ok(res, await scan.view(userId(res))));
  router.post('/start', async (_req, res) => ok(res, await scan.start(userId(res)), undefined, 202));
  router.post('/stop', async (_req, res) => {
    await scan.stop(userId(res));
    ok(res, { stopped: true });
  });

  const stopping = new AbortController();
  let running: Promise<void> | undefined;
  return {
    router,
    scan,
    userData: {
      async export(userId) {
        const doc = await scans.findOne({ _id: userId }, { projection: { leaseToken: 0, leaseUntil: 0 } });
        return { advancedScan: doc };
      },
      async delete(userId) {
        await scans.deleteOne({ _id: userId });
      },
    },
    startWorkers() {
      if (running) return;
      running = (async () => {
        while (!stopping.signal.aborted) {
          let worked = false;
          try {
            worked = await scan.tickOnce();
          } catch (error) {
            logger.warn({ event: 'advanced_scan_tick_failed', reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
          }
          if (!worked) await delay(IDLE_MS, undefined, { signal: stopping.signal }).catch(() => undefined);
        }
      })();
    },
    async close() {
      stopping.abort();
      await running;
    },
  };
}
