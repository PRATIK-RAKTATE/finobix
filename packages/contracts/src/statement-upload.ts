import type { StatementAccountLink } from './finance-account.js';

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
  /** Automatic bill matching is on for this user (BILL_MATCHING); the bill column is shown only then. */
  billMatching: boolean;
  /** The saved account it belongs to, or what the user has to decide; null until it is read. */
  account: StatementAccountLink | null;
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
  /** The original amount of a foreign-currency charge, when the statement prints it. */
  foreignAmount: { currency: string; amountMinor: number; decimals: number } | null;
  /** The add-on card of this row, when the statement covers several cards. */
  cardLast4: string | null;
  balancePaise: number | null;
  /** Why this row could not be confirmed; empty when it passed every check. */
  flags: string[];
  /** null for credits. Without automatic matching (`billMatching` false) it holds only what the user decided. */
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
  /** split: one bill covers several charges · combined: several bills cover this charge. */
  group: 'split' | 'combined' | null;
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

/** A mail found by the user's search for a charge; scored like a candidate, not saved. */
export type StatementBillSearchHit = Pick<StatementRowBill, 'mailId' | 'attachmentId' | 'attachmentName' | 'link' | 'proof' | 'score' | 'band' | 'reasons' | 'mail'> & {
  /** What was typed is in a PDF attachment of the mail. */
  foundInPdf: boolean;
};

/** Bill state of a debit row. Credits have none. */
export interface StatementRowBillSummary {
  /** no_email: the stored mail cannot hold this bill (see noEmailReason); it does not count as missing. */
  state: 'found' | 'possible' | 'none' | 'not_checked' | 'no_email';
  noEmailReason: 'before_history' | 'no_mailbox' | 'still_downloading' | null;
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
  /** Charges left out of debitRows because no stored mail could cover them. */
  noEmail: number;
  finishedAt: string | null;
  error: string | null;
}

/** A verified statement compared with the recorded transactions of its account. */
export interface StatementReconciliation {
  rows: number;
  matched: number;
  /** Row indexes that are not recorded; the user decides whether to add them. */
  missing: number[];
  /** Ids of transactions seen in SMS or Gmail that the statement does not have; to be checked, never deleted. */
  notOnStatement: string[];
}
