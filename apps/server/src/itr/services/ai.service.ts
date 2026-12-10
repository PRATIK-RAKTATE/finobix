import { spawn } from 'node:child_process';
import type { Collection } from 'mongodb';
import { BrainerError, type Brainer, type InferenceRequest, type Result, type Tier } from '../../brainer/index.js';
import type { AiCallRecorder } from '../../finance/extraction.service.js';
import type { AiCallDoc } from '../../finance/models.js';
import type { AiRate } from '../../shared/ai-rate.js';

type ItrCapability = 'decisions' | 'text' | 'vision';
type Invoke<C extends ItrCapability> = (request: InferenceRequest<C>) => Promise<Result<C>>;
export type ItrAi = {
  decisions: { low: Invoke<'decisions'>; medium: Invoke<'decisions'> };
  text: { high: Invoke<'text'> };
  vision: { medium: Invoke<'vision'> };
};

type Budget = { _id: string; userId: string; month: string; reservedMicros: number };
type Context = Pick<AiCallDoc, 'userId' | 'kind' | 'subjectId' | 'subjectType'>;

export function redactSensitive(text: string, secrets: string[] = []): string {
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    if (secret) text = text.replaceAll(secret, '[redacted]');
  }
  return text
    .replace(/\b\d{2}[a-z]{5}\d{4}[a-z][a-z0-9]z[a-z0-9]\b/gi, '[GSTIN redacted]')
    .replace(/\b[A-Z]{5}[ -]?\d{4}[ -]?[A-Z]\b/gi, '[PAN redacted]')
    .replace(/\b(?:PAN(?:\s+number)?|permanent account number)\s*(?:[:=]\s*|is\s+)[^\r\n<]+/gi, '[PAN redacted]')
    .replace(/\b(?:password|passcode|otp|bearer|access[_ -]?token|refresh[_ -]?token|api[_ -]?key)\b\s*(?:[:=]|is|was)?\s*[^\r\n<]+/gi, '[secret redacted]')
    .replace(/\b(?:fbx_|sk-|ya29\.)[a-z0-9_.-]+/gi, '[token redacted]')
    .replace(/\beyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+\b/gi, '[token redacted]');
}

export class ItrVisionUnavailable extends Error {}

export function localOcr(bytes: Buffer, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const deadline = AbortSignal.timeout(30_000);
    const child = spawn('tesseract', ['stdin', 'stdout', '--dpi', '150'], {
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    child.stdin.on('error', () => undefined);
    child.once('error', () => reject(new ItrVisionUnavailable('Local OCR is unavailable. Review the original manually.')));
    const output: Buffer[] = [];
    let size = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= 128_000) output.push(chunk);
      else child.kill();
    });
    child.once('close', (code) => {
      if (code === 0 && Buffer.concat(output).toString().trim()) resolve(Buffer.concat(output).toString());
      else reject(new ItrVisionUnavailable('Local OCR could not read this image. Review the original manually.'));
    });
    child.stdin.end(bytes);
  });
}

/** Re-create a vision page from locally read, redacted text. Original pixels and metadata stay local. */
async function privateImage(url: string, secrets: string[], signal?: AbortSignal): Promise<string> {
  const match = /^data:image\/(?:png|jpeg|webp|gif);base64,(.+)$/.exec(url);
  if (!match) throw new ItrVisionUnavailable('Unsupported image for local OCR.');
  const text = redactSensitive(await localOcr(Buffer.from(match[1], 'base64'), signal), secrets);
  const lines = text.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').split('\n').flatMap((line) => line.match(/.{1,105}/g) ?? ['']).slice(0, 150);
  const { createCanvas } = await import('@napi-rs/canvas').catch(() => {
    throw new ItrVisionUnavailable('Local image rendering is unavailable. Review the original manually.');
  });
  const canvas = createCanvas(1250, 60 + lines.length * 24);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = 'black';
  ctx.font = '18px monospace';
  lines.forEach((line, i) => ctx.fillText(line, 20, 36 + i * 24));
  return canvas.toDataURL('image/png');
}

