import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { BrainerError, type Brainer } from '../brainer/index.js';
import { firstJsonObject, type AiCallRecorder } from '../finance/extraction.service.js';
import { AiPausedError } from '../shared/ai-credits.js';
import type { AiRate } from '../shared/ai-rate.js';
import { withDecisionForm, type DecisionForm } from '../shared/free-ai.js';
import { quoted, quotedAmount, quotedDate, textQuestion } from '../shared/quoted-text.js';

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
  row: { date: string; narration: string; ref: string | null; amountRupees: string; foreignAmount?: string | null; cardLast4: string | null };
  candidates: VerifyCandidate[];
  /** Final round: every candidate already looked like this payment; mark exactly one (or none) as same_payment. */
  finalRound?: boolean;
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
  '- proofKind, amountShown (the total as printed in the email, in its own currency, null if none), invoiceDate (YYYY-MM-DD), invoiceNo, gstin, seller,',
  '  itrSection (80C, 80D, 80G, 80E, 80GG, 24b, 10(13A) or null) and a one-sentence reason.',
  'When the charge has a foreignAmount, an invoice for exactly that foreign amount is the same amount.',
  'Statement descriptions abbreviate merchants and add payment gateways (RAZ*, PAYU*, EBZ*, CYBS, WWW): look through them.',
  'Several candidates can be "different"; at most one should normally be "same_payment". Never guess: prefer "related" when unsure.',
].join('\n');

const FINAL_ROUND = 'FINAL ROUND: each of these emails already looked like the proof for this charge in an earlier check. '
  + 'Compare them with each other and mark exactly ONE as "same_payment" (the best proof: a tax invoice or receipt beats an order mail or alert; '
  + 'the exact amount and the closest date win), or none if none is really this payment. Mark the rest "related" or "different".';

const SECTIONS = ['80C', '80D', '80G', '80E', '80GG', '24b', '10(13A)'];

/** The bill check as questions per candidate, for free models that only answer questions. */
export function verifyForm(input: VerifyInput): DecisionForm {
  const verdicts = {
    same_payment: 'The invoice, receipt, order or alert for THIS charge: same amount, same merchant, consistent date',
    related: 'Same merchant or purchase, but not proof of this exact payment',
    different: 'Anything else',
  };
  const kinds = Object.fromEntries(PROOF_KINDS.map((k) => [k, k.replace(/_/g, ' ')]));
  const sections = Object.fromEntries([['none', 'No income-tax section'], ...SECTIONS.map((s) => [s, `Section ${s}`])]);
  return {
    state: { rules: input.finalRound ? `${PROMPT}\n${FINAL_ROUND}` : PROMPT, charge: input.row, candidates: input.candidates },
    questions: Object.fromEntries(input.candidates.flatMap(({ key }, n) => {
      const mail = `the candidate with key "${key}"`;
      return [
        [`c${n}_verdict`, { type: 'choice', instructions: `Is ${mail} the bill for the charge? Prefer "related" when unsure.`, criteria: verdicts }],
        [`c${n}_kind`, { type: 'choice', instructions: `What kind of document is ${mail}?`, criteria: kinds }],
        [`c${n}_section`, { type: 'choice', instructions: `Indian income-tax section ${mail} may support.`, criteria: sections }],
        [`c${n}_amount`, textQuestion(`The total printed in ${mail}, in its own currency.`)],
        [`c${n}_date`, textQuestion(`The invoice or payment date printed in ${mail}, with the year.`)],
        [`c${n}_invoice`, textQuestion(`The invoice, bill or order number printed in ${mail}.`)],
        [`c${n}_gstin`, textQuestion(`The seller's GSTIN printed in ${mail}.`)],
        [`c${n}_seller`, textQuestion(`The seller or merchant name in ${mail}.`)],
      ];
    })),
    toOutput: (answers) => ({
      candidates: input.candidates.map(({ key, from, subject, mailDate, text }, n) => {
        // Only this candidate's own text: a value quoted from another mail is dropped.
        const value = (name: string, max?: number) => quoted(answers, `c${n}_${name}`, `${from}\n${subject}\n${mailDate}\n${text}`, max);
        const section = answers[`c${n}_section`]?.choice;
        return {
          key, verdict: answers[`c${n}_verdict`]?.choice, proofKind: answers[`c${n}_kind`]?.choice,
          amountShown: quotedAmount(value('amount')), invoiceDate: quotedDate(value('date')), invoiceNo: value('invoice', 80), gstin: value('gstin', 20), seller: value('seller'),
          itrSection: section === 'none' ? null : section, reason: 'Checked by a free AI model, which gives no reason.',
        };
      }),
    }),
  };
}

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
      messages: [
        { role: 'system', content: input.finalRound ? `${PROMPT}\n${FINAL_ROUND}` : PROMPT },
        { role: 'user', content: JSON.stringify({ row: input.row, candidates: input.candidates }) },
      ],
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
      // Ahead of mail processing: bill checks are few, and the user is waiting on them.
      await this.rate?.take('finance');
      res = await this.brainer.decisions.medium(withDecisionForm({ requestId, input: request as never }, verifyForm(input)));
    } catch (e) {
      if (e instanceof AiPausedError && !e.sent) throw e;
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
