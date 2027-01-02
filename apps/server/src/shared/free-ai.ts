import { z } from 'zod';
import { BrainerError, type Brainer, type Capability, type Tier } from '../brainer/index.js';
import { logger } from '../brainer/observe.js';
import { AiPausedError } from './ai-credits.js';
import type { AiRate } from './ai-rate.js';

const API = 'https://openrouter.ai/api/v1';
/** The provider allows 20 free requests a minute for the whole account. */
export const FREE_RPM = 18;
/** Share of the day's free requests kept for work a user is waiting on. */
const RESERVE = 0.2;
const QUOTA_EVERY_MS = 60_000;
const CATALOG_EVERY_MS = 24 * 60 * 60_000;
const CATALOG_RETRY_MS = 5 * 60_000;
/** A model that failed at the provider is left alone this long; twice as long after each further failure, up to the maximum. */
const COOL_MS = 10_000;
const COOL_MAX_MS = 2 * 60_000;
/** An item no free model can take now. Other items go on. */
const ITEM_WAIT_MS = 15 * 60_000;
const TIMEOUT_MS = 15_000;

/** decision: work that can be asked as questions (sorting mail, reading payments, checking bills). text: reading statements. vision: images and scans. */
export type FreeJob = 'decision' | 'text' | 'vision';
/** background work stops when only the reserve is left. */
export type AiPriority = 'waiting' | 'background';

export interface FreeModel {
  id: string;
  /** questions: the model answers through the decisions endpoint. chat: it gets the same request as the paid models. */
  asks: 'questions' | 'chat';
  /** Passed the accuracy test in docs/decisions/free-ai-models.md. Shown to admins; the model is used either way. */
  tested: boolean;
}

/**
 * Best first. Every model here kept no data (zero retention) on 25 Dec 2026; that and the price are checked again
 * while running. Set `tested` only from the results of scripts/test-free-models.ts.
 */
export const FREE_MODELS: Record<FreeJob, FreeModel[]> = {
  decision: [
    { id: 'perplexity/pplx-decider-v1.3:free', asks: 'questions', tested: false },
    { id: 'perplexity/pplx-decider-flash-v1.3:free', asks: 'questions', tested: false },
    { id: 'z-ai/glm-5.3:free', asks: 'chat', tested: false },
  ],
  text: [{ id: 'z-ai/glm-5.3:free', asks: 'chat', tested: false }],
  // No free model that keeps no data can read scans yet: images wait for the paid models.
  vision: [],
};

/** The same request written as questions, for models that only answer those. */
export interface DecisionForm {
  state: Record<string, unknown>;
  questions: Record<string, unknown>;
  /** Turns the answers into the JSON the chat models are asked for. */
  toOutput(answers: Record<string, Record<string, unknown> | undefined>): unknown;
}

/** Adds the question form to a Brainer request. Paid calls ignore it. */
export function withDecisionForm<T extends object>(request: T, form: DecisionForm): T & { form: DecisionForm } {
  return { ...request, form };
}

export type AiRequest = { requestId: string; signal?: AbortSignal; input: { schema?: { schema: unknown } } & Record<string, unknown>; form?: DecisionForm };
type AiResult = { output: { text: string | null; decision?: unknown } & Record<string, unknown> } & Record<string, unknown>;
type Quota = { limit: number; remaining: number };
type Listed = { id: string; free: boolean; keepsNoData: boolean; decides: boolean };

export interface FreeAiStatus {
  /** Sorting and reading each have a model that is free and private right now. */
  ready: boolean;
  requestsLeftToday: number | null;
  requestsPerDay: number | null;
  models: { job: FreeJob; id: string; state: 'ready' | 'not_tested' | 'unavailable' }[];
  /** Jobs whose models all failed a moment ago, with the provider's last error. */
  resting: { job: FreeJob; reason: string }[];
  /** Free, private models Finobix does not use yet. */
  availableToTest: string[];
}

