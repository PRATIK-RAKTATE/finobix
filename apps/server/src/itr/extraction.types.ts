import { ItrDocumentType, ItrSection as Section } from '@finobix/contracts';
import { z } from 'zod';
import type { Bill, Settings } from './models.js';

export const ITR_SECTIONS = Section.options;
export const EXPENSE_DOCUMENT_TYPES = ItrDocumentType.options;
export type ItrSection = z.infer<typeof Section>;
export type ExpenseDocumentType = z.infer<typeof ItrDocumentType>;
export type ExpenseSettings = Pick<Settings, 'senderDomains' | 'sectionRules'>;
export type EmailExpense = Bill;
export type TextExtractionMethod = 'pdf_text' | 'pdf_vision' | 'image_vision' | 'docx' | 'html' | 'plain';

export const expenseExtractionSchema = z.object({
  documentType: z.enum(EXPENSE_DOCUMENT_TYPES),
  title: z.string(),
  description: z.string(),
  purpose: z.string(),
  vendorName: z.string(),
  vendorGstin: z.string().nullable(),
  invoiceNumber: z.string().nullable(),
  invoiceDate: z.string().nullable(), // ISO yyyy-mm-dd
  currency: z.string(),               // ISO 4217, e.g. INR, USD
  subtotal: z.number().nullable(),
  cgst: z.number().nullable(),
  sgst: z.number().nullable(),
  igst: z.number().nullable(),
  taxTotal: z.number().nullable(),
  total: z.number().nullable(),
  paymentMethod: z.string().nullable(),
  lineItems: z.array(z.object({ description: z.string(), amount: z.number() }).strict()),
  itrSection: z.enum(ITR_SECTIONS),
  /** field name → exact quote from the source text supporting it */
  evidence: z.array(z.object({ field: z.string(), quote: z.string() }).strict()),
  confidence: z.number().min(0).max(1),
}).strict();
export type ExpenseExtraction = z.infer<typeof expenseExtractionSchema>;

export type ValidationIssueCode =
  | 'total_not_grounded' | 'invoice_number_not_grounded' | 'date_not_grounded'
  | 'arithmetic_mismatch' | 'line_items_mismatch' | 'date_outside_fy' | 'missing_total' | 'missing_date'
  | 'vision_review' | 'invalid_gstin' | 'foreign_currency' | 'low_confidence';

/** blocking → needs_review; advisory → shown to the reviewer but the item still passes. Missing severity = blocking. */
export type ValidationSeverity = 'blocking' | 'advisory';
export type ValidationIssue = { code: ValidationIssueCode; field?: string; message: string; severity?: ValidationSeverity };

export type ValidationResult = {
  passed: boolean;            // true (no blocking issues) → status 'extracted', false → 'needs_review'
  issues: ValidationIssue[];
};

export type ModelUsage = {
  tier: 'primary' | 'escalation' | 'vision';
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  usd?: number;
};

export type DocumentTextResult =
  | {
      ok: true;
      method: TextExtractionMethod;
      text: string;                  // full extracted text ('' when only images)
      pages: number;
      pageTexts?: string[];
      /** data:image/png;base64,... page images for vision when the PDF/image has no text layer (max 3) */
      images: string[];
    }
  | { ok: false; reason: 'needs_password' | 'unsupported' | 'empty' | 'error'; message: string };


export type ValidateExpenseFn = (
  extraction: ExpenseExtraction, sourceText: string, fy: string, context?: { emailDate?: number },
) => ValidationResult;

export function fyRange(fy: string): { start: number; end: number } {
  const match = /^(\d{4})-(\d{2})$/.exec(fy);
  if (!match) throw new Error(`Invalid financial year "${fy}" (expected e.g. 2025-26)`);
  const startYear = Number(match[1]);
  if ((startYear + 1) % 100 !== Number(match[2])) throw new Error(`Invalid financial year "${fy}"`);
  return { start: Date.UTC(startYear, 3, 1) - 330 * 60_000, end: Date.UTC(startYear + 1, 3, 1) - 330 * 60_000 }; // IST midnight
}

export function fyOf(epochMs: number): string {
  const ist = new Date(epochMs + 330 * 60_000);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
