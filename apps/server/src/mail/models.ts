import type { Collection, Db } from 'mongodb';
import type { MailMatch } from './match-index.js';

/** Bodies up to this many UTF-8 bytes stay in MongoDB; bigger ones go to R2 (gzipped). */
export const INLINE_BODY_BYTES = 8 * 1024;
/** First characters of the text kept in MongoDB for search and AI, whatever the body size. */
export const TEXT_HEAD_CHARS = 2000;
/** Attachments bigger than this are listed but not copied to R2. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export const MAIL_TYPES = [
  'bank_alert', 'card_alert', 'bill', 'receipt', 'invoice', 'statement', 'tax_doc', 'insurance', 'investment',
  'salary', 'refund', 'subscription', 'otp_security', 'personal', 'work', 'newsletter', 'promotion', 'social', 'other',
] as const;
export type MailType = (typeof MAIL_TYPES)[number];

/** Types that are never about money; "delete non-financial mail" offers these. */
export const NON_FINANCE_TYPES: readonly MailType[] = ['otp_security', 'personal', 'work', 'newsletter', 'promotion', 'social', 'other'];

/**
 * Where a message is in the pipeline:
 * stored (downloaded) → classified (summary + type) → extracted (finance fields) | done (not finance).
 */
/** AI attempts per stage before a mail shows as failed. */
export const MAX_ATTEMPTS = 5;
/** Times a failed mail is automatically given a fresh set of attempts, at least FAILED_RETRY_AFTER_MS apart. */
export const FAILED_RETRY_ROUNDS = 3;
export const FAILED_RETRY_AFTER_MS = 30 * 60_000;

/** Tries to download a failed attachment 5, 20, 80 and 320 minutes apart; after these, once a day. */
export const ATTACHMENT_TRIES = 5;
/** When to try again after try number `tries` failed. */
export const attachmentWaitMs = (tries: number) => (tries >= ATTACHMENT_TRIES ? 24 * 60 * 60_000 : 5 * 60_000 * 4 ** (tries - 1));

export type MailStage = 'stored' | 'classified' | 'extracted' | 'done';

export type MailAttachment = {
  /** Stable id within the message (Gmail's attachment id changes between fetches). */
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  /**
   * stored: bytes in R2 · too_large: over MAX_ATTACHMENT_BYTES, listed only · failed: downloaded again
   * automatically (see ATTACHMENT_TRIES) · gone: no longer in Gmail, so it can't be copied.
   */
  status: 'stored' | 'too_large' | 'failed' | 'gone';
  sha256?: string;
  /** R2 key (content-addressed per user, so the same file in many mails is stored once). */
  storageKey?: string;
};

export type MailExtract = {
  title: string;
  direction: 'debit' | 'credit' | 'none';
  /** Rupee amount in paise; null when the amount is in another currency or not shown. */
  amountPaise: number | null;
  foreignAmount: { currency: string; amountMinor: number; decimals: number } | null;
  /** YYYY-MM-DD as shown in the mail, else the mail's date. */
  txnDate: string;
  merchant: string | null;
  invoiceNo: string | null;
  reference: string | null;
  accountLast4: string | null;
  upiVpa: string | null;
  gstPaise: number | null;
  summary: string;
  itrSectionHint: string | null;
  /** True when the amount as written appears in the mail or its attachments. */
  amountGrounded: boolean;
  /** Attachments whose text was read for this extraction. */
  attachmentsRead: string[];
  /** True when money actually moved (paid, charged, credited, refunded); false for a bill due, a quote or a notice. Missing on mail read before 8 Dec 2026. */
  moneyMoved?: boolean;
  /** Read from scanned pages or images by the vision model, so the amount could not be checked against text. */
  fromImages: boolean;
  /** Password-protected attachments that none of the saved PDF passwords opened. */
  lockedAttachments: string[];
};

/** What happened when an extracted finance mail was added to the user's records. */
export type MailPosting = {
  /** created: a new transaction from this mail · linked: matched an SMS / email / manual one already there · none: not added. */
  transaction: 'created' | 'linked' | 'none';
  transactionId: string | null;
  /** ITR bills made from this mail (its attachments, or its body). */
  billIds: string[];
  /** Why no transaction was added, in plain words. */
  note: string | null;
  postedAt: Date;
};