/** One model's answer did not fit and another model could not be reached: worth a later attempt, which counts. */
export class FreeAiIncompleteError extends Error {
  constructor() { super('A free AI model gave no usable answer and another one was busy.'); }
}

/** Runs AI calls on free models only. It has no way to reach a paid model. */
export class FreeAi {
  private quota?: Quota;
  private sentSinceCheck = 0;
  private quotaCheckAt = 0;
  private quotaCheck?: Promise<void>;
  private catalog?: Map<string, Listed>;
  private catalogAt = 0;
  private catalogCheck?: Promise<void>;
  /** Models that failed at the provider since their last success: not asked before `until`. */
  private readonly cooling = new Map<string, { until: number; failures: number; reason: string }>();
  /** Last 20 answers per job and model: usable or not. */
  private readonly recent = new Map<string, boolean[]>();

  constructor(private readonly options: {
    key: string | undefined;
    rate?: Pick<AiRate, 'take'>;
    models?: Record<FreeJob, FreeModel[]>;
    fetcher?: typeof fetch;
    now?: () => number;
  }) {}

  private get models() { return this.options.models ?? FREE_MODELS; }
  private now() { return (this.options.now ?? Date.now)(); }

  /** Background workers ask this before they claim work for a job. */
  async paused(job: FreeJob, priority: AiPriority): Promise<boolean> {
    return this.resting(job) !== undefined || !(await this.hasQuota(priority)) || !(await this.usable(job)).length;
  }

  async run(brainer: Brainer, capability: Capability, tier: Tier, request: AiRequest, priority: AiPriority): Promise<unknown> {
    const job: FreeJob = capability === 'vision' ? 'vision' : request.form ? 'decision' : 'text';
    const models = await this.usable(job);
    if (!models.length) {
      throw new AiPausedError(false, job === 'vision' ? 'Waiting: free AI cannot read images yet.' : 'Waiting for a free AI model.', ITEM_WAIT_MS);
    }
    const rest = this.resting(job);
    if (rest) throw new AiPausedError(false, NOT_ANSWERING, rest.until - this.now());

    let unusable: AiResult | undefined;
    let answered = false;
    let sent = false;
    let unreached = false;
    let onlyBusy = true;
    let reason = 'unknown';
    for (const [n, model] of models.entries()) {
      if (this.isCooling(model.id)) { unreached = true; continue; }
      if (!(await this.hasQuota(priority))) {
        if (n) break;
        throw new AiPausedError(false, 'Free AI requests are used up for today. AI continues tomorrow.');
      }
      await this.options.rate?.take(priority === 'background' ? 'itr' : 'finance', request.signal);
      // Another call may have found the model busy while this one waited for its turn.
      if (this.isCooling(model.id)) { unreached = true; continue; }
      this.sentSinceCheck++;
      const form = model.asks === 'questions' ? request.form : undefined;
      try {
        const call = (brainer[capability] as unknown as Record<Tier, (r: object) => Promise<AiResult>>)[tier];
        let result = await call({
          requestId: n ? `${request.requestId}-${n + 1}` : request.requestId,
          signal: request.signal,
          input: form ? { state: form.state, questions: form.questions } : request.input,
          freeModel: model.id,
        });
        answered = sent = true;
        this.cooling.delete(model.id);
        if (form) result = { ...result, output: { ...result.output, decision: form.toOutput(result.output.decision as never) } };
        if (fits(request, result)) {
          this.score(job, model.id, true);
          return result;
        }
        unusable = result;
        reason = 'answer did not fit the format';
      } catch (error) {
        if (!(error instanceof BrainerError)) throw error;
        // Our own mistake or a cancelled call: another model would not help.
        if (['CANCELLED', 'VALIDATION', 'CONFLICT', 'CAPTURE', 'INTERNAL'].includes(error.code)) throw error;
        // No status and not worth retrying: the model answered, but not with JSON.
        const badJson = error.code === 'PROVIDER' && !error.retryable && error.providerStatus === undefined;
        if (badJson) answered = true;
        else unreached = true;
        if (error.code === 'CIRCUIT_OPEN') {
          // Nothing was sent: say why the provider failed before, and do not count it against the model.
          this.sentSinceCheck--;
          this.cool(model.id, this.cooling.get(model.id)?.reason ?? 'too many errors');
          continue;
        }
        sent = true;
        reason = error.providerStatus === 429 ? 'provider is busy, error 429' : error.providerStatus ? `error ${error.providerStatus}` : error.code.toLowerCase();
        if (error.providerStatus !== 429) onlyBusy = false;
        if (!badJson) this.cool(model.id, reason, error.retryAfterMs);
      }
      this.score(job, model.id, false);
      logger.warn({ event: 'free_ai_model_failed', job, model: model.id, reason });
    }
    if (answered && unreached) throw new FreeAiIncompleteError();
    // The caller checks this answer again, fails it and logs what the model said.
    if (unusable) return unusable;
    // The item may be the problem, so it uses up an attempt like any failed reading.
    if (answered) throw new Error('No free AI model gave a usable answer.');
    // Busy models say nothing about the item, so it goes on as soon as one may answer again.
    throw new AiPausedError(sent, NOT_ANSWERING, onlyBusy ? Math.max(1_000, (this.resting(job)?.until ?? 0) - this.now()) : ITEM_WAIT_MS);
  }

