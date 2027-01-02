import { BrainerError, type Brainer, type Capability, type Tier } from '../brainer/index.js';
import { logger } from '../brainer/observe.js';

const KEY_URL = 'https://openrouter.ai/api/v1/key';
/** How often the provider is asked whether AI is available, whoever wants to know. */
export const CHECK_EVERY_MS = 5 * 60_000;
const TIMEOUT_MS = 3_000;

export const AI_PAUSED_MESSAGE = 'AI is paused: you have 0 credits. Contact the developer.';

/** AI cannot run now (no credits, or no free model). Work that hits this goes back to waiting: it is not a failure and uses up no attempt. */
export class AiPausedError extends BrainerError {
  /** sent: the provider was really asked (and refused), so the call belongs in the AI activity log. */
  /** retryAfterMs: only this item must wait that long (BUSY); without it all AI work is paused (BUDGET). */
  constructor(readonly sent = false, message = AI_PAUSED_MESSAGE, retryAfterMs?: number) {
    super(retryAfterMs === undefined ? 'BUDGET' : 'BUSY', true, undefined, retryAfterMs);
    this.message = message;
  }
}

const spent = (remaining: unknown) => typeof remaining === 'number' && remaining <= 0;

/**
 * Whether AI has credits, and the pause while it has none. Only yes/no leaves the class:
 * the key's limit, usage and remaining amount must never reach an API response or a log.
 *
 * - The key is checked at most once per CHECK_EVERY_MS (a free request). A spent limit pauses AI until a check says otherwise.
 * - A call refused for credits (402) pauses at once. When the next check finds nothing wrong with the key (the account
 *   itself may be empty, which a key cannot see), one call at a time is let through until one succeeds.
 */
export class AiCredits {
  private state: 'active' | 'paused' | 'probing' = 'active';
  /** The pause came from a refused call, not from the key check. */
  private refused = false;
  private probe = false;
  private announced = false;
  private nextCheckAt = 0;
  private nextEarlyCheckAt = 0;
  private checking?: Promise<void>;

  constructor(
    private readonly key: string | undefined,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  /** For showing "0 credits". False when nothing is known: never claimed on a guess. */
  async exhausted(): Promise<boolean> {
    await this.refresh();
    return this.state === 'paused';
  }

  /** Background workers ask this before they claim AI work. */
  async paused(): Promise<boolean> {
    await this.refresh();
    return this.blocked();
  }

  /** Runs one AI call, or throws AiPausedError without calling. */
  async run<T>(call: () => Promise<T>): Promise<T> {
    await this.refresh();
    // No await between this check and taking the probe, so only one call can take it.
    if (this.blocked()) throw new AiPausedError();
    const probe = this.state === 'probing';
    if (probe) this.probe = true;
    try {
      const result = await call();
      if (probe && this.state === 'probing') this.resume();
      return result;
    } catch (error) {
      if (await this.outOfCredits(error)) throw new AiPausedError(true);
      throw error;
    } finally {
      if (probe) this.probe = false;
    }
  }

  private blocked() {
    return this.state === 'paused' || (this.state === 'probing' && this.probe);
  }

  private pause(refused: boolean) {
    this.state = 'paused';
    this.refused = refused;
    if (!this.announced) logger.warn({ event: 'ai_paused_no_credits' });
    this.announced = true;
  }

  private resume() {
    this.state = 'active';
    if (this.announced) logger.info({ event: 'ai_resumed' });
    this.announced = false;
  }

  private async outOfCredits(error: unknown): Promise<boolean> {
    if (!(error instanceof BrainerError)) return false;
    // A 402 with a retry time only means too many requests in flight.
    if (error.providerStatus === 402 && error.retryAfterMs === undefined) {
      if (this.state !== 'paused') {
        this.nextCheckAt = this.now() + CHECK_EVERY_MS;
        this.pause(true);
      }
      return true;
    }
    // A 403 can also mean a blocked prompt, so the key check decides; asked early at most once per interval.
    if (error.providerStatus === 403 && this.key) {
      if (this.state !== 'paused' && this.now() >= this.nextEarlyCheckAt) {
        this.nextEarlyCheckAt = this.now() + CHECK_EVERY_MS;
        this.nextCheckAt = 0;
      }
      await this.refresh();
      return this.state === 'paused';
    }
    return false;
  }

  private refresh(): Promise<void> {
    if (!this.checking && this.now() >= this.nextCheckAt) {
      this.nextCheckAt = this.now() + CHECK_EVERY_MS;
      this.checking = this.check().catch(() => undefined).then((limitSpent) => {
        this.checking = undefined;
        // Unknown (offline, provider error): keep the last known state.
        if (limitSpent === undefined) return;
        if (limitSpent) this.pause(false);
        else if (this.state === 'paused') {
          if (this.refused) this.state = 'probing';
          else this.resume();
        }
      });
    }
    return this.checking ?? Promise.resolve();
  }

  /** undefined when the provider could not say. */
  private async check(): Promise<boolean | undefined> {
    if (!this.key) return false;
    const res = await this.fetcher(KEY_URL, {
      headers: { Authorization: `Bearer ${this.key}` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return undefined;
    }
    const { data } = (await res.json()) as { data?: { limit_remaining?: unknown; effective_budget?: { remaining_usd?: unknown } | null } };
    return spent(data?.limit_remaining) || spent(data?.effective_budget?.remaining_usd);
  }
}

type Guard = (call: () => Promise<unknown>, capability: Capability, tier: Tier, request: unknown) => Promise<unknown>;

/** The same Brainer, with every call going through `guard`: no module can reach the provider around it. */
export function guardBrainer(brainer: Brainer, guard: Guard): Brainer {
  return new Proxy(brainer, {
    get(target, capability, receiver) {
      const tiers = Reflect.get(target, capability, receiver) as Record<PropertyKey, unknown> | undefined;
      if (!tiers || typeof tiers !== 'object') return tiers;
      return new Proxy(tiers, {
        get(t, tier) {
          const fn = t[tier] as ((request: unknown) => Promise<unknown>) | undefined;
          // Streaming is not used by Finobix; it is not offered here rather than left unguarded.
          return typeof fn === 'function' ? (request: unknown) => guard(() => fn.call(t, request), capability as Capability, tier as Tier, request) : fn;
        },
      });
    },
  });
}

export const withCredits = (brainer: Brainer, credits: AiCredits): Brainer => guardBrainer(brainer, (call) => credits.run(call));
