import type { Collection, Db } from 'mongodb';
import type { z } from 'zod';
import type { ItrBillDto, ItrBillEdits, ItrBillFields, ItrColumnMapping, ItrDocumentDto, ItrMailboxSearch, ItrMissingStatementSms, ItrRunDto, ItrRowVerification, ItrSettingsInput, ItrStatementVerification, ItrStatementStatus } from '@finobix/contracts';
import type { EncryptedSecret } from '../email/models.js';
import type { ForeignAmount } from '../finance/models.js';
import type { ModelUsage, ValidationResult } from './extraction.types.js';
import type { BankStatement, MatchReason, StatementKind, StatementParseMethod, StatementTxn } from './statement.types.js';

export type Bill = {
  _id: string;
  userId: string;
  fy: string;
  runId?: string;
  accountId?: string;
  messageId?: string;
  origin?: ItrBillDto['origin'];
  uploadId?: string;
  storageKey?: string;
  transactionId?: string;
  pages?: ItrBillDto['pages'];
  mailbox?: string;
  storedOnly?: boolean;
  standalone?: boolean;
  statementSearchIds?: string[];
  attachmentId?: string;
  documentSource: ItrBillDto['documentSource'];
  filename: string;
  mimeType: string;
  emailDate: number;
  subject: string;
  fromEmail: string;
  reasons: ('gmail_query' | 'sender_domain' | 'attachment_name')[];
  status: ItrBillDto['status'];
  extraction?: ItrBillFields;
  edits?: ItrBillEdits;
  evidence?: ItrBillDto['evidence'];
  validation?: ValidationResult;
  payment?: NonNullable<ItrBillDto['payment']>;
  error?: string;
  textKey?: string;
  originalReady?: boolean;
  duplicateOf?: string;
  usage?: ModelUsage[];
  password?: EncryptedSecret;
  forceEscalation?: boolean;
  createdAt: number;
  updatedAt: number;
};

export type Run = {
  _id: string;
  userId: string;
  fy: string;
  accountIds: string[];
  query?: string;
  state: ItrRunDto['state'];
  active: boolean;
  discovered: boolean;
  mailboxes?: ItrMailboxSearch[];
  emailsScanned: number;
  error?: string;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
};

export type Settings = Omit<ItrSettingsInput, 'pdfPasswords'> & {
  _id: string;
  userId: string;
  passwords: EncryptedSecret[];
};

export type ItrDocument = Pick<ItrDocumentDto, 'origin' | 'status' | 'fy' | 'filename' | 'mimeType' | 'size'> & {
  _id: string;
  userId: string;
  sha256: string;
  storageKey: string;
  kind?: NonNullable<ItrDocumentDto['kind']>;
  statementId?: string;
  billIds?: string[];
  captureId?: string;
  transactionId?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
};

export type Statement = {
  _id: string;
  userId: string;
  fy: string;
  source: 'upload' | 'email';
  billId?: string;
  uploadId?: string;
  filename: string;
  mimeType: string;
  sha256: string;
  storageKey: string;
  size: number;
  status: z.infer<typeof ItrStatementStatus>;
  kind?: StatementKind;
  institution?: string;
  accountMask?: string;
  periodFrom?: string;
  periodTo?: string;
  openingBalancePaise?: number;
  closingBalancePaise?: number;
  debitTotalPaise?: number;
  creditTotalPaise?: number;
  txnCount?: number;
  parseMethod?: StatementParseMethod;
  pages?: number;
  columnMapping?: ItrColumnMapping;
  headerFingerprint?: string;
  mappingPreview?: BankStatement['mappingPreview'];
  checks?: BankStatement['checks'];
  verification?: ItrStatementVerification;
  missingSms?: ItrMissingStatementSms[];
  corroborationConflicts?: number;
  mailboxes?: ItrMailboxSearch[];
  emailSearchStatus?: 'queued' | 'searching' | 'reading' | 'complete' | 'failed';
  gmailSearchConsent?: true;
  searchPhaseStartedAt?: number;
  reviewRevision?: number;
  billsReadSinceMatch?: number;
  gmailBatch?: {
    query: string;
    from: number;
    to: number;
    after: number;
    exhausted: boolean;
    mailboxes: {
      accountId: string;
      email: string;
      nextPage?: string;
      pending?: string[];
      done?: boolean;
      failure?: Extract<ItrMailboxSearch, { status: 'failed' }>['reason'];
    }[];
  };
  emailSearchError?: string;
  /** Last debit rowIndex the Gmail search covered. Kept on failure so a retry resumes. */
  emailSearchAfter?: number;
  /** The search looks in mail stored on the server before Gmail. */
  savedSearchPending?: boolean;
  /** Last debit rowIndex the stored-mail search covered. */
  savedSearchAfter?: number;
  matchingPending?: boolean;
  matchingError?: string;
  /** Which part of matchingPending is running, for progress. */
  matchingStage?: 'checking' | 'matching';
  password?: EncryptedSecret;
  usage?: ModelUsage[];
  error?: string;
  createdAt: number;
  updatedAt: number;
};