/** One Gmail message, stored whole. */
export type MailMessage = {
  _id: string;
  userId: string;
  accountId: string;
  gmailId: string;
  threadId: string;
  from: string;
  fromEmail: string;
  to: string[];
  cc: string[];
  subject: string;
  snippet: string;
  date: Date;
  labelIds: string[];
  sizeEstimate: number | null;
  /** Plain-text body when it is at most INLINE_BODY_BYTES; else in R2 at `textRef`. */
  text: string | null;
  textRef: string | null;
  textBytes: number;
  /** First TEXT_HEAD_CHARS of the text, always present (search, AI). */
  textHead: string;
  /** Sanitized HTML body, inline when small, else in R2 at `htmlRef`. */
  html: string | null;
  htmlRef: string | null;
  htmlBytes: number;
  attachments: MailAttachment[];
  /** Failed tries to download the failed attachments again, and when the next try is due. Missing = due now. */
  attachmentTries?: number;
  attachmentRetryAt?: Date | null;
  deletedInGmail: boolean;

  stage: MailStage;
  /** AI order: 0 first, 1 (promotions, social, forums without attachments) after. Missing on mail stored before 9 Dec 2026 = 0. */
  aiPriority?: number;
  /** Pipeline claim, attempts and the last error of the current stage. */
  claimUntil: Date | null;
  claimToken: string | null;
  attempts: number;
  error: string | null;
  /** Automatic retries of this mail after it failed (see FAILED_RETRY_ROUNDS). Missing = 0. */
  failedRetries?: number;

  summary: string | null;
  isFinance: boolean | null;
  mailType: MailType | null;
  categoryId: string | null;
  confidence: number | null;
  classifiedAt: Date | null;
  /** The user changed the type or the finance flag by hand. Re-scans never overwrite it. */
  userCorrected?: boolean;
  /** Version of the HTML-to-text rules the stored text was built with (missing = before version 2). */
  textVersion?: number;

  extract: MailExtract | null;
  extractedAt: Date | null;
  /** Bill-matching keys (no AI), filled in the background by MailMatchIndexer. */
  match?: MailMatch;
  /** Set once the extract was turned into a transaction and ITR bills; null means still to do. */
  posting?: MailPosting | null;
  postClaimUntil?: Date | null;

  createdAt: Date;
  updatedAt: Date;
};

