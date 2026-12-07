import type { Collection, Db } from 'mongodb';
import type { z } from 'zod';
import type { ItrBillDto, ItrBillEdits, ItrBillFields, ItrColumnMapping, ItrRunDto, ItrSettingsInput, ItrStatementStatus } from '@finobix/contracts';
import type { EncryptedSecret } from '../email/models.js';
import type { ForeignAmount } from '../finance/models.js';
import type { ModelUsage, ValidationResult } from './extraction.types.js';
import type { BankStatement, MatchReason, StatementKind, StatementParseMethod, StatementTxn } from './statement.types.js';

export type Bill = {
  _id: string;
  userId: string;
  fy: string;
  runId: string;
  accountId: string;
  messageId: string;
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

export type Statement = {
  _id: string;
  userId: string;
  fy: string;
  source: 'upload' | 'email';
  billId?: string;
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
  password?: EncryptedSecret;
  usage?: ModelUsage[];
  error?: string;
  createdAt: number;
  updatedAt: number;
};

export type StatementRow = Omit<StatementTxn, 'amount' | 'balance' | 'originalAmount' | 'originalCurrency' | 'match'> & {
  userId: string;
  amountPaise: number;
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
  candidates: { billId: string; score: number }[];
  updatedAt: number;
};

export type UserWork = {
  _id: string; userId: string; lastWorkedAt: number; deleting?: boolean; lease?: string; leaseUntil?: number;
  /** A user request is waiting for the lease; the worker doesn't claim before this time. */
  wantedUntil?: number;
};

export async function itrCollections(db: Db) {
  const c = {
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
  await Promise.all([
    c.bills.createIndex({ userId: 1, fy: 1, messageId: 1, attachmentId: 1 }, { unique: true }),
    c.bills.createIndex({ userId: 1, fy: 1, status: 1, createdAt: -1, _id: -1 }),
    c.bills.createIndex({ userId: 1, runId: 1, status: 1 }),
    c.runs.createIndex({ userId: 1, active: 1 }, { unique: true, partialFilterExpression: { active: true } }),
    c.runs.createIndex({ userId: 1, fy: 1, startedAt: -1 }),
    c.statements.createIndex({ userId: 1, sha256: 1 }, { unique: true }),
    c.statements.createIndex({ userId: 1, fy: 1, createdAt: -1, _id: -1 }),
    c.rows.createIndex({ userId: 1, statementId: 1, dedupeKey: 1 }, { unique: true }),
    c.rows.createIndex({ userId: 1, fy: 1, date: -1, _id: -1 }),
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
