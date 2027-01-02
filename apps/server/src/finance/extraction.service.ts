import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PaymentChannel, TransactionDirection } from '@finobix/contracts';
import { BrainerError, type Brainer } from '../brainer/index.js';
import { AiPausedError } from '../shared/ai-credits.js';
import type { AiRate } from '../shared/ai-rate.js';
import { FreeAiIncompleteError, withDecisionForm, type DecisionForm } from '../shared/free-ai.js';
import { currencyQuestion, quoted, quotedAmount, quotedDate, textQuestion } from '../shared/quoted-text.js';
import type { AiCallDoc, AiCallKind, ForeignAmount } from './models.js';
import { AiSettingsService, DEFAULT_CATEGORIES, DEFAULT_PROMPTS, type AiCategory, type AiSettings } from './ai-settings.service.js';

/**
 * AI extraction through the shared Brainer module. Every model call goes
 * through Brainer (routing, budgets, capture); nothing calls a provider directly.
 *
 * Inputs (SMS, emails, pasted text, images) are untrusted user content: they go
 * in the user message only, and the output is forced into a strict schema.
 */

/** Free text from the model, clipped: a long name is not a reason to throw the answer away. */
const text = (max: number) => z.string().transform((v) => v.trim().slice(0, max));

export const Extracted = z.object({
  isTransaction: z.boolean(),
  direction: TransactionDirection,
  /** In `currency`'s main unit, e.g. 349.5 */
  amount: z.number().nonnegative().max(1e10),
  /** ISO 4217 code of `amount`. Foreign amounts are stored in their own currency; nothing is converted. */
  currency: z
    .string()
    .max(10)
    .transform((v) => v.trim().toUpperCase())
    .transform((v) => (['₹', 'RS', 'RS.'].includes(v) ? 'INR' : v)),
  /** YYYY-MM-DD or null if not visible. Models often copy the date as the message writes it ("23-12-2026"). */
  occurredOn: z.string().nullable().transform(quotedDate),
  merchant: text(120).nullable(),
  /** Checked against the enabled categories after parsing; unknown ids become "uncategorized". */
  categoryId: z.string().max(40),
  // "XX1234" and "ending 1234" are answers too.
  accountLast4: z.string().nullable().transform((v) => /(\d{3,4})\D*$/.exec(v ?? '')?.[1] ?? null),
  institution: text(60).nullable(),
  channel: PaymentChannel,
});
export type Extracted = z.infer<typeof Extracted>;

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({ type: [type, 'null'], ...extra });

/** JSON Schema given to the model; mirrors `Extracted`. Fixed in code: admins edit only the prompt wording. */
const extractionSchema = (categoryIds: string[]) => ({
  type: 'object',
  additionalProperties: false,
  required: ['isTransaction', 'direction', 'amount', 'currency', 'occurredOn', 'merchant', 'categoryId', 'accountLast4', 'institution', 'channel'],
  properties: {
    isTransaction: { type: 'boolean', description: 'true only for a completed payment, purchase, bill payment, refund or money received' },
    direction: { type: 'string', enum: TransactionDirection.options, description: 'debit = money spent/paid, credit = money received/refunded' },
    amount: { type: 'number', description: 'Final total amount paid or received, exactly as shown, in `currency`. Never convert. 0 if not a transaction.' },
    currency: { type: 'string', description: 'ISO 4217 code of the amount as shown, e.g. INR for ₹ or Rs, USD for $. If both rupees and a foreign amount are shown, use the rupee amount and INR. INR if no currency is shown.' },
    occurredOn: nullable('string', { description: 'Transaction date as YYYY-MM-DD, null if not shown' }),
    merchant: nullable('string', { description: 'Merchant, biller or person paid / received from' }),
    categoryId: { type: 'string', enum: categoryIds },
    accountLast4: nullable('string', { description: 'Last 4 digits of the card or account if shown' }),
    institution: nullable('string', { description: 'Bank or card issuer name if shown' }),
    channel: { type: 'string', enum: PaymentChannel.options },
  },
});