  async status(): Promise<FreeAiStatus> {
    await Promise.all([this.refreshQuota(), this.refreshCatalog()]);
    const jobs = Object.keys(this.models) as FreeJob[];
    const used = new Set(jobs.flatMap((job) => this.models[job].map((m) => m.id)));
    return {
      ready: (await this.usable('decision')).length > 0 && (await this.usable('text')).length > 0,
      requestsLeftToday: this.left() ?? null,
      requestsPerDay: this.quota?.limit ?? null,
      models: jobs.flatMap((job) => this.models[job].map((m) => ({
        job, id: m.id, state: !this.offered(m) ? 'unavailable' as const : m.tested ? 'ready' as const : 'not_tested' as const,
      }))),
      resting: jobs.flatMap((job) => { const r = this.resting(job); return r ? [{ job, reason: r.reason }] : []; }),
      availableToTest: [...this.catalog?.values() ?? []].filter((m) => m.free && m.keepsNoData && !used.has(m.id)).map((m) => m.id).sort(),
    };
  }

  /** Models that are free and private right now: the one that answered most often lately first, then in list order. */
  private async usable(job: FreeJob): Promise<FreeModel[]> {
    if (!this.models[job].length) return [];
    await this.refreshCatalog();
    const answers = (m: FreeModel) => {
      const seen = this.recent.get(`${job}/${m.id}`) ?? [];
      const share = seen.filter(Boolean).length / seen.length;
      return seen.length < 5 || share >= 0.9 ? 1 : share;
    };
    return this.models[job].filter((m) => this.offered(m)).sort((a, b) => answers(b) - answers(a));
  }

  private offered(model: FreeModel): boolean {
    const listed = this.catalog?.get(model.id);
    return !!listed && listed.free && listed.keepsNoData && listed.decides === (model.asks === 'questions');
  }

  private score(job: FreeJob, id: string, usable: boolean) {
    const key = `${job}/${id}`;
    this.recent.set(key, [...this.recent.get(key) ?? [], usable].slice(-20));
  }

  /** Set while every model for the job is cooling: the one that is due first. */
  private resting(job: FreeJob) {
    const cooling = this.models[job].filter((m) => this.offered(m)).map((m) => this.isCooling(m.id) ? this.cooling.get(m.id) : undefined);
    if (!cooling.length || cooling.includes(undefined)) return undefined;
    return cooling.reduce((a, b) => (b!.until < a!.until ? b : a));
  }

  private isCooling(id: string) { return (this.cooling.get(id)?.until ?? 0) > this.now(); }

