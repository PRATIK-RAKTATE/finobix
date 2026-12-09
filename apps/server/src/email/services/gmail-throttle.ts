/**
 * Gmail's per-mailbox limits: 250 quota units a second (a moving average) and
 * a cap on parallel requests. Costs: messages.get / messages.list /
 * attachments.get 5 units, history.list 2, getProfile 1.
 */
export const GMAIL_UNITS = { message: 5, list: 5, attachment: 5, history: 2, profile: 1 } as const;

export type ThrottleOptions = {
  /** Quota units a second per mailbox; Gmail allows 250, stay a little under. */
  unitsPerSecond: number;
  /** Most requests in flight per mailbox. */
  maxInFlight: number;
  /** Parallelism never drops below this after rate-limit answers. */
  minInFlight?: number;
};

type Waiter = {
  units: number;
  resolve: (release: () => void) => void;
  reject: (reason: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};

type Box = {
  tokens: number;
  refilledAt: number;
  inFlight: number;
  limit: number;
  pausedUntil: number;
  penalizedAt: number;
  calmSince: number;
  /** Rate-limit answers from Gmail since this server started. */
  penalties: number;
  queue: Waiter[];
  timer?: NodeJS.Timeout;
};

/** After this long without a rate-limit answer, one more parallel request is allowed. */
const GROW_AFTER_MS = 10_000;

/**
 * Keeps every Gmail call of one mailbox inside Gmail's limits, whichever
 * sync makes it: a token bucket for quota units, a cap on requests in flight,
 * and a shared pause when Gmail answers "rate limited" (parallelism is halved,
 * then grows back while Gmail stays calm). Callers are served in order.
 */
export class GmailThrottle {
  private readonly boxes = new Map<string, Box>();
  private readonly min: number;

  constructor(private readonly options: ThrottleOptions) {
    if (!(options.unitsPerSecond > 0) || !(options.maxInFlight >= 1)) throw new Error('Invalid Gmail throttle options');
    this.min = Math.max(1, Math.min(options.minInFlight ?? 4, options.maxInFlight));
  }

  /** Waits for a turn to spend `units`; call the returned function when the request is done. */
  acquire(key: string, units: number, signal?: AbortSignal): Promise<() => void> {
    const box = this.box(key);
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const waiter: Waiter = { units: Math.min(units, this.options.unitsPerSecond), resolve, reject, signal };
      if (signal) {
        waiter.onAbort = () => {
          const at = box.queue.indexOf(waiter);
          if (at >= 0) box.queue.splice(at, 1);
          reject(signal.reason);
          this.pump(box);
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      box.queue.push(waiter);
      this.pump(box);
    });
  }

  /** Gmail said "rate limited": every request of this mailbox waits `ms`, and fewer run at once. */
  penalize(key: string, ms: number): void {
    const box = this.box(key);
    const now = Date.now();
    box.pausedUntil = Math.max(box.pausedUntil, now + ms);
    // Many requests in flight get the same answer at once: halve only once a second.
    if (now - box.penalizedAt > 1000) box.limit = Math.max(this.min, Math.floor(box.limit / 2));
    box.penalizedAt = now;
    box.calmSince = now;
    box.penalties++;
    this.pump(box);
  }

  /** Current parallelism and queue of a mailbox (tests, logs). */
  state(key: string) {
    const box = this.boxes.get(key);
    return box ? {
      limit: box.limit,
      maxInFlight: this.options.maxInFlight,
      unitsPerSecond: this.options.unitsPerSecond,
      inFlight: box.inFlight,
      queued: box.queue.length,
      pausedForMs: Math.max(0, box.pausedUntil - Date.now()),
      rateLimitHits: box.penalties,
      lastRateLimitAt: box.penalizedAt ? new Date(box.penalizedAt).toISOString() : null,
    } : undefined;
  }

  private box(key: string): Box {
    let box = this.boxes.get(key);
    if (!box) {
      const now = Date.now();
      box = { tokens: this.options.unitsPerSecond, refilledAt: now, inFlight: 0, limit: this.options.maxInFlight, pausedUntil: 0, penalizedAt: 0, calmSince: now, penalties: 0, queue: [] };
      this.boxes.set(key, box);
    }
    return box;
  }

  private refill(box: Box, now: number) {
    const rate = this.options.unitsPerSecond;
    box.tokens = Math.min(rate, box.tokens + ((now - box.refilledAt) / 1000) * rate);
    box.refilledAt = now;
  }

  private pump(box: Box): void {
    while (box.queue.length) {
      const now = Date.now();
      this.refill(box, now);
      if (box.inFlight >= box.limit) return; // a release pumps again
      const head = box.queue[0];
      const waitMs = box.pausedUntil > now
        ? box.pausedUntil - now
        : head.units > box.tokens ? Math.ceil(((head.units - box.tokens) / this.options.unitsPerSecond) * 1000) : 0;
      if (waitMs > 0) {
        if (!box.timer) {
          box.timer = setTimeout(() => {
            box.timer = undefined;
            this.pump(box);
          }, waitMs);
          box.timer.unref?.();
        }
        return;
      }
      box.queue.shift();
      if (head.signal && head.onAbort) head.signal.removeEventListener('abort', head.onAbort);
      box.tokens -= head.units;
      box.inFlight++;
      let released = false;
      head.resolve(() => {
        if (released) return;
        released = true;
        box.inFlight--;
        const at = Date.now();
        if (box.limit < this.options.maxInFlight && at - box.calmSince > GROW_AFTER_MS) {
          box.limit++;
          box.calmSince = at;
        }
        this.pump(box);
      });
    }
  }
}
