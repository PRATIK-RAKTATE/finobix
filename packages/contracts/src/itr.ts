import { z } from 'zod';

export const ItrFy = z.string().regex(/^20\d{2}-\d{2}$/).refine(
  (fy) => (Number(fy.slice(0, 4)) + 1) % 100 === Number(fy.slice(5)),
  'Use a financial year such as 2025-26.',
);
export const ItrSection = z.enum([
  '80C', '80D', '80E', '80G', '80GG', '24b', 'HRA', '80TTA',
  'business_expense', 'income_evidence', 'not_deductible', 'unknown',
]);
export type ItrSection = z.infer<typeof ItrSection>;

export const ItrDocumentType = z.enum([
  'tax_invoice', 'invoice', 'receipt', 'bank_statement', 'card_statement',
  'form16', 'form26as_ais', 'insurance_premium', 'loan_interest_certificate',
  'rent_receipt', 'donation_receipt', 'tuition_fee', 'broker_pnl', 'mf_cas', 'interest_certificate', 'other',
]);

export const ItrUploadKind = z.enum(['bill', 'statement']);
export const ItrBillOrigin = z.enum(['gmail', 'upload', 'capture']);
export const ItrDocumentStatus = z.enum([
  'uploaded', 'classifying', 'extracting', 'check1', 'check2', 'crosscheck', 'matching', 'ready', 'needs_review', 'error',
]);
export const ItrDocumentUpload = z.object({ fy: ItrFy }).strict();
export const ItrDocumentOverride = z.object({ kind: ItrUploadKind }).strict();
export interface ItrDocumentDto {
  id: string;
  fy: string;
  filename: string;
  mimeType: string;
  size: number;
  origin: 'upload' | 'capture';
  kind: z.infer<typeof ItrUploadKind> | null;
  status: z.infer<typeof ItrDocumentStatus>;
  statementId: string | null;
  billIds: string[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export const ItrBillStatus = z.enum([
  'candidate', 'processing', 'extracted', 'needs_review', 'needs_password', 'approved', 'rejected', 'error',
]);

const paise = z.number().int().nullable();
const nullableText = z.string().max(500).nullable();
export const ItrForeignAmount = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/).refine((v) => v !== 'INR'),
  amountMinor: z.number().int(),
  decimals: z.number().int().min(0).max(4),
}).strict();
export const ItrBillFields = z.object({
  documentType: ItrDocumentType,
  title: z.string().max(200),
  description: z.string().max(2000),
  purpose: z.string().max(2000),
  vendorName: z.string().max(300),
  vendorGstin: nullableText,
  invoiceNumber: nullableText,
  invoiceDate: z.iso.date().nullable(),
  paymentMethod: nullableText,
  subtotalPaise: paise,
  cgstPaise: paise,
  sgstPaise: paise,
  igstPaise: paise,
  taxTotalPaise: paise,
  totalPaise: paise,
  foreignAmount: ItrForeignAmount.nullable(),
  lineItems: z.array(z.object({ description: z.string().max(500), amountPaise: paise }).strict()).max(200),
  itrSection: ItrSection,
}).strict();
export type ItrBillFields = z.infer<typeof ItrBillFields>;
export const ItrBillEdits = ItrBillFields.partial().strict();
export type ItrBillEdits = z.infer<typeof ItrBillEdits>;
export const ItrScan = z.object({
  fy: ItrFy,
  accountIds: z.array(z.string().uuid()).max(30).default([]),
  consent: z.literal(true),
}).strict();
export const ItrSettingsInput = z.object({
  senderDomains: z.array(z.string().trim().toLowerCase().max(253).regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/)).max(80),
  sectionRules: z.array(z.object({ match: z.string().trim().min(1).max(200), section: ItrSection }).strict()).max(80),
  merchantAliases: z.record(z.string().trim().min(1).max(100), z.string().trim().min(1).max(100)).refine(
    (v) => Object.keys(v).length <= 80,
  ).default({}),
  pdfPasswords: z.array(z.string().min(1).max(128)).max(20).optional(),
}).strict();
export type ItrSettingsInput = z.infer<typeof ItrSettingsInput>;
export const ItrUnlock = z.object({ password: z.string().min(1).max(128), remember: z.boolean().default(false) }).strict();

export const ItrColumnMapping = z.object({
  sheet: z.string().min(1).max(120),
  headerRow: z.number().int().min(0).max(10000),
  date: z.number().int().min(0).max(199),
  valueDate: z.number().int().min(0).max(199).nullable(),
  narration: z.number().int().min(0).max(199),
  ref: z.number().int().min(0).max(199).nullable(),
  debit: z.number().int().min(0).max(199).nullable(),
  credit: z.number().int().min(0).max(199).nullable(),
  amount: z.number().int().min(0).max(199).nullable(),
  drCr: z.number().int().min(0).max(199).nullable(),
  balance: z.number().int().min(0).max(199).nullable(),
}).strict().refine((m) => m.amount !== null || m.debit !== null || m.credit !== null, 'Select an amount, debit or credit column.');
export type ItrColumnMapping = z.infer<typeof ItrColumnMapping>;

