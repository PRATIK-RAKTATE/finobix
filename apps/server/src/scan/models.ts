import type { Collection, Db } from 'mongodb';

/** The steps of an advanced scan, in order. */
export const SCAN_STEPS = ['baseline', 'rebuild_text', 'ai', 'search', 'report'] as const;
export type ScanStep = (typeof SCAN_STEPS)[number];

/** Why a stored mail was sent back to the AI reader. */
export const REREAD_REASONS = ['payment_in_non_finance', 'never_read', 'no_amount', 'amount_not_in_text', 'attachments_cut', 'more_text'] as const;
export type RereadReason = (typeof REREAD_REASONS)[number];

/** Bill coverage of one uploaded statement's debit rows. */
export type StatementSnapshot = {
  statementId: string;
  filename: string;
  institution: string | null;
  accountLast4: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  /** The statement's own checks passed (`verified`) or it needs review. */
  verified: boolean;
  debitRows: number;
  /** Rows with a confirmed bill (by the rules, the AI or the user). */
  withBill: number;
  /** Rows with possible bills waiting for the user. */
  withCandidates: number;
};

export type ScanStepState = { status: 'waiting' | 'running' | 'done'; startedAt: Date | null; finishedAt: Date | null };

/** One user's advanced scan. One document per user (`_id` = userId); a new scan replaces a finished one. */
export type ScanDoc = {
  _id: string;
  userId: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  step: ScanStep;
  steps: Record<ScanStep, ScanStepState>;
  counts: {
    /** Stored mails whose text was rebuilt from their HTML. */
    rebuilt: number;
    textChanged: number;
    rebuildFailed: number;
    /** Mails sent back to the AI reader, by reason. */
    reread: Partial<Record<RereadReason, number>>;
    /** Statements matched again in the search step, and those that failed. */
    statementsMatched: number;
    statementsFailed: number;
  };
  /** Statements still to match in the search step (set when the step starts). */
  searchQueue: string[] | null;
  baseline: StatementSnapshot[];
  after: StatementSnapshot[];
  log: { at: Date; message: string }[];
  error: string | null;
  startedAt: Date;
  updatedAt: Date;
  finishedAt: Date | null;
  leaseUntil: Date | null;
  leaseToken: string | null;
};

export async function scanCollection(db: Db): Promise<Collection<ScanDoc>> {
  const scans = db.collection<ScanDoc>('advanced_scans');
  await scans.createIndex({ status: 1, leaseUntil: 1, updatedAt: 1 });
  return scans;
}
