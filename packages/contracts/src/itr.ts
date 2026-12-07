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

export interface ItrBillDto {
  id: string;
  fy: string;
  filename: string;
  mimeType: string;
  documentSource: 'attachment' | 'email_body';
  emailDate: string;
  subject: string;
  fromEmail: string;
  status: z.infer<typeof ItrBillStatus>;
  fields: ItrBillFields | null;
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
  error: string | null;
}

export type ItrSettingsDto = Omit<ItrSettingsInput, 'pdfPasswords'> & { pdfPasswordCount: number };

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
  parseMethod?: 'xlsx_mapped' | 'csv_mapped' | 'pdf_text_ai' | 'pdf_vision_ai';
  pages?: number;
  columnMapping?: ItrColumnMapping;
  mappingPreview?: { sheet: string; sheets: string[]; rows: string[][] };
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
  candidates: { billId: string; score: number }[];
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
