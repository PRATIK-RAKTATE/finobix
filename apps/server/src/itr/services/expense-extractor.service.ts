import type { ItrAi } from './ai.service.js';
import { randomUUID } from 'node:crypto';
import { BrainerError, type Usage } from '../../brainer/index.js';
import {
  expenseExtractionSchema,
  type DocumentTextResult,
  type EmailExpense,
  type ExpenseExtraction,
  type ExpenseSettings,
  type ItrSection,
  type ModelUsage,
  type ValidationResult,
} from '../extraction.types.js';
import {
  EXPENSE_EXTRACTION_JSON_SCHEMA,
  EXPENSE_SCHEMA_NAME,
  buildEscalationMessages,
  buildExpenseExtractionMessages,
  buildExpenseVisionMessages,
} from '../prompts/expense.js';
import { normalizeGstin, normalizeIsoDate, shouldEscalate, validateExpense } from './expense-validation.js';

export const EXTRACTION_MAX_TOKENS = 2000;

export type ExtractInput = {
  expense: EmailExpense;
  document: OkDocument;
  settings: ExpenseSettings;
  signal: AbortSignal;
  forceEscalation?: boolean;
};
type ExtractOutput = { extraction: ExpenseExtraction; validation: ValidationResult; usage: ModelUsage[] };
type OkDocument = Extract<DocumentTextResult, { ok: true }>;

export class ExtractionParseError extends Error {
  constructor(message = 'Model returned an invalid extraction') {
    super(message);
    this.name = 'ExtractionParseError';
  }
}

export function parseJsonLoose(raw: string | null | undefined): unknown {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start < 0 || end <= start) return undefined;
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }
}

const CURRENCY_ALIASES: Record<string, string> = { '₹': 'INR', RS: 'INR', 'RS.': 'INR', RUPEE: 'INR', RUPEES: 'INR', $: 'USD', 'US$': 'USD', '€': 'EUR', '£': 'GBP' };

function nullableTrim(value: string | null) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Tidy model output without changing meaning (trims, ISO date, currency code, title length). */
export function normalizeExtraction(extraction: ExpenseExtraction): ExpenseExtraction {
  const currency = extraction.currency.trim().toUpperCase();
  const title = extraction.title.trim();
  const gstin = nullableTrim(extraction.vendorGstin);
  return {
    ...extraction,
    title: title.length > 80 ? `${title.slice(0, 79).trimEnd()}…` : title,
    description: extraction.description.trim(),
    purpose: extraction.purpose.trim(),
    vendorName: extraction.vendorName.trim(),
    vendorGstin: gstin ? normalizeGstin(gstin) : null,
    invoiceNumber: nullableTrim(extraction.invoiceNumber),
    invoiceDate: normalizeIsoDate(extraction.invoiceDate) ?? nullableTrim(extraction.invoiceDate),
    currency: CURRENCY_ALIASES[currency] ?? (currency || 'INR'),
    paymentMethod: nullableTrim(extraction.paymentMethod),
  };
}

export function parseExtraction(decision: unknown, text?: string | null): ExpenseExtraction | undefined {
  for (const candidate of [decision, parseJsonLoose(text)]) {
    if (candidate === undefined || candidate === null) continue;
    const parsed = expenseExtractionSchema.safeParse(candidate);
    if (parsed.success) return normalizeExtraction(parsed.data);
  }
  return undefined;
}

/** First matching rule wins: sender domain (exact or subdomain) or vendor-name substring. */
export function applySectionRules(
  extraction: ExpenseExtraction,
  fromEmail: string,
  rules: ExpenseSettings['sectionRules']
): ExpenseExtraction {
  const domain = fromEmail.toLowerCase().split('@').pop() ?? '';
  const vendor = extraction.vendorName.toLowerCase();
  for (const rule of rules) {
    const match = rule.match.trim().toLowerCase();
    if (!match) continue;
    if (domain === match || domain.endsWith(`.${match}`) || vendor.includes(match)) {
      return { ...extraction, itrSection: rule.section as ItrSection };
    }
  }
  return extraction;
}

export function usageEntry(tier: ModelUsage['tier'], model: string | undefined, usage: Usage | undefined): ModelUsage {
  return {
    tier,
    ...(model && { model }),
    ...(usage?.inputTokens !== undefined && { inputTokens: usage.inputTokens }),
    ...(usage?.outputTokens !== undefined && { outputTokens: usage.outputTokens }),
    ...((usage?.reportedUsd ?? usage?.estimatedUsd) !== undefined && { usd: usage?.reportedUsd ?? usage?.estimatedUsd }),
  };
}

function isVisionDocument(document: OkDocument) {
  return (document.method === 'pdf_vision' || document.method === 'image_vision') && document.images.length > 0;
}

