import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { BrainerError, type Brainer } from '../brainer/index.js';
import { firstJsonObject, type AiCallRecorder } from '../finance/extraction.service.js';
import type { AiRate } from '../shared/ai-rate.js';

export const VERDICTS = ['same_payment', 'related', 'different'] as const;
export const PROOF_KINDS = ['tax_invoice', 'invoice', 'receipt', 'order_confirmation', 'payment_alert', 'other'] as const;

export type VerifyCandidate = {
  key: string;
  score: number;
  reasons: string[];
  from: string;
  subject: string;
  mailDate: string;
  daysAfterRow: number;
  text: string;
};
export type VerifyInput = {
  row: { date: string; narration: string; ref: string | null; amountRupees: string; cardLast4: string | null };
  candidates: VerifyCandidate[];
};

const answerSchema = z.object({
  candidates: z.array(z.object({
    key: z.string(),
    verdict: z.enum(VERDICTS),
    proofKind: z.enum(PROOF_KINDS),
    amountShown: z.number().nullable(),
    invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    invoiceNo: z.string().max(80).nullable(),
    gstin: z.string().max(20).nullable(),
    seller: z.string().max(120).nullable(),
    itrSection: z.string().max(20).nullable(),
    reason: z.string().max(300),
  })),
});
export type VerifyAnswer = z.infer<typeof answerSchema>['candidates'][number];

const JSON_SCHEMA = z.toJSONSchema(answerSchema) as Record<string, unknown>;
delete JSON_SCHEMA.$schema;

const PROMPT = [
  'You check whether emails are the bill (proof of purchase) for one card or bank statement charge.',
  'For every candidate (keep its "key"), answer:',
  '- verdict: "same_payment" only if the email is the invoice, receipt, order or alert for THIS charge (same amount, same merchant, date consistent);',
  '  "related" if it is from the same merchant or about the same purchase but not proof of this exact payment (a reminder, another month, a different amount);',
  '  "different" otherwise.',
  '- proofKind, amountShown (the total in rupees as printed in the email, null if none), invoiceDate (YYYY-MM-DD), invoiceNo, gstin, seller,',
  '  itrSection (80C, 80D, 80G, 80E, 80GG, 24b, 10(13A) or null) and a one-sentence reason.',
  'Statement descriptions abbreviate merchants and add payment gateways (RAZ*, PAYU*, EBZ*, CYBS, WWW): look through them.',
  'Several candidates can be "different"; at most one should normally be "same_payment". Never guess: prefer "related" when unsure.',
].join('\n');

export interface BillVerifier {
  verify(userId: string, subjectId: string, input: VerifyInput): Promise<VerifyAnswer[]>;
}

/** One Brainer call per statement row; logged in AI activity as "Match bill to statement". */
export class BrainerBillVerifier implements BillVerifier {
  constructor(
    private readonly brainer: Pick<Brainer, 'decisions'>,
    private readonly record?: AiCallRecorder,
    private readonly rate?: AiRate,
  ) {}

  async verify(userId: string, subjectId: string, input: VerifyInput): Promise<VerifyAnswer[]> {
    const request = {
      temperature: 0,
      messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: JSON.stringify(input) }],
      schema: { name: 'bill_verdicts', schema: JSON_SCHEMA as Record<string, never> },
    };
    const requestId = `bill-${randomUUID()}`;
    const started = Date.now();
    const base = {
      userId, requestId, kind: 'itr_tiebreak' as const, subjectType: 'itr_match' as const, subjectId,
      capability: 'decisions' as const, tier: 'medium' as const, input: request as Record<string, unknown>,
    };
    let res;
    try {
      await this.rate?.take('itr');
      res = await this.brainer.decisions.medium({ requestId, input: request as never });
    } catch (e) {
      await this.record?.({
        ...base, status: 'error', errorCode: e instanceof BrainerError ? e.code : 'ERROR', errorMessage: e instanceof Error ? e.message.slice(0, 500) : String(e),
        model: null, provider: null, inputTokens: null, outputTokens: null, costUsd: null, latencyMs: Date.now() - started, output: null,
      }).catch(() => undefined);
      throw e;
    }
    const output = res.output as { text: string | null; decision?: unknown; finishReason?: string | null };
    const parsed = answerSchema.safeParse(output.decision ?? firstJsonObject(output.text));
    const parseError = parsed.success ? null : `Invalid verdicts: ${parsed.error.issues.slice(0, 2).map((i) => i.message).join('; ')}`;
    await this.record?.({
      ...base, status: parseError ? 'error' : 'success', errorCode: parseError ? 'INVALID_OUTPUT' : null, errorMessage: parseError,
      model: res.model ?? null, provider: res.provider ?? null, inputTokens: res.usage.inputTokens ?? null, outputTokens: res.usage.outputTokens ?? null,
      costUsd: res.usage.reportedUsd ?? null, latencyMs: Date.now() - started,
      output: { text: output.text, decision: output.decision ?? null, finishReason: output.finishReason ?? null },
    }).catch(() => undefined);
    if (!parsed.success) throw new Error(parseError!);
    return parsed.data.candidates;
  }
}