export const ItrStatementStatus = z.enum(['storing', 'uploaded', 'parsing', 'needs_password', 'needs_mapping', 'parsed', 'error']);
export const ItrMatchStatus = z.enum(['unmatched', 'suggested', 'auto_matched', 'confirmed', 'rejected', 'ignored']);

export interface ItrSourceAmount {
  amountPaise: number | null;
  foreignAmount: z.infer<typeof ItrForeignAmount> | null;
}

export interface ItrBillSourceAmounts {
  statement: { rowId: string; statementId: string; amountPaise: number; suggested: boolean }[];
  email: ItrSourceAmount | null;
  document: ItrSourceAmount | null;
}

export interface ItrBillDto {
  id: string;
  fy: string;
  filename: string;
  mimeType: string;
  documentSource: 'attachment' | 'email_body' | 'upload';
  origin: z.infer<typeof ItrBillOrigin>;
  uploadId?: string;
  transactionId?: string;
  pages?: { from: number; to: number };
  foundIn?: string;
  emailDate: string;
  subject: string;
  fromEmail: string;
  status: z.infer<typeof ItrBillStatus>;
  fields: ItrBillFields | null;
  sourceAmounts?: ItrBillSourceAmounts;
  evidence: { field: string; quote: string }[];
  validation: { passed: boolean; issues: { code: string; field?: string; message: string; severity?: string }[] } | null;
  duplicateOf: string | null;
  payment: { status: 'found' | 'suggested' | 'none'; txnIds: string[]; paidOn?: string; via?: string } | null;
  error: string | null;
  hasOriginal: boolean;
  updatedAt: string;
}

export interface ItrRunDto {
  id: string;
  fy: string;
  state: 'discovering' | 'running' | 'paused' | 'stopped' | 'completed' | 'failed';
  counters: { emailsScanned: number; candidates: number; processed: number; needsReview: number; needsPassword: number; failed: number };
  progress: { done: number; total: number; percent: number; etaSeconds: number | null };
  costUsd: number;
  startedAt: string;
  finishedAt: string | null;
  mailboxes?: ItrMailboxSearch[];
  error: string | null;
}

export type ItrSettingsDto = Omit<ItrSettingsInput, 'pdfPasswords'> & { pdfPasswordCount: number };

/**
 * Where finding bills for a statement is:
 * checking (against SMS / email payments) → matching (bills already found) → saved_mail (mail stored on the server)
 * → gmail (searching connected mailboxes) → reading_bills (the bills found are being read) → done | failed.
 */
export type ItrStatementPhase = 'checking' | 'matching' | 'saved_mail' | 'gmail' | 'reading_bills' | 'done' | 'failed';

export interface ItrStatementProgress {
  phase: ItrStatementPhase;
  /** Debit rows a bill is looked for. */
  rowsTotal: number;
  /** Debit rows the current search phase (saved_mail or gmail) has covered; rowsTotal once done. */
  rowsSearched: number;
  /** Debit rows linked to at least one bill. */
  rowsWithBills: number;
  /** Bills queued for this statement that still need to be read. */
  billsReading: number;
  billsFound: number;
  billsWithErrors: number;
  /** Rough remaining time for the current search phase. */
  estimatedSecondsRemaining?: number;
}