const LIMITS = { low: 10_000, medium: 50_000, high: 250_000 } as const;

export class ItrAiService {
  constructor(
    private readonly brainer: Brainer,
    private readonly budgets: Collection<Budget>,
    private readonly record: AiCallRecorder,
    private readonly rate: AiRate,
    /** Per-user monthly ceiling in micro-USD; 0 = no limit (spend is still counted). */
    private readonly monthlyMicros: number,
  ) {}

  for(context: Context, passwords: string[] = []): ItrAi {
    return {
      decisions: {
        low: (request) => this.run(context, 'decisions', 'low', request, passwords),
        medium: (request) => this.run(context, 'decisions', 'medium', request, passwords),
      },
      text: { high: (request) => this.run(context, 'text', 'high', request, passwords) },
      vision: { medium: (request) => this.run(context, 'vision', 'medium', request, passwords) },
    };
  }

  private async run<C extends ItrCapability>(context: Context, capability: C, tier: 'low' | 'medium' | 'high', request: InferenceRequest<C>, secrets: string[]): Promise<Result<C>> {
    const started = Date.now();
    const requestId = request.requestId!;
    const base = { ...context, capability, tier, requestId };
    let result: Result<C> | undefined;
    let errorCode: string | null = null;
    let reservation: { userId: string; month: string } | undefined;
    let dispatched = false;
    const reserve = LIMITS[tier];
    try {
      const input = JSON.parse(JSON.stringify(request.input, (_key, value) => (
        typeof value === 'string' && !value.startsWith('data:image/') ? redactSensitive(value, secrets) : value
      ))) as typeof request.input;
      if (capability === 'vision') {
        const vision = input as InferenceRequest<'vision'>['input'];
        for (const message of vision.messages) {
          if (!Array.isArray(message.content)) continue;
          for (const item of message.content) {
            if (item.type === 'image_url') item.image_url.url = await privateImage(item.image_url.url, secrets, request.signal);
          }
        }
      }
      const month = new Date().toISOString().slice(0, 7);
      const budget = { userId: context.userId, month };
      await this.budgets.updateOne(budget, { $setOnInsert: { _id: `${context.userId}:${month}`, ...budget, reservedMicros: 0 } }, { upsert: true })
        .catch((error) => { if (error?.code !== 11000) throw error; });
      const ceiling = this.monthlyMicros > 0 ? { reservedMicros: { $lte: this.monthlyMicros - reserve } } : {};
      if (!(await this.budgets.updateOne({ ...budget, ...ceiling }, { $inc: { reservedMicros: reserve } })).matchedCount) {
        throw new BrainerError('BUDGET');
      }
      reservation = budget;
      await this.rate.take('itr', request.signal);
      dispatched = true;
      const method = this.brainer[capability][tier as Tier] as (r: InferenceRequest<C>) => Promise<Result<C>>;
      result = await method({ ...request, input });
      return JSON.parse(JSON.stringify(result, (_key, value) => typeof value === 'string' ? redactSensitive(value, secrets) : value)) as Result<C>;
    } catch (error) {
      errorCode = error instanceof BrainerError ? error.code : error instanceof ItrVisionUnavailable ? 'OCR_UNAVAILABLE' : 'ERROR';
      throw error;
    } finally {
      const usd = result?.usage.reportedUsd ?? result?.usage.estimatedUsd;
      if (reservation) {
        const charge = !dispatched || (!result && errorCode === 'NO_ROUTE') ? 0 : usd === undefined ? reserve : Math.ceil(usd * 1_000_000);
        await this.budgets.updateOne(reservation, { $inc: { reservedMicros: charge - reserve } });
      }
      await this.record({
        ...base, status: errorCode ? 'error' : 'success', errorCode, errorMessage: null,
        model: result?.model ?? null, provider: result?.provider ?? null,
        inputTokens: result?.usage.inputTokens ?? null, outputTokens: result?.usage.outputTokens ?? null,
        costUsd: usd ?? null, latencyMs: Date.now() - started, input: null, output: null,
      });
    }
  }
}
