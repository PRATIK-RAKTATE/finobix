import type { RequestHandler } from 'express';
import type { Db } from 'mongodb';
import type { User } from '../auth/index.js';
import type { Brainer } from '../brainer/index.js';
import type { EmailSource } from '../email/services/attachment.service.js';
import { CryptoService } from '../email/services/crypto.service.js';
import type { AiCallRecorder } from '../finance/extraction.service.js';
import type { AiCallDoc, CaptureDoc, RawMessageDoc, TransactionDoc } from '../finance/models.js';
import type { TransactionsService } from '../finance/transactions.service.js';
import type { AiRate } from '../shared/ai-rate.js';
import type { BlobStore } from '../shared/blob-store.js';
import type { UserDataProvider } from '../shared/user-data.js';
import { itrCollections } from './models.js';
import { createItrRouter } from './routes.js';
import { ItrAiService } from './services/ai.service.js';
import { billDto, BillsService } from './services/bills.service.js';
import { documentDto, DocumentsService } from './services/documents.service.js';
import { InvoiceSearchService } from './services/invoice-search.service.js';
import { StatementCorroboration } from './services/statement-corroboration.js';
import { MatchService } from './services/match.service.js';
import { MailBills } from './services/mail-bills.js';
import type { StoredMailBills } from '../mail/post.service.js';
import { rowDto, statementDto, StatementsService } from './services/statements.service.js';
import { ItrWork } from './work.js';

export async function createItrModule(options: {
  db: Db;
  email: EmailSource;
  blobs: BlobStore;
  receiptBlobs?: BlobStore;
  brainer: Brainer;
  rate: AiRate;
  monthlyMicros: number;
  encryptionSecret: string;
  requireUser: RequestHandler;
  recordAiCall: AiCallRecorder;
  transactions: TransactionsService;
  /** Filled in once the full-mailbox store exists (it is created after this module). */
  storedMail?: { current?: StoredMailBills };
}) {
  const c = await itrCollections(options.db);
  const calls = options.db.collection<AiCallDoc>('ai_calls');
  const users = options.db.collection<User>('users');
  const crypto = new CryptoService(options.encryptionSecret);
  const ai = new ItrAiService(options.brainer, c.budgets, options.recordAiCall, options.rate, options.monthlyMicros);
  const bills = new BillsService(c, options.email, options.blobs, crypto, ai);
  const statements = new StatementsService(c, options.blobs, bills, crypto, ai, options.transactions);
  const documents = new DocumentsService(c, options.blobs, bills, statements, ai);
  const finance = options.db.collection<TransactionDoc>('transactions');
  const captures = options.db.collection<CaptureDoc>('captures');
  await captures.createIndex({ itrForward: 1, status: 1, itrForwardAfter: 1, userId: 1 },
    { partialFilterExpression: { itrForward: true } });
  const matches = new MatchService(c, finance, bills, ai);
  const corroboration = new StatementCorroboration(c, finance);
  let wake: (userId: string, fy?: string) => Promise<void> = async () => undefined;
  const mailBills = new MailBills(c, options.blobs, (userId, fy) => wake(userId, fy));
  const invoices = new InvoiceSearchService(c, options.email, bills, finance,
    options.db.collection<RawMessageDoc>('raw_messages'), options.blobs, options.storedMail, mailBills);
  const work = new ItrWork(c, options.email, bills, statements, async userId => (await users.countDocuments({ _id: userId, deletingAt: { $exists: false } }, { limit: 1 })) > 0,
    (userId, fy, signal) => matches.reconcile(userId, fy, signal, { tiebreakMs: 4_000 }), documents, corroboration, invoices,
    { captures, blobs: options.receiptBlobs ?? options.blobs, transactions: finance });
  wake = (userId, fy) => work.wake(userId, fy);

  const userData: UserDataProvider = {
    async export(userId) {
      const [ownedBills, ownedStatements, ownedDocuments] = await Promise.all([
        c.bills.find({ userId }).toArray(), c.statements.find({ userId }).toArray(), c.documents.find({ userId }).toArray(),
      ]);
      const rows = await c.rows.find({ userId, statementId: { $in: ownedStatements.filter(s => s.status === 'parsed').map(s => s._id) } }).toArray();
      return { itrDocuments: ownedDocuments.map(documentDto), itrBills: ownedBills.map(billDto), itrStatements: ownedStatements.map(statementDto), itrStatementTransactions: rows.map(rowDto) };
    },
    async delete(userId) {
      await work.purge(userId, async () => {
        for await (const statement of c.statements.find({ userId, uploadId: { $exists: false } })) await options.blobs.delete(userId, statement.storageKey);
        for await (const blob of c.originals.find({ userId })) await options.blobs.delete(userId, blob.key);
        await options.email.delete(userId);
        await Promise.all([
          c.documents.deleteMany({ userId }), c.bills.deleteMany({ userId }), c.runs.deleteMany({ userId }), c.statements.deleteMany({ userId }),
          c.rows.deleteMany({ userId }), c.settings.deleteMany({ userId }), c.matches.deleteMany({ userId }),
          c.mappings.deleteMany({ userId }), c.budgets.deleteMany({ userId }), c.originals.deleteMany({ userId }),
        ]);
      });
    },
  };
  return {
    router: createItrRouter({ ...options, c, calls, work, bills, statements, matches, crypto, documents, invoices, corroboration }),
    userData,
    work,
    /** Turns finance mail from the full-mailbox store into bill candidates. */
    mailBills,
    /** The user's saved PDF passwords, for locked mail attachments. */
    pdfPasswords: (userId: string) => bills.passwords(userId),
    async transactionBill(userId: string, transactionId: string) {
      const detail = await matches.detail(userId, 'finance', transactionId);
      const captured = await c.bills.find({ userId, transactionId, origin: 'capture', status: { $ne: 'rejected' } }).toArray();
      const linked = new Map([...captured.map(billDto), ...detail.bills].map(bill => [bill.id, bill]));
      return linked.size ? { status: detail.match?.status ?? 'suggested',
        bills: [...linked.values()].map(bill => ({ id: bill.id, title: bill.fields?.title || bill.filename })) } : null;
    },
  };
}
