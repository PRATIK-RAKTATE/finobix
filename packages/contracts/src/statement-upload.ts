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
  /** Bill matching in mail; null until the statement has been matched once. */
  bills: StatementBillCoverage | null;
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
  /** null for credits. */
  bill: StatementRowBillSummary | null;
}

/** A mail that may be the bill for a statement charge. */
export interface StatementRowBill {
  id: string;
  mailId: string;
  /** PDF/image in that mail to download as proof; null when the proof is the mail itself or a link. */
  attachmentId: string | null;
  attachmentName: string | null;
  /** "Download invoice" link found in the mail. */
  link: string | null;
  proof: 'invoice_pdf' | 'receipt_mail' | 'payment_alert' | 'link_only' | 'mail';
  /** 0–100 from the checks without AI; band high ≥ 80, medium 50–79, low 30–49. */
  score: number;
  band: 'high' | 'medium' | 'low';
  reasons: string[];
  mail: { from: string; fromEmail: string; subject: string; date: string; type: string | null };
  status: 'candidate' | 'confirmed' | 'rejected';
  decidedBy: 'rules' | 'ai' | 'user';
  source: 'match' | 'search';
  ai: {
    verdict: 'same_payment' | 'related' | 'different';
    proofKind: string;
    reason: string;
    invoiceNo: string | null;
    invoiceDate: string | null;
    gstin: string | null;
    seller: string | null;
    itrSection: string | null;
    /** Checks the AI's answer failed against the mail (then it cannot confirm). */
    checks: string[];
    checkedAt: string;
  } | null;
}

/** Bill state of a debit row. Credits have none. */
export interface StatementRowBillSummary {
  state: 'found' | 'possible' | 'none' | 'not_checked';
  /** The confirmed bill, else the best candidate. */
  best: StatementRowBill | null;
  candidates: number;
  checkedAt: string | null;
  funnel: { inWindow: number; amountOrRef: number; kept: number } | null;
  aiError: string | null;
}

export interface StatementBillCoverage {
  status: 'queued' | 'running' | 'done';
  debitRows: number;
  withBill: number;
  withCandidates: number;
  finishedAt: string | null;
  error: string | null;
}