const categorySchema = (categoryIds: string[]) => ({
  type: 'object',
  additionalProperties: false,
  required: ['categoryId'],
  properties: { categoryId: { type: 'string', enum: categoryIds } },
});

const labels = (categories: AiCategory[]) => Object.fromEntries(categories.map((c) => [c.id, c.description ? `${c.label}: ${c.description}` : c.label]));

/** Reading one payment as questions, for free models that only answer questions. */
export function extractionForm(rules: string, content: string, note: string | undefined, categories: AiCategory[]): DecisionForm {
  return {
    state: { rules, content, ...(note ? { userNote: note } : {}) },
    questions: {
      isTransaction: { type: 'noul', instructions: 'Is this a completed payment, purchase, bill payment, refund or money received? OTPs, offers, reminders, and failed or pending payments are not.' },
      direction: { type: 'choice', instructions: 'Which way did the money move?', criteria: { debit: 'The user paid or was charged', credit: 'The user received money or a refund' } },
      amount: textQuestion('The final total paid or received, with its currency sign. Not a balance, limit, subtotal or tax.'),
      currency: currencyQuestion,
      occurredOn: textQuestion('The date of the transaction, with the year.'),
      merchant: textQuestion('The merchant, biller or person paid or received from.'),
      categoryId: { type: 'choice', instructions: 'Spending category.', criteria: labels(categories) },
      accountLast4: textQuestion("Last 4 digits of the user's card or account."),
      institution: textQuestion("The user's bank or card issuer."),
      channel: { type: 'choice', instructions: 'How the payment was made.', criteria: Object.fromEntries(PaymentChannel.options.map((c) => [c, c.replace(/_/g, ' ')])) },
    },
    toOutput: (answers) => {
      const value = (name: string, max?: number) => quoted(answers, name, `${content}\n${note ?? ''}`, max);
      const yes = answers.isTransaction?.noul;
      const isTransaction = typeof yes === 'number' ? yes >= 0.5 : null;
      return {
        isTransaction, direction: answers.direction?.choice,
        // A payment with no amount found is not an answer: it must not pass as "no transaction".
        amount: quotedAmount(value('amount'), answers.currency?.choice) ?? (isTransaction ? null : 0),
        currency: answers.currency?.choice, occurredOn: quotedDate(value('occurredOn')), merchant: value('merchant'), categoryId: answers.categoryId?.choice,
        accountLast4: /(\d{3,4})\D*$/.exec(value('accountLast4') ?? '')?.[1] ?? null,
        institution: value('institution', 60), channel: answers.channel?.choice,
      };
    },
  };
}

const DEFAULT_SETTINGS: AiSettings = { version: 0, prompts: DEFAULT_PROMPTS, categories: DEFAULT_CATEGORIES, aiCategorization: false, aiMode: 'paid', updatedAt: null, updatedBy: null };

/** Who an AI call is for and what it is about; used for the per-user AI activity log. */
export interface AiContext {
  userId: string;
  kind: AiCallKind;
  subjectType: AiCallDoc['subjectType'];
  subjectId: string;
}

/** Stores one AI call in the user's AI activity log. */
export type AiCallRecorder = (call: Omit<AiCallDoc, '_id' | 'createdAt'>) => Promise<void>;

export interface Extractor {
  fromText(text: string, hint?: string, ctx?: AiContext): Promise<Extracted>;
  fromImage(image: Buffer, contentType: string, hint?: string, ctx?: AiContext): Promise<Extracted>;
  categorize(
    input: { counterparty: string | null; channel: string; direction: string; amountPaise: number; text: string | null },
    ctx?: AiContext,
  ): Promise<string>;
}

/** The amount in its own currency, or null for rupees. Throws if the code isn't a currency. */
export function foreignAmount(e: Pick<Extracted, 'currency' | 'amount'>): ForeignAmount | null {
  if (e.currency === 'INR') return null;
  const decimals = new Intl.NumberFormat('en', { style: 'currency', currency: e.currency }).resolvedOptions().maximumFractionDigits ?? 2;
  return { currency: e.currency, amountMinor: Math.round(e.amount * 10 ** decimals), decimals };
}