type Attempt = { extraction: ExpenseExtraction; validation: ValidationResult };

export class ExpenseExtractor {
  constructor(private readonly brainer: ItrAi) {}

  async extract(input: ExtractInput): Promise<ExtractOutput> {
    const { expense, document, settings } = input;
    if (isVisionDocument(document)) return this.finish(expense, settings, await this.extractVision(input), false);
    if (!document.text.trim()) throw new ExtractionParseError('Document has no text or images to extract from');
    return this.extractText(input);
  }

  private finish(
    expense: EmailExpense,
    settings: ExpenseSettings,
    result: Attempt & { usage: ModelUsage[] },
    _escalated: boolean
  ): ExtractOutput {
    const extraction = applySectionRules(result.extraction, expense.fromEmail, settings.sectionRules);
    return {
      extraction,
      validation: result.validation,
      usage: result.usage,
    };
  }

  private async extractText(input: ExtractInput): Promise<ExtractOutput> {
    const { expense, document, settings, signal } = input;
    const usage: ModelUsage[] = [];
    let primary: Attempt | undefined;

    const res = await this.brainer.decisions.medium({
      requestId: randomUUID(),
      signal,
      input: {
        messages: buildExpenseExtractionMessages({ expense, text: document.text, settings }),
        schema: { name: EXPENSE_SCHEMA_NAME, schema: EXPENSE_EXTRACTION_JSON_SCHEMA as Record<string, never> },
        max_tokens: EXTRACTION_MAX_TOKENS,
      },
    });
    usage.push(usageEntry('primary', res.model, res.usage));
    const parsed = parseExtraction(res.output.decision, res.output.text);
    if (parsed) primary = { extraction: parsed, validation: validateExpense(parsed, document.text, expense.fy, { emailDate: expense.emailDate }) };

    if (primary && !input.forceEscalation && !shouldEscalate(primary.extraction, primary.validation.issues)) {
      return this.finish(expense, settings, { ...primary, usage }, false);
    }

    let escalation: Attempt | undefined;
    let escalated = false;
    try {
      const high = await this.brainer.text.high({
        requestId: randomUUID(),
        signal,
        input: {
          messages: buildEscalationMessages({
            expense, text: document.text, settings,
            previous: primary?.extraction, issues: primary?.validation.issues,
          }),
          max_tokens: EXTRACTION_MAX_TOKENS,
        },
      });
      escalated = true;
      usage.push(usageEntry('escalation', high.model, high.usage));
      const parsedHigh = parseExtraction(undefined, high.output.text);
      if (parsedHigh) escalation = { extraction: parsedHigh, validation: validateExpense(parsedHigh, document.text, expense.fy, { emailDate: expense.emailDate }) };
    } catch (error) {
      // The retry is optional: without a route, or when it would exceed the budget / is throttled, keep the primary result.
      const optional = error instanceof BrainerError && ['NO_ROUTE', 'BUDGET', 'RATE_LIMIT', 'BUSY'].includes(error.code);
      if (!optional || !primary) {
        if (error instanceof BrainerError && error.code === 'NO_ROUTE') {
          throw new ExtractionParseError('Model returned an invalid extraction and no text.high route is configured');
        }
        throw error;
      }
    }

    const best = !escalation ? primary
      : !primary ? escalation
        : escalation.validation.issues.length <= primary.validation.issues.length ? escalation : primary;
    if (!best) throw new ExtractionParseError();
    return this.finish(expense, settings, { ...best, usage }, escalated);
  }

  /**
   * Scanned PDFs and images. There is no text layer to ground against, so validation uses the model's own
   * evidence quotes (plus any partial text) as the source: grounding then checks that the reported values
   * match what the model says it read, rather than flagging every scan as ungrounded.
   */
  private async extractVision(input: ExtractInput): Promise<Attempt & { usage: ModelUsage[] }> {
    const { expense, document, settings, signal } = input;
    const res = await this.brainer.vision.medium({
      requestId: randomUUID(),
      signal,
      input: {
        messages: buildExpenseVisionMessages({ expense, images: document.images, settings }),
        max_tokens: EXTRACTION_MAX_TOKENS,
      },
    });
    const usage = [usageEntry('vision', res.model, res.usage)];
    const extraction = parseExtraction(undefined, res.output.text);
    if (!extraction) throw new ExtractionParseError('Vision model returned an invalid extraction');
    const validation = validateExpense(extraction, document.text, expense.fy, { emailDate: expense.emailDate });
    validation.passed = false;
    validation.issues.push({ code: 'vision_review', message: 'Review fields against the original image.', severity: 'blocking' });
    return { extraction, validation, usage };
  }
}