export type StatementRow = Omit<StatementTxn, 'amount' | 'balance' | 'originalAmount' | 'originalCurrency' | 'match'> & {
  userId: string;
  amountPaise: number;
  verification?: ItrRowVerification;
  corroboratingTransactionId?: string;
  balancePaise?: number;
  foreignAmount?: ForeignAmount;
};

export type Match = {
  _id: string;
  userId: string;
  source: 'finance' | 'statement';
  transactionId: string;
  fy: string;
  status: StatementTxn['match']['status'];
  billIds: string[];
  rejectedBillIds: string[];
  score?: number;
  reasons: MatchReason[];
  candidates: { billId: string; score: number; reasons?: MatchReason[] }[];
  updatedAt: number;
};

export type UserWork = {
  _id: string; userId: string; lastWorkedAt: number; deleting?: boolean; lease?: string; leaseUntil?: number;
  uploadLease?: string; uploadLeaseUntil?: number;
  /** A user request is waiting for the lease; the worker doesn't claim before this time. */
  wantedUntil?: number;
  /** FYs to match again once the bills queued for reading are done (one pass instead of one per bill). */
  reconcileFys?: string[];
  reconcileRevision?: number;
};

export async function itrCollections(db: Db) {
  const c = {
    documents: db.collection<ItrDocument>('itr_documents'),
    bills: db.collection<Bill>('itr_bills'),
    runs: db.collection<Run>('itr_runs'),
    statements: db.collection<Statement>('itr_statements'),
    rows: db.collection<StatementRow>('itr_statement_txns'),
    settings: db.collection<Settings>('itr_settings'),
    matches: db.collection<Match>('itr_matches'),
    work: db.collection<UserWork>('itr_work'),
    mappings: db.collection<{ _id: string; userId: string; fingerprint: string; mapping: ItrColumnMapping }>('itr_statement_mappings'),
    budgets: db.collection<{ _id: string; userId: string; month: string; reservedMicros: number }>('itr_ai_budgets'),
    originals: db.collection<{ _id: string; userId: string; key: string }>('itr_blobs'),
  };
  await c.bills.createIndex({ userId: 1, fy: 1, messageId: 1, attachmentId: 1 }, {
    name: 'gmail_bill_identity', unique: true, partialFilterExpression: { messageId: { $type: 'string' } },
  });
  // The prototype's full unique index treated every uploaded bill as the same null message.
  await c.bills.dropIndex('userId_1_fy_1_messageId_1_attachmentId_1').catch(error => {
    if (error?.code !== 27 && error?.code !== 26) throw error;
  });
  await Promise.all([
    c.documents.createIndex({ userId: 1, fy: 1, sha256: 1, captureId: 1 }, { unique: true }),
    c.documents.createIndex({ status: 1, userId: 1, createdAt: 1 }),
    c.documents.createIndex({ userId: 1, createdAt: -1, _id: -1 }),
    c.bills.createIndex({ userId: 1, uploadId: 1 }),
    c.bills.createIndex({ userId: 1, uploadId: 1, 'pages.from': 1 }, {
      unique: true, partialFilterExpression: { uploadId: { $type: 'string' }, 'pages.from': { $type: 'number' } },
    }),
    c.bills.createIndex({ userId: 1, fy: 1, status: 1, createdAt: -1, _id: -1 }),
    c.bills.createIndex({ userId: 1, runId: 1, status: 1 }),
    c.bills.createIndex({ userId: 1, statementSearchIds: 1, status: 1 }, { sparse: true }),
    c.runs.createIndex({ userId: 1, active: 1 }, { unique: true, partialFilterExpression: { active: true } }),
    c.runs.createIndex({ userId: 1, fy: 1, startedAt: -1 }),
    c.statements.createIndex({ userId: 1, sha256: 1 }, { unique: true }),
    c.statements.createIndex({ userId: 1, fy: 1, createdAt: -1, _id: -1 }),
    c.rows.createIndex({ userId: 1, statementId: 1, dedupeKey: 1 }, { unique: true }),
    c.rows.createIndex({ userId: 1, fy: 1, date: -1, _id: -1 }),
    c.rows.createIndex({ userId: 1, statementId: 1, rowIndex: 1 }),
    c.settings.createIndex({ userId: 1 }, { unique: true }),
    c.matches.createIndex({ userId: 1, source: 1, transactionId: 1 }, { unique: true }),
    c.matches.createIndex({ userId: 1, billIds: 1, status: 1 }),
    c.work.createIndex({ userId: 1 }, { unique: true }),
    c.mappings.createIndex({ userId: 1, fingerprint: 1 }, { unique: true }),
    c.budgets.createIndex({ userId: 1, month: 1 }, { unique: true }),
    c.originals.createIndex({ userId: 1, key: 1 }, { unique: true }),
  ]);
  return c;
}

export type ItrCollections = Awaited<ReturnType<typeof itrCollections>>;
export type TransactionCollection = Collection<import('../finance/models.js').TransactionDoc>;
