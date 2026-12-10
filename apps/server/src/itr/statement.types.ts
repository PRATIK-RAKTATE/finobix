import type { ItrColumnMapping as ColumnMapping } from '@finobix/contracts';
import type { ModelUsage } from './extraction.types.js';

export const STATEMENT_KINDS = ['bank', 'credit_card', 'upi', 'wallet', 'unknown'] as const;
export type StatementKind = typeof STATEMENT_KINDS[number];

export const STATEMENT_STATUSES = ['uploaded', 'parsing', 'needs_password', 'needs_mapping', 'parsed', 'error'] as const;
export type StatementStatus = typeof STATEMENT_STATUSES[number];

export type StatementParseMethod = 'xlsx_mapped' | 'csv_mapped' | 'pdf_text_ai' | 'pdf_vision_ai' | 'document_text_ai' | 'pdf_layout';

export const TXN_KINDS = ['purchase', 'refund', 'transfer', 'salary', 'interest', 'atm', 'fee', 'tax', 'emi', 'other'] as const;
export type TxnKind = typeof TXN_KINDS[number];

export const MATCH_STATUSES = ['unmatched', 'suggested', 'auto_matched', 'confirmed', 'rejected', 'ignored'] as const;
export type MatchStatus = typeof MATCH_STATUSES[number];

export type MatchReasonCode =
  | 'ref_in_narration'      // invoice/order/UPI ref of the bill appears in the narration (or vice versa)
  | 'amount_exact' | 'amount_close' | 'amount_fx' | 'amount_sum'   // amount_sum = one txn covers several bills
  | 'date_same' | 'date_near' | 'date_far'
  | 'merchant_match' | 'merchant_alias' | 'merchant_weak'
  | 'payment_method'        // card last4 / VPA on the bill matches
  | 'ai_tiebreak'
  | 'refund_of'             // credit that reverses an earlier debit
  | 'fx_fee_of'             // forex markup / GST-on-markup row attached to the foreign purchase before it
  | 'corroborated_payment'
  | 'statement_unverified'; // statement failed balance checks → never auto-match

export type MatchReason = { code: MatchReasonCode; detail: string; positive: boolean };

export type BankStatement = {
  _id: string;
  fy: string;                         // FY the user filed it under (rows carry their own fy)
  source: 'upload' | 'email';
  expenseId?: string;                 // when imported from an email_expenses bank/card statement item
  filename: string;
  mimeType: string;
  size: number;
  sha256: string;                     // unique — same file is never stored twice
  r2Key?: string;                     // original bytes (statements/<id>/<filename>)
  kind: StatementKind;
  institution?: string;
  accountMask?: string;               // never the full account number
  periodFrom?: string;
  periodTo?: string;
  openingBalance?: number;
  closingBalance?: number;
  status: StatementStatus;
  stage?: string;                     // human-readable progress, e.g. "Reading pages 4–6 of 12"
  claimUntil?: number;                // worker lease
  attempts: number;
  parseMethod?: StatementParseMethod;
  pages?: number;
  columnMapping?: ColumnMapping;
  /** Spreadsheets: hash of the normalised header row, so a mapping confirmed once is reused for the same bank. */
  headerFingerprint?: string;
  /** Spreadsheets in needs_mapping: header + first rows so the client can show a column picker. */
  mappingPreview?: { sheet: string; sheets: string[]; rows: string[][] };
  checks?: {
    balanceReconciles: boolean | null;  // null = no opening/closing balance to check against
    runningBalanceBreaks: number;
    ungroundedRows: number;
  };
  txnCount: number;
  debitTotal: number;
  creditTotal: number;
  usage: ModelUsage[];
  error?: string;
  createdAt: number;
  updatedAt: number;
};

/** Collection `email_statement_txns` */
export type StatementTxn = {
  _id: string;
  statementId: string;
  fy: string;                         // derived from `date`
  rowIndex: number;                   // order within the statement (0-based)
  page?: number;                      // PDFs: 1-based page
  sheetRow?: number;                  // spreadsheets: 0-based row in the sheet
  date: string;                       // ISO yyyy-mm-dd
  valueDate?: string;
  narration: string;
  merchant?: string;
  ref?: string;
  upiVpa?: string;
  cardLast4?: string;
  direction: 'debit' | 'credit';
  amount: number;                     // positive, statement currency (INR)
  originalAmount?: number;
  originalCurrency?: string;
  balance?: number;
  kind: TxnKind;
  grounded: boolean;                  // amount found verbatim in source text (always true for spreadsheets)
  dedupeKey: string;                  // unique
  match: {
    status: MatchStatus;
    expenseIds: string[];
    score?: number;
    reasons: MatchReason[];
    candidates: { expenseId: string; score: number }[];   // top 5
    rejectedExpenseIds: string[];     // pairs the user rejected — never suggested again
    method?: 'rules' | 'ai_tiebreak' | 'manual';
    ignoredReason?: string;
    decidedAt?: number;
  };
  createdAt: number;
  updatedAt: number;
};
