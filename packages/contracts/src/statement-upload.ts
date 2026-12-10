export type StatementExtractionStatus = 'queued' | 'reading' | 'verified' | 'needs_review' | 'needs_password' | 'failed';

/** Row-by-row reading of an uploaded statement. Money in integer paise. */
export interface StatementExtraction {
  status: StatementExtractionStatus;
  pagesTotal: number | null;
  pagesRead: number;
  rowCount: number;
  /** Rows the checks could not confirm. */
  flaggedRows: number;
  institution: string | null;
  accountLast4: string | null;
  kind: 'bank' | 'credit_card' | 'other' | null;
  periodFrom: string | null;
  periodTo: string | null;
  /** Bank: opening balance. Card: previous statement balance. As printed. */
  openingPaise: number | null;
  /** Bank: closing balance. Card: total amount due. As printed. */
  closingPaise: number | null;
  debitPaise: number | null;
  creditPaise: number | null;
  /** true: opening ± rows = closing; false: they differ by differencePaise; null: not checkable. */
  reconciled: boolean | null;
  differencePaise: number | null;
  /** What the checks could not confirm, in plain words. */
  problems: string[];
  error: string | null;
  updatedAt: string | null;
  finishedAt: string | null;
}

export interface StatementUpload {
  id: string;
  filename: string;
  sizeBytes: number;
  createdAt: string;
  extraction: StatementExtraction;
}

export interface StatementRow {
  index: number;
  page: number;
  /** YYYY-MM-DD */
  date: string;
  narration: string;
  ref: string | null;
  direction: 'debit' | 'credit';
  amountPaise: number;
  balancePaise: number | null;
  /** Why this row could not be confirmed; empty when it passed every check. */
  flags: string[];
}
