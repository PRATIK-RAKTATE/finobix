import type { Collection, Db, Filter } from 'mongodb';
import type { AccountKind, PaymentChannel, TransactionDirection, TransactionSource } from '@finobix/contracts';

/** An amount paid in another currency, as integer minor units (USD 6.45 = 645, decimals 2). Never converted. */
export interface ForeignAmount {
  currency: string;
  amountMinor: number;
  decimals: number;
}

/** A stored transaction. Amounts are integer paise. */
/** The other side of the same bank reference: money moved between the user's accounts, or a payment that came back. */
export interface TransactionLink {
  transactionId: string;
  kind: 'self_transfer' | 'possible_reversal';
}

export interface TransactionDoc {
  _id: string;
  userId: string;
  /** statement: added from a statement row the user's messages did not have. */
  source: TransactionSource | 'statement';
  /** Unique per user + source: SMS "<deviceId>:<smsId>", Gmail "<accountId>:<messageId>", capture id, idempotency key. */
  sourceRef: string;
  direction: TransactionDirection;
  amountPaise: number;
  currency: 'INR';
  /** Set for foreign payments. `amountPaise` stays 0 until the user enters the rupee amount. */
  foreignAmount?: ForeignAmount | null;
  occurredAt: Date;
  institution: string | null;
  accountKind: AccountKind;
  accountLast4: string | null;
  /** The debit card used, when the message names both the card and its bank account. */
  cardLast4?: string | null;
  /** The user's saved account (finance_accounts); null when none or several fit. */
  financeAccountId?: string | null;
  /** Money back for an earlier purchase, when the message says so. */
  refund?: boolean;
  /** The purchase this credit pays back; it then lowers spending instead of counting as income. */
  refundOf?: string | null;
  /** The user chose or removed the transfer or refund link; it is not changed automatically again. */
  relationByUser?: boolean;
  /**
   * Confirmed without the user. auto: read by AI and counted at once, still editable and corrected by better evidence;
   * sources: two independent sources agree; statement: a verified statement has it.
   */
  confirmedBy?: 'auto' | 'sources' | 'statement' | null;
  /** The user took an automatic confirmation back; it is not confirmed automatically again. */
  keepInReview?: boolean;
  /** The statement row that proves it. `seen`: a message about a payment added from a statement arrived later. */
  statement?: { statementId: string; rowKey: string; seen?: boolean } | null;
  /** The verified statement of its account and period that does not have it: to be checked. */
  notOnStatement?: string | null;
  /** Set on both records when they share a reference with opposite directions. */
  link?: TransactionLink | null;
  channel: PaymentChannel;
  counterparty: string | null;
  reference: string | null;
  balancePaise: number | null;
  categoryId: string;
  /** Who chose the category. User choices are never overwritten. */
  categorySource: 'rule' | 'ai' | 'user';
  categoryRuleId?: string | null;
  /**
   * needs_review is not counted in totals. Only for what may not be a separate real payment: bank messages from a plain
   * mobile number, receipts that fit several recorded payments, and confirmations the user took back.
   */
  status: 'confirmed' | 'needs_review';
  note: string | null;
  rawMessageId: string | null;
  captureId: string | null;
  /** Fingerprint of the request body, for idempotent manual creates. */
  requestHash: string | null;
  aiCategorizedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** No bank message, statement or user has confirmed it yet, so better evidence may still confirm or correct it. */
export const isUnproven = (t: Pick<TransactionDoc, 'status' | 'confirmedBy'>) => t.status === 'needs_review' || t.confirmedBy === 'auto';
/** The same as a query. */
export const UNPROVEN: Filter<TransactionDoc> = { $or: [{ status: 'needs_review' }, { confirmedBy: 'auto' }] };

/** A bank SMS or financial email as received, kept so it can be re-parsed later. */
export interface RawMessageDoc {
  _id: string;
  userId: string;
  source: 'sms' | 'email';
  sourceRef: string;
  deviceId: string | null;
  sender: string;
  subject: string | null;
  body?: string;
  transactionPurged?: boolean;
  receivedAt: Date;
  /**
   * parsed: rules produced a transaction / balance. duplicate: same spend already stored.
   * ignored: not a transaction. pending_ai: rules failed, waiting for AI extraction.
   */
  status: 'pending_rules' | 'parsed' | 'duplicate' | 'ignored' | 'pending_ai' | 'ai_done' | 'failed';
  transactionId: string | null;
  attempts: number;
  claimUntil: Date | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Something the user dropped into the app: a receipt image or pasted text. */
export interface CaptureDoc {
  _id: string;
  userId: string;
  kind: 'image' | 'text';
  status: 'pending' | 'processing' | 'done' | 'no_transaction' | 'failed';
  text: string | null;
  storageKey: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  note: string | null;
  requestHash: string | null;
  idempotencyKey: string | null;
  attempts: number;
  claimUntil: Date | null;
  error: string | null;
  transactionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BalanceDoc {
  _id: string;
  userId: string;
  institution: string;
  accountKind: AccountKind;
  accountLast4: string | null;
  balancePaise: number;
  reportedAt: Date;
  source: TransactionSource;
  sourceRef: string;
}

export type AiCallKind = 'capture_text' | 'capture_image' | 'sms' | 'email' | 'categorize' | 'itr_extract' | 'itr_statement' | 'itr_tiebreak' | 'mail_classify' | 'mail_extract';

/**
 * One AI call made for a user, for the "AI activity" view. Brainer keeps its own
 * global log; this one is per user so a user only ever sees their own calls.
 * Image bytes are never stored here (replaced by a placeholder).
 */
export interface AiCallDoc {
  _id: string;
  userId: string;
  /** Brainer request id, to find the same call in the Brainer console. */
  requestId: string;
  kind: AiCallKind;
  subjectType: 'capture' | 'raw_message' | 'transaction' | 'itr_bill' | 'itr_statement' | 'itr_match' | 'mail_message';
  subjectId: string;
  capability: 'decisions' | 'vision' | 'text';
  tier: 'low' | 'medium' | 'high';
  status: 'success' | 'error';
  errorCode: string | null;
  errorMessage: string | null;
  model: string | null;
  provider: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  latencyMs: number;
  /** What was sent to the model (messages + response schema). */
  input: unknown;
  /** What came back: the model's text and the parsed decision. */
  output: unknown;
  createdAt: Date;
}

export interface CategoryRuleDoc {
  _id: string;
  userId: string;
  matchKey: string;
  matchValue: string;
  categoryId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RepairBackupDoc {
  userId: string;
  collection: string;
  doc: unknown;
  createdAt: Date;
}

export interface FinanceCollections {
  categoryRules: Collection<CategoryRuleDoc>;
  transactions: Collection<TransactionDoc>;
  rawMessages: Collection<RawMessageDoc>;
  /** Originals of records changed by scripts/repair-accuracy.ts. */
  repairBackups: Collection<RepairBackupDoc>;
  captures: Collection<CaptureDoc>;
  balances: Collection<BalanceDoc>;
  aiCalls: Collection<AiCallDoc>;
}

export async function financeCollections(db: Db): Promise<FinanceCollections> {
  const c: FinanceCollections = {
    categoryRules: db.collection('category_rules'),
    transactions: db.collection('transactions'),
    rawMessages: db.collection('raw_messages'),
    repairBackups: db.collection('accuracy_repair_backup'),
    captures: db.collection('captures'),
    balances: db.collection('balances'),
    aiCalls: db.collection('ai_calls'),
  };
  await Promise.all([
    c.categoryRules.createIndex({ userId: 1, matchKey: 1 }, { unique: true }),
    c.transactions.createIndex({ deletedAt: 1 }, { partialFilterExpression: { deletedAt: { $type: 'date' } } }),
    c.transactions.createIndex({ userId: 1, source: 1, sourceRef: 1 }, { unique: true }),
    c.transactions.createIndex({ userId: 1, deletedAt: 1, occurredAt: -1, _id: -1 }),
    c.transactions.createIndex({ userId: 1, reference: 1 }, { partialFilterExpression: { reference: { $type: 'string' } } }),
    c.transactions.createIndex({ categoryId: 1, categorySource: 1, aiCategorizedAt: 1 }),
    c.aiCalls.createIndex({ userId: 1, createdAt: -1, _id: -1 }),
    // AI inputs contain message text; keep the activity log for 90 days.
    c.aiCalls.createIndex({ createdAt: 1 }, { expireAfterSeconds: 90 * 86_400 }),
    c.rawMessages.createIndex({ userId: 1, source: 1, sourceRef: 1 }, { unique: true }),
    c.rawMessages.createIndex({ status: 1, claimUntil: 1 }),
    c.rawMessages.createIndex({ userId: 1, source: 1, receivedAt: -1, _id: -1 }),
    c.captures.createIndex({ userId: 1, createdAt: -1 }),
    c.captures.createIndex({ userId: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }),
    c.captures.createIndex({ status: 1, claimUntil: 1 }),
    c.balances.createIndex({ userId: 1, source: 1, sourceRef: 1 }, { unique: true }),
    c.balances.createIndex({ userId: 1, institution: 1, accountLast4: 1, reportedAt: -1 }),
  ]);
  return c;
}
