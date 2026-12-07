import type { RequestHandler } from 'express';
import type { Db } from 'mongodb';
import type { User } from '../auth/index.js';
import type { Brainer } from '../brainer/index.js';
import type { EmailSource } from '../email/services/attachment.service.js';
import { CryptoService } from '../email/services/crypto.service.js';
import type { AiCallRecorder } from '../finance/extraction.service.js';
import type { AiCallDoc, TransactionDoc } from '../finance/models.js';
import type { TransactionsService } from '../finance/transactions.service.js';
import type { AiRate } from '../shared/ai-rate.js';
import type { BlobStore } from '../shared/blob-store.js';
import type { UserDataProvider } from '../shared/user-data.js';
import { itrCollections } from './models.js';
import { createItrRouter } from './routes.js';
import { ItrAiService } from './services/ai.service.js';
import { billDto, BillsService } from './services/bills.service.js';
import { MatchService } from './services/match.service.js';
import { rowDto, statementDto, StatementsService } from './services/statements.service.js';
import { ItrWork } from './work.js';

export async function createItrModule(options: {
  db: Db;
  email: EmailSource;
  blobs: BlobStore;
  brainer: Brainer;
  rate: AiRate;
  monthlyMicros: number;
  encryptionSecret: string;
  requireUser: RequestHandler;
  recordAiCall: AiCallRecorder;
  transactions: TransactionsService;
}) {
  const c = await itrCollections(options.db);
  const calls = options.db.collection<AiCallDoc>('ai_calls');
  const users = options.db.collection<User>('users');
  const crypto = new CryptoService(options.encryptionSecret);
  const ai = new ItrAiService(options.brainer, c.budgets, options.recordAiCall, options.rate, options.monthlyMicros);
  const bills = new BillsService(c, options.email, options.blobs, crypto, ai);
  const statements = new StatementsService(c, options.blobs, bills, crypto, ai, options.transactions);
  const matches = new MatchService(c, options.db.collection<TransactionDoc>('transactions'), bills, ai);
  const work = new ItrWork(c, options.email, bills, statements, async userId => (await users.countDocuments({ _id: userId, deletingAt: { $exists: false } }, { limit: 1 })) > 0,
    (userId, fy, signal) => matches.reconcile(userId, fy, signal));

  const userData: UserDataProvider = {
    async export(userId) {
      const [ownedBills, ownedStatements] = await Promise.all([
        c.bills.find({ userId }).toArray(), c.statements.find({ userId }).toArray(),
      ]);
      const rows = await c.rows.find({ userId, statementId: { $in: ownedStatements.filter(s => s.status === 'parsed').map(s => s._id) } }).toArray();
      return { itrBills: ownedBills.map(billDto), itrStatements: ownedStatements.map(statementDto), itrStatementTransactions: rows.map(rowDto) };
    },
    async delete(userId) {
      await work.purge(userId, async () => {
        for await (const statement of c.statements.find({ userId })) await options.blobs.delete(userId, statement.storageKey);
        for await (const blob of c.originals.find({ userId })) await options.blobs.delete(userId, blob.key);
        await options.email.delete(userId);
        await Promise.all([
          c.bills.deleteMany({ userId }), c.runs.deleteMany({ userId }), c.statements.deleteMany({ userId }),
          c.rows.deleteMany({ userId }), c.settings.deleteMany({ userId }), c.matches.deleteMany({ userId }),
          c.mappings.deleteMany({ userId }), c.budgets.deleteMany({ userId }), c.originals.deleteMany({ userId }),
        ]);
      });
    },
  };
  return {
    router: createItrRouter({ ...options, c, calls, work, bills, statements, matches, crypto }),
    userData,
    work,
    async transactionBill(userId: string, transactionId: string) {
      const detail = await matches.detail(userId, 'finance', transactionId);
      return detail.bills.length ? { status: detail.match?.status, bills: detail.bills.map(bill => ({ id: bill.id, title: bill.fields?.title ?? bill.filename })) } : null;
    },
  };
}
