const KEY_URL = 'https://openrouter.ai/api/v1/key';
const CACHE_MS = 60_000;
const TIMEOUT_MS = 3_000;

const spent = (remaining: unknown) => typeof remaining === 'number' && remaining <= 0;

/**
 * Whether the AI provider key has reached its spending limit. Only this yes/no leaves the class:
 * the key's limit, usage and remaining amount must never reach an API response or a log.
 */
export class AiCredits {
  private cached?: { until: number; value: Promise<boolean> };

  constructor(private readonly key: string | undefined, private readonly fetcher: typeof fetch = fetch) {}

  /** False when there is no key, no limit, or the provider cannot be asked: never claim 0 credits on a guess. */
  exhausted(): Promise<boolean> {
    if (!this.key) return Promise.resolve(false);
    if (!this.cached || this.cached.until <= Date.now()) {
      this.cached = { until: Date.now() + CACHE_MS, value: this.check().catch(() => false) };
    }
    return this.cached.value;
  }

  private async check(): Promise<boolean> {
    const res = await this.fetcher(KEY_URL, {
      headers: { Authorization: `Bearer ${this.key}` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return false;
    }
    const { data } = (await res.json()) as { data?: { limit_remaining?: unknown; effective_budget?: { remaining_usd?: unknown } | null } };
    return spent(data?.limit_remaining) || spent(data?.effective_budget?.remaining_usd);
  }
}
