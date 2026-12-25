import { randomUUID } from 'node:crypto';
import { BrainerError, type Brainer } from '../brainer/index.js';
import { firstJsonObject, redactImages, type AiCallRecorder } from '../finance/extraction.service.js';
import { AiPausedError } from '../shared/ai-credits.js';
import type { AiRate } from '../shared/ai-rate.js';
import { CHUNK_JSON_SCHEMA, READ_PROMPT, chunkReadSchema, type ChunkRead } from './reader.js';

/** One chunk of a statement as sent to the model: page text, or page images for scanned pages. */
export type ChunkInput = {
  filename: string;
  totalPages: number;
  pages: number[];
  /** "--- page N ---" separated text; null for scanned pages. */
  text: string | null;
  images: string[];
  /** Set on a re-read: what the checks found wrong with the earlier reading. */
  problems?: string[];
  /** medium for the first two readings, high for re-reads. */
  tier: 'medium' | 'high';
  /** Independent readings use a different wording order so they are not copies of each other. */
  variant: 'a' | 'b';
};

export interface StatementAi {
  readChunk(userId: string, statementId: string, input: ChunkInput): Promise<ChunkRead>;
}

/** Retry later without spending a try: rate limits, budgets, timeouts, provider outages. */
export function isTransientAi(error: unknown): boolean {
  return error instanceof BrainerError && (error.retryable || ['NO_ROUTE', 'RATE_LIMIT', 'BUDGET', 'BUSY', 'CIRCUIT_OPEN', 'TIMEOUT', 'PROVIDER'].includes(error.code));
}

function userMessage(input: ChunkInput): string {
  const header = `Statement file: ${input.filename}. Pages ${input.pages.join(', ')} of ${input.totalPages}.`;
  const order = input.variant === 'b'
    ? 'Work page by page from the last row upwards, then return the rows in printed order.'
    : 'Work page by page, top to bottom.';
  const fix = input.problems?.length
    ? `\n\nAn earlier reading of these pages failed these checks. Read again carefully and fix them (only if the statement really shows it):\n- ${input.problems.slice(0, 30).join('\n- ')}`
    : '';
  return `${header} ${order}${fix}${input.text ? `\n\n<statement>\n${input.text}\n</statement>` : ''}`;
}

/** Statement reading through Brainer; every call is written to the AI activity log as "Read statement". */
export class BrainerStatementAi implements StatementAi {
  constructor(
    private readonly brainer: Pick<Brainer, 'decisions' | 'vision'>,
    private readonly record?: AiCallRecorder,
    private readonly rate?: AiRate,
  ) {}

  async readChunk(userId: string, statementId: string, input: ChunkInput): Promise<ChunkRead> {
    const vision = input.images.length > 0;
    const system = vision
      ? `${READ_PROMPT}\nThe attached images are the statement pages, in order. Reply with only a JSON object matching this JSON Schema: ${JSON.stringify(CHUNK_JSON_SCHEMA)}`
      : READ_PROMPT;
    const request = vision
      ? {
        temperature: 0,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: [{ type: 'text', text: userMessage(input) }, ...input.images.map((url) => ({ type: 'image_url', image_url: { url } }))] },
        ],
      }
      : {
        temperature: 0,
        messages: [{ role: 'system', content: system }, { role: 'user', content: userMessage(input) }],
        schema: { name: 'statement_rows', schema: CHUNK_JSON_SCHEMA as unknown as Record<string, never> },
      };

    const requestId = `statement-${randomUUID()}`;
    const started = Date.now();
    const base = {
      userId, requestId, kind: 'itr_statement' as const, subjectType: 'itr_statement' as const, subjectId: statementId,
      capability: vision ? 'vision' as const : 'decisions' as const, tier: input.tier, input: redactImages(request) as Record<string, unknown>,
    };
    let res;
    try {
      await this.rate?.take('itr');
      res = vision
        ? await this.brainer.vision.medium({ requestId, input: request as never })
        : await this.decide(requestId, request, input.tier);
    } catch (e) {
      if (e instanceof AiPausedError && !e.sent) throw e;
      await this.record?.({
        ...base, status: 'error', errorCode: e instanceof BrainerError ? e.code : 'ERROR', errorMessage: e instanceof Error ? e.message.slice(0, 500) : String(e),
        model: null, provider: null, inputTokens: null, outputTokens: null, costUsd: null, latencyMs: Date.now() - started, output: null,
      }).catch(() => undefined);
      throw e;
    }
    const output = res.output as { text: string | null; decision?: unknown; finishReason?: string };
    let parseError: string | null = null;
    try {
      const candidate = output.decision ?? firstJsonObject(output.text);
      const parsed = chunkReadSchema.safeParse(candidate);
      if (!parsed.success) {
        throw new Error(output.finishReason === 'length'
          ? 'The answer was cut off (too many rows for one call)'
          : `Invalid statement reading: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      }
      return parsed.data;
    } catch (e) {
      parseError = e instanceof Error ? e.message.slice(0, 500) : String(e);
      throw e;
    } finally {
      await this.record?.({
        ...base, status: parseError ? 'error' : 'success', errorCode: parseError ? 'INVALID_OUTPUT' : null, errorMessage: parseError,
        model: res.model ?? null, provider: res.provider ?? null, inputTokens: res.usage.inputTokens ?? null, outputTokens: res.usage.outputTokens ?? null,
        costUsd: res.usage.reportedUsd ?? null, latencyMs: Date.now() - started,
        output: { text: output.text, decision: output.decision ?? null, finishReason: output.finishReason ?? null },
      }).catch(() => undefined);
    }
  }

  /**
   * Every read uses decisions.medium: the high tier failed on structured output in testing.
   * Re-reads differ by carrying the exact failed checks in the prompt, not by model.
   */
  private async decide(requestId: string, request: object, _tier: 'medium' | 'high') {
    return this.brainer.decisions.medium({ requestId, input: request as never });
  }

}