export interface ItrStatementDto {
  id: string;
  fy: string;
  source: 'upload' | 'email';
  billId?: string;
  filename: string;
  mimeType: string;
  size: number;
  status: z.infer<typeof ItrStatementStatus>;
  kind?: 'bank' | 'credit_card' | 'upi' | 'wallet' | 'unknown';
  institution?: string;
  accountMask?: string;
  periodFrom?: string;
  periodTo?: string;
  openingBalancePaise?: number;
  closingBalancePaise?: number;
  debitTotalPaise?: number;
  creditTotalPaise?: number;
  txnCount?: number;
  parseMethod?: 'xlsx_mapped' | 'csv_mapped' | 'pdf_text_ai' | 'pdf_vision_ai' | 'document_text_ai' | 'pdf_layout';
  pages?: number;
  columnMapping?: ItrColumnMapping;
  mappingPreview?: { sheet: string; sheets: string[]; rows: string[][] };
  verification?: ItrStatementVerification;
  missingSms?: ItrMissingStatementSms[];
  corroborationConflicts?: number;
  mailboxes?: ItrMailboxSearch[];
  emailSearchStatus?: 'queued' | 'searching' | 'reading' | 'complete' | 'failed';
  matchingPending?: boolean;
  matchingError?: string;
  reviewRevision?: number;
  gmailSearchRequested?: boolean;
  /** Why the last bill search failed, in plain words. */
  emailSearchError?: string;
  /** Live progress of finding bills for this statement. Only on GET /statements/:id. */
  progress?: ItrStatementProgress;
  checks?: { balanceReconciles: boolean | null; runningBalanceBreaks: number; ungroundedRows: number };
  costUsd: number;
  error?: string;
  hasOriginal: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ItrMatchDto {
  source: 'finance' | 'statement';
  transactionId: string;
  fy: string;
  status: z.infer<typeof ItrMatchStatus>;
  billIds: string[];
  rejectedBillIds: string[];
  score?: number;
  reasons: { code: string; detail: string; positive: boolean }[];
  candidates: { billId: string; score: number; reasons?: ItrMatchDto['reasons'] }[];
  updatedAt: string;
}

export interface ItrStatementRowDto {
  id: string;
  statementId: string;
  fy: string;
  rowIndex: number;
  date: string;
  valueDate?: string;
  narration: string;
  direction: 'debit' | 'credit';
  amountPaise: number;
  balancePaise?: number;
  foreignAmount?: z.infer<typeof ItrForeignAmount>;
  grounded: boolean;
  verification?: ItrRowVerification;
  kind: string;
  ref?: string;
  merchant?: string;
  cardLast4?: string;
  upiVpa?: string;
  page?: number;
  sheetRow?: number;
  createdAt: string;
  updatedAt: string;
  match?: ItrMatchDto | null;
}

export const ItrPackInclude = z.enum(['confirmed', 'high', 'all']);
export type ItrPackInclude = z.infer<typeof ItrPackInclude>;
export const ItrConfidenceBand = z.enum(['high', 'medium', 'low', 'not_found']);
export type ItrConfidenceBand = z.infer<typeof ItrConfidenceBand>;

export const ItrRowVerification = z.object({
  check1: z.enum(['pass', 'fail', 'n/a']),
  check2: z.enum(['agree', 'differs', 'missing_in_second']),
  corroboration: z.enum(['sms', 'email', 'manual', 'none', 'conflict']),
  acceptedChecks: z.array(z.enum(['check1', 'check2'])).optional(),
  secondRead: z.object({ date: z.iso.date(), direction: z.enum(['debit', 'credit']), amountPaise: z.number().int() }).optional(),
});
export type ItrRowVerification = z.infer<typeof ItrRowVerification>;
export type ItrStatementVerification = {
  status: 'verified' | 'needs_review';
  revision: string;
  check1: {
    result: 'pass' | 'fail' | 'n/a';
    printedDebitTotalPaise?: number;
    printedCreditTotalPaise?: number;
    printedTransactionCount?: number;
    issues: string[];
  };
  check2: {
    result: 'agree' | 'differs' | 'unavailable';
    method: 'layout' | 'alternate_mapping' | 'ai' | 'unavailable';
    differences: number;
    extraRows: (NonNullable<ItrRowVerification['secondRead']> & { id: string })[];
  };
  acceptedIssues: string[];
};

export const ItrAcceptVerification = z.object({
  revision: z.string().uuid(),
  rows: z.array(z.object({
    id: z.string().max(120).regex(/^[a-zA-Z0-9:-]+$/),
    checks: z.array(z.enum(['check1', 'check2'])).min(1).max(2),
  }).strict()).max(200).default([]),
  issues: z.array(z.string().max(100)).max(200).default([]),
}).strict().refine(value => value.rows.length + value.issues.length > 0, 'Choose at least one difference.');

export type ItrMailboxSearch =
  | { accountId: string; email: string; status: 'searched' }
  | { accountId: string; email: string; status: 'failed'; reason: 'reconnect' | 'unavailable' };
export type ItrMissingStatementSms = {
  transactionId: string; date: string; amountPaise: number; direction: 'debit' | 'credit';
  reference?: string;
};

export interface ItrReviewInvoice {
  id: string;
  vendor: string;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  amountPaise: number | null;
  filename: string;
  fileUrl: string | null;
  foundIn: string | null;
  score?: number;
  reasons: ItrMatchDto['reasons'];
}

export interface ItrStatementReview {
  statement: ItrStatementDto;
  rows: (ItrStatementRowDto & {
    bestInvoice: ItrReviewInvoice | null;
    linkedInvoices: ItrReviewInvoice[];
    otherCandidates: ItrReviewInvoice[];
    band: ItrConfidenceBand;
    reasons: ItrMatchDto['reasons'];
  })[];
  totals: Record<ItrConfidenceBand, number>;
  billsWithoutPayment: ItrReviewInvoice[];
  missingSms: ItrMissingStatementSms[];
}

export const ItrPrimaryMailboxInput = z.object({ accountId: z.string().uuid() }).strict();
export const ItrEmailSearchInput = z.object({ consent: z.literal(true) }).strict();
