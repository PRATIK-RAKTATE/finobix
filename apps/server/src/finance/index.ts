import type { RequestHandler, Router } from 'express';
import type { Db } from 'mongodb';
import type { EmailInput } from '@finobix/parsers';
import type { AccountsService } from '../accounts/service.js';
import type { Brainer } from '../brainer/index.js';
import type { AiMode } from '../shared/ai-mode.js';
import type { AiRate } from '../shared/ai-rate.js';
import type { AiCallRecorder } from './extraction.service.js';
import type { BlobStore } from '../shared/blob-store.js';
import type { RateLimits } from '../shared/config.js';
import type { UserDataProvider } from '../shared/user-data.js';
import { AiLogService } from './ai-log.service.js';
import { AiSettingsService } from './ai-settings.service.js';
import { confirmWaitingPayments } from './auto-confirm.js';
import { requeueUnreadable } from './requeue-unreadable.js';
import { CategoryRulesService } from './category-rules.service.js';
import { CapturesService } from './captures.service.js';
import { hasMailboxSourceRefs, migrateEmailSourceRefs } from './email-source-ref.js';
import { EmailLogService } from './email-log.service.js';
import { BrainerExtractor, type Extractor } from './extraction.service.js';
import { IngestService, type IngestResult } from './ingest.service.js';
import { financeCollections } from './models.js';
import { createFinanceRouter } from './routes.js';
import { TransactionsService } from './transactions.service.js';
import { FinanceUserData } from './user-data.service.js';
import { RetentionService } from './retention.service.js';
import { startFinanceWorker } from './worker.js';

export interface FinanceModule {
  router: Router;
  recordAiCall: AiCallRecorder;
  transactions: TransactionsService;
  /** Export / deletion of the user's transactions, raw messages, captures and balances. */
  userData: UserDataProvider;
  /** Hook for the email module: store financial emails as transactions. */
  ingestEmails(userId: string, emails: EmailInput[], accountId?: string): Promise<IngestResult>;
  /** Runs one round of background AI work immediately (used by tests). */
  runWorkerOnce(): Promise<void>;
  startWorkers(): void;
  close(): Promise<void>;
}

export async function createFinanceModule(options: {
  db: Db;
  brainer: Brainer;
  aiMode: AiMode;
  aiSettings: AiSettingsService;
  /** AI work not done yet, for all users. */
  aiWaiting: () => Promise<number>;
  blobs: BlobStore;
  requireUser: RequestHandler;
  requireAdmin: RequestHandler;
  /** Override AI extraction (tests). Defaults to Brainer. */
  extractor?: Extractor;
  rateLimits?: RateLimits;
  rawMessageRetentionDays?: number;
  aiRate?: AiRate;
  mailboxSourceRefs?: boolean;
  accounts?: AccountsService;
}): Promise<FinanceModule> {
  const collections = await financeCollections(options.db);
  const migrated = await hasMailboxSourceRefs(options.db);
  // One-time move to mailbox-scoped email references; afterwards ingestion stays scoped.
  if (options.mailboxSourceRefs && !migrated) await migrateEmailSourceRefs(options.db, collections);
  const scoped = options.mailboxSourceRefs || migrated;
  await confirmWaitingPayments(options.db, collections);
  await requeueUnreadable(options.db, collections);
  const categoryRules = new CategoryRulesService(collections);
  const transactions = new TransactionsService(collections, categoryRules, options.accounts);
  const aiLog = new AiLogService(collections);
  const emailLog = new EmailLogService(collections);
  const { aiSettings, aiMode } = options;
  await aiSettings.init();
  const ingest = new IngestService(collections, transactions);
  const captures = new CapturesService(collections, transactions, options.blobs, options.extractor ?? new BrainerExtractor(options.brainer, aiLog.recorder, aiSettings, options.aiRate),
    async () => (await aiSettings.get()).aiCategorization, () => aiMode.paused('decision', 'waiting'));
  const router = createFinanceRouter({ requireUser: options.requireUser, transactions, ingest, captures, categoryRules, aiLog, aiMode, aiWaiting: options.aiWaiting, emailLog, aiSettings, requireAdmin: options.requireAdmin, rateLimits: options.rateLimits });
  const retention = new RetentionService(collections, options.blobs, options.rawMessageRetentionDays);
  const userData = new FinanceUserData(collections, options.blobs);
  let stop: (() => Promise<void>) | undefined;

  return {
    router,
    recordAiCall: aiLog.recorder,
    transactions,
    userData,
    ingestEmails: (userId, emails, accountId) => ingest.ingestEmails(userId, emails, scoped ? accountId : undefined),
    async runWorkerOnce() {
      while (await ingest.processNextSms());
      while (await captures.processNextCapture());
      while (await captures.processNextRawMessage());
      while (await captures.categorizeNext().catch(() => false));
      await retention.run();
    },
    startWorkers() {
      stop ??= startFinanceWorker(captures, retention, ingest);
    },
    async close() {
      await stop?.();
    },
  };
}