/** Why an extracted transaction can't be stored, or null: an unreadable currency must never be saved as rupees. */
export function currencyProblem(e: Extracted): string | null {
  try {
    foreignAmount(e);
    return null;
  } catch {
    return `Unknown currency (${e.currency || 'none'} ${e.amount}); not saved.`;
  }
}

/** True when the failure is temporary (no route configured yet, budget, rate limit) and worth retrying later. */
export function isRetryable(error: unknown): boolean {
  if (error instanceof BrainerError) {
    return error.retryable || ['NO_ROUTE', 'RATE_LIMIT', 'BUDGET', 'BUSY', 'CIRCUIT_OPEN', 'TIMEOUT', 'PROVIDER'].includes(error.code);
  }
  return error instanceof FreeAiIncompleteError;
}

export function firstJsonObject(text: string | null): unknown {
  if (!text) return undefined;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/** A category the model invented or that was disabled meanwhile becomes "uncategorized". */
function known(e: Extracted, ids: string[]): Extracted {
  return ids.includes(e.categoryId) ? e : { ...e, categoryId: 'uncategorized' };
}

/** Copy of the messages safe to store: image data URLs become a short placeholder. */
export function redactImages(input: unknown): unknown {
  return JSON.parse(
    JSON.stringify(input, (_k, v) =>
      typeof v === 'string' && v.startsWith('data:') && v.includes(';base64,')
        ? `[image ${v.slice(5, v.indexOf(';'))}, ${Math.round((v.length * 3) / 4 / 1024)} KB, not stored]`
        : v,
    ),
  );
}

export class BrainerExtractor implements Extractor {
  constructor(
    private readonly brainer: Brainer,
    private readonly record?: AiCallRecorder,
    private readonly settings?: AiSettingsService,
    private readonly rate?: AiRate,
  ) {}

  /** Current prompts and enabled categories (admin-editable), or the built-in defaults. */
  private async current(): Promise<{ prompts: AiSettings['prompts']; categories: AiCategory[]; ids: string[] }> {
    const s = this.settings ? await this.settings.get() : DEFAULT_SETTINGS;
    const categories = s.categories.filter((c) => c.enabled);
    return { prompts: s.prompts, categories, ids: categories.map((c) => c.id) };
  }

  /** Runs one Brainer call and records it (success or failure) when a context is given. */
  private async run<T>(
    ctx: AiContext | undefined,
    capability: 'decisions' | 'vision',
    prefix: string,
    input: Record<string, unknown>,
    parse: (output: { text: string | null; decision?: unknown }) => T,
    form?: DecisionForm,
  ): Promise<T> {
    const requestId = `${prefix}-${randomUUID()}`;
    const started = Date.now();
    const base = ctx && {
      userId: ctx.userId,
      requestId,
      kind: ctx.kind,
      subjectType: ctx.subjectType,
      subjectId: ctx.subjectId,
      capability,
      tier: 'low' as const,
      input: redactImages(input),
    };
    let res;
    try {
      await this.rate?.take('finance');
      res =
        capability === 'vision'
          ? await this.brainer.vision.low({ requestId, input: input as never })
          : await this.brainer.decisions.low(form ? withDecisionForm({ requestId, input: input as never }, form) : { requestId, input: input as never });
    } catch (e) {
      if (base && this.record && !(e instanceof AiPausedError && !e.sent)) {
        await this.record({
          ...base,
          status: 'error',
          errorCode: e instanceof BrainerError ? e.code : 'ERROR',
          errorMessage: e instanceof Error ? e.message.slice(0, 500) : String(e),
          model: null,
          provider: null,
          inputTokens: null,
          outputTokens: null,
          costUsd: null,
          latencyMs: Date.now() - started,
          output: null,
        }).catch(() => undefined);
      }
      throw e;
    }
    const output = res.output as { text: string | null; decision?: unknown; finishReason?: string };
    let parsed: T;
    let parseError: string | null = null;
    try {
      parsed = parse(output);
    } catch (e) {
      parseError = e instanceof Error ? e.message.slice(0, 500) : String(e);
      throw e;
    } finally {
      if (base && this.record) {
        await this.record({
          ...base,
          status: parseError ? 'error' : 'success',
          errorCode: parseError ? 'INVALID_OUTPUT' : null,
          errorMessage: parseError,
          model: res.model ?? null,
          provider: res.provider ?? null,
          inputTokens: res.usage.inputTokens ?? null,
          outputTokens: res.usage.outputTokens ?? null,
          costUsd: res.usage.reportedUsd ?? null,
          latencyMs: Date.now() - started,
          output: { text: output.text, decision: output.decision ?? null, finishReason: output.finishReason ?? null },
        }).catch(() => undefined);
      }
    }
    return parsed;
  }

  async fromText(text: string, hint?: string, ctx?: AiContext): Promise<Extracted> {
    const cfg = await this.current();
    const rules = AiSettingsService.render(cfg.prompts.extraction, cfg.categories);
    const content = text.slice(0, 8000);
    return this.run(
      ctx,
      'decisions',
      'fx-text',
      {
        temperature: 0,
        messages: [
          { role: 'system', content: rules },
          { role: 'user', content: `${hint ? `User note: ${hint}\n` : ''}Content:\n"""\n${content}\n"""` },
        ],
        schema: { name: 'transaction', schema: extractionSchema(cfg.ids) as unknown as Record<string, never> },
      },
      (o) => known(Extracted.parse(o.decision), cfg.ids),
      extractionForm(rules, content, hint, cfg.categories),
    );
  }

  async fromImage(image: Buffer, contentType: string, hint?: string, ctx?: AiContext): Promise<Extracted> {
    const cfg = await this.current();
    return this.run(
      ctx,
      'vision',
      'fx-image',
      {
        temperature: 0,
        messages: [
          {
            role: 'system',
            content: `${AiSettingsService.render(cfg.prompts.extraction, cfg.categories)} Reply with only a JSON object matching this JSON Schema: ${JSON.stringify(extractionSchema(cfg.ids))}`,
          },
          {
            role: 'user',
            content: [
              { type: 'text', text: hint ? `User note: ${hint}` : 'Extract the transaction from this image.' },
              { type: 'image_url', image_url: { url: `data:${contentType};base64,${image.toString('base64')}`, detail: 'high' } },
            ],
          },
        ],
      },
      (o) => known(Extracted.parse(firstJsonObject(o.text)), cfg.ids),
    );
  }

  async categorize(input: Parameters<Extractor['categorize']>[0], ctx?: AiContext): Promise<string> {
    const cfg = await this.current();
    const rules = AiSettingsService.render(cfg.prompts.categorize, cfg.categories);
    const payment = {
      direction: input.direction,
      amountRupees: input.amountPaise / 100,
      channel: input.channel,
      counterparty: input.counterparty,
      message: input.text?.slice(0, 600) ?? null,
    };
    return this.run(
      ctx,
      'decisions',
      'fx-cat',
      {
        temperature: 0,
        messages: [
          { role: 'system', content: rules },
          { role: 'user', content: JSON.stringify(payment) },
        ],
        schema: { name: 'category', schema: categorySchema(cfg.ids) as unknown as Record<string, never> },
      },
      (o) => {
        const id = z.object({ categoryId: z.string() }).parse(o.decision).categoryId;
        return cfg.ids.includes(id) ? id : 'uncategorized';
      },
      {
        state: { rules, payment },
        questions: { categoryId: { type: 'choice', instructions: 'Spending category of the payment.', criteria: labels(cfg.categories) } },
        toOutput: (answers) => ({ categoryId: answers.categoryId?.choice }),
      },
    );
  }
}