  private cool(id: string, reason: string, retryAfterMs = 0) {
    // Calls that ran side by side and failed together count once.
    if (this.isCooling(id)) return;
    const failures = (this.cooling.get(id)?.failures ?? 0) + 1;
    const wait = Math.min(COOL_MAX_MS, Math.max(retryAfterMs, COOL_MS * 2 ** (failures - 1)));
    this.cooling.set(id, { until: this.now() + wait, failures, reason });
  }

  private left(): number | undefined {
    return this.quota && Math.max(0, this.quota.remaining - this.sentSinceCheck);
  }

  /** Unknown quota does not stop work: the provider refuses past the limit, and nothing is charged. */
  private async hasQuota(priority: AiPriority): Promise<boolean> {
    await this.refreshQuota();
    const left = this.left();
    return left === undefined || left > (priority === 'background' ? Math.floor(this.quota!.limit * RESERVE) : 0);
  }

  private refreshQuota(): Promise<void> {
    if (!this.quotaCheck && this.now() >= this.quotaCheckAt) {
      this.quotaCheckAt = this.now() + QUOTA_EVERY_MS;
      this.quotaCheck = this.readQuota().catch(() => undefined).finally(() => { this.quotaCheck = undefined; });
    }
    return this.quotaCheck ?? Promise.resolve();
  }

  /** The provider's own count for the day (UTC), so it is right across server processes and restarts. */
  private async readQuota() {
    if (!this.options.key) return;
    const before = this.sentSinceCheck;
    const { data } = await this.get('/key', { Authorization: `Bearer ${this.options.key}` }) as { data?: { free_model_daily_requests?: unknown } };
    const parsed = z.object({ limit: z.number(), remaining: z.number() }).safeParse(data?.free_model_daily_requests);
    if (!parsed.success) return;
    this.quota = parsed.data;
    this.sentSinceCheck -= before;
  }

  private refreshCatalog(): Promise<void> {
    if (!this.catalogCheck && this.now() >= this.catalogAt) {
      this.catalogAt = this.now() + CATALOG_EVERY_MS;
      this.catalogCheck = this.readCatalog().catch((error: unknown) => {
        // The last known list stays; every request also carries the price and privacy rules.
        this.catalogAt = this.now() + CATALOG_RETRY_MS;
        logger.warn({ event: 'free_ai_catalog_failed', reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown' });
      }).finally(() => { this.catalogCheck = undefined; });
    }
    return this.catalogCheck ?? Promise.resolve();
  }

  private async readCatalog() {
    const [models, retention] = await Promise.all([this.get('/models?output_modalities=all'), this.get('/endpoints/zdr')]);
    const keepsNoData = new Set(z.object({ data: z.array(z.object({ model_id: z.string() })) }).parse(retention).data.map((e) => e.model_id));
    const rows = z.object({ data: z.array(z.object({ id: z.string(), pricing: z.record(z.string(), z.unknown()), endpoints: z.array(z.string()).nullish() })).min(1) }).parse(models).data;
    this.catalog = new Map(rows.map((m) => {
      const prices = Object.values(m.pricing);
      return [m.id, {
        id: m.id,
        free: prices.length > 0 && prices.every((p) => (typeof p === 'string' || typeof p === 'number') && p !== '' && Number(p) === 0),
        keepsNoData: keepsNoData.has(m.id),
        decides: !!m.endpoints?.includes('/api/v1/decisions'),
      }];
    }));
  }

  private async get(path: string, headers?: Record<string, string>): Promise<unknown> {
    const res = await (this.options.fetcher ?? fetch)(API + path, { headers, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`${path} answered ${res.status}`);
    }
    return res.json();
  }
}

const NOT_ANSWERING = 'Free AI models are not answering right now. AI tries again by itself.';

/** Whether the answer has the shape that was asked for. Requests without a schema are checked by the caller only. */
function fits(request: AiRequest, result: AiResult): boolean {
  const schema = request.input.schema?.schema;
  return !schema || z.fromJSONSchema(schema as never).safeParse(result.output.decision).success;
}