/** Per-mailbox download state of the full-mailbox store. */
export type MailSyncState = {
  _id: string; // the email account id
  userId: string;
  /** Gmail history id that live sync continues from; set when the listing starts, so new mail arrives during it too. */
  historyId: string | null;
  /** History id taken before the listing started, so mail arriving during it is picked up afterwards. */
  startHistoryId: string | null;
  listing: {
    /** Gmail search being listed (the floor date, or a catch-up window after a history gap). */
    query: string;
    pageToken: string | null;
    done: boolean;
    /** Ids seen so far in this listing. */
    listed: number;
    /** Gmail's estimate of how many messages the listing has. */
    estimatedTotal: number | null;
    startedAt: Date;
    finishedAt: Date | null;
    /** LISTING_VERSION it was made with; an older listing is done once more. */
    version?: number;
  };
  /** Ids that could not be downloaded; retried on every run, a page at a time. */
  failedIds: string[];
  lease: { owner: string; until: number } | null;
  lastRunAt: Date | null;
  /** Last time new mail was read from Gmail's history; a history gap is re-listed from shortly before it. */
  liveAt?: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/** A message the user deleted from Finobix; never downloaded again. */
export type MailTombstone = {
  _id: string; // `${accountId}:${gmailId}`
  userId: string;
  accountId: string;
  gmailId: string;
  purgedAt: Date;
};

export type MailCollections = {
  messages: Collection<MailMessage>;
  sync: Collection<MailSyncState>;
  tombstones: Collection<MailTombstone>;
  searchText: Collection<MailSearchText>;
};

/** The words of one mail for searching, apart from mail_messages to keep those documents small. _id is the mail's. */
export type MailSearchText = {
  _id: string;
  userId: string;
  /** Text of its PDF attachments. */
  pdf: string;
  /** Subject, sender, summary, file names and the mail text. */
  body: string;
};

/** Creates every collection up front: a full cluster then fails at start, not silently later. */
export async function ensureCollections(db: Db, names: string[]): Promise<void> {
  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  for (const name of names) {
    if (existing.has(name)) continue;
    try {
      await db.createCollection(name);
    } catch (error) {
      if ((error as { code?: number })?.code !== 48) throw error; // created meanwhile by another server
    }
  }
}

export async function mailCollections(db: Db): Promise<MailCollections> {
  await ensureCollections(db, ['mail_messages', 'mail_sync', 'mail_tombstones', 'mail_search']);
  const messages = db.collection<MailMessage>('mail_messages');
  const sync = db.collection<MailSyncState>('mail_sync');
  const tombstones = db.collection<MailTombstone>('mail_tombstones');
  const searchText = db.collection<MailSearchText>('mail_search');
  await Promise.all([
    searchText.createIndex({ userId: 1, pdf: 'text', body: 'text' }, { name: 'mail_search_text', weights: { pdf: 10, body: 1 }, default_language: 'none' }),
    messages.createIndex({ userId: 1, accountId: 1, gmailId: 1 }, { unique: true }),
    messages.createIndex({ userId: 1, date: -1, _id: -1 }),
    messages.createIndex({ userId: 1, mailType: 1, date: -1 }),
    messages.createIndex({ stage: 1, claimUntil: 1, userId: 1, date: -1 }),
    // Download speed and last saved copy per mailbox (admin sync page).
    messages.createIndex({ accountId: 1, createdAt: -1 }),
    // AI order within a user: priority, then newest first.
    messages.createIndex({ stage: 1, userId: 1, aiPriority: 1, date: -1 }),
    messages.createIndex({ userId: 1, 'attachments.sha256': 1 }),
    // Mail with a failed attachment only, for the automatic download retry.
    messages.createIndex({ accountId: 1, attachmentRetryAt: 1 }, { name: 'attachment_retry', partialFilterExpression: { 'attachments.status': 'failed' } }),
    // Failed mail only, for the automatic retry.
    messages.createIndex({ updatedAt: 1 }, { name: 'failed_ai_retry', partialFilterExpression: { attempts: { $gte: MAX_ATTEMPTS } } }),
    // Statement matching: by amount and date, in rupees or in the bill's own currency.
    messages.createIndex({ userId: 1, 'extract.amountPaise': 1, 'extract.txnDate': 1 }),
    messages.createIndex({ userId: 1, 'extract.foreignAmount.amountMinor': 1, 'extract.txnDate': 1 }),
    messages.createIndex({ userId: 1, 'extract.txnDate': 1 }),
    messages.createIndex({ userId: 1, 'match.amounts': 1, date: 1 }),
    messages.createIndex({ userId: 1, 'match.refs': 1 }),
    messages.createIndex({ 'match.v': 1, date: -1 }),
    // Extracted mail still to be added to transactions / ITR bills.
    messages.createIndex({ stage: 1, posting: 1, postClaimUntil: 1 }, { partialFilterExpression: { stage: 'extracted' } }),
    messages.createIndex({ userId: 1, 'posting.transactionId': 1 }, { partialFilterExpression: { 'posting.transactionId': { $type: 'string' } } }),
    messages.createIndex(
      {
        // The userId prefix keeps every text search inside one user's mail.
        userId: 1,
        subject: 'text', fromEmail: 'text', summary: 'text', textHead: 'text',
        'extract.title': 'text', 'extract.merchant': 'text', 'extract.invoiceNo': 'text', 'extract.reference': 'text',
      },
      {
        name: 'mail_text',
        weights: { 'extract.invoiceNo': 10, 'extract.reference': 10, 'extract.merchant': 6, 'extract.title': 5, subject: 4, fromEmail: 3, summary: 2, textHead: 1 },
        default_language: 'none',
      },
    ),
    sync.createIndex({ userId: 1 }),
    tombstones.createIndex({ userId: 1, accountId: 1 }),
  ]);
  return { messages, sync, tombstones, searchText };
}
