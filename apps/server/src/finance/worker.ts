import { logger } from '../brainer/observe.js';
import type { IngestService } from './ingest.service.js';
import type { RetentionService } from './retention.service.js';
import type { CapturesService } from './captures.service.js';

const TICK_MS = 5_000;
const PER_TICK = 5;
const SMS_PER_TICK = 25;
const CATEGORIZE_PAUSE_MS = 10 * 60_000;

/**
 * Background loop for AI work: captures, unparsed messages, categorization.
 * Claims use MongoDB leases, so several server processes can run it safely.
 */
export function startFinanceWorker(captures: CapturesService, retention: RetentionService, ingest: IngestService): () => Promise<void> {
  let running: Promise<void> | undefined;
  let stopped = false;
  let categorizePausedUntil = 0;
  let retentionDue = 0;

  async function drain(step: () => Promise<boolean>, limit = PER_TICK) {
    for (let i = 0; i < limit && !stopped; i++) {
      if (!(await step())) return;
    }
  }

  async function tick() {
    if (Date.now() >= retentionDue) {
      retentionDue = Date.now() + 86_400_000;
      await retention.run().catch((e) => {
        retentionDue = Date.now() + 60 * 60_000;
        logger.error({ event: 'finance_worker_error', step: 'retention', reason: String(e) });
      });
    }
    await drain(() => ingest.processNextSms(), SMS_PER_TICK).catch((e) => logger.error({ event: 'finance_worker_error', step: 'sms', reason: String(e) }));
    await drain(() => captures.processNextCapture()).catch((e) => logger.error({ event: 'finance_worker_error', step: 'captures', reason: String(e) }));
    await drain(() => captures.processNextRawMessage()).catch((e) => logger.error({ event: 'finance_worker_error', step: 'messages', reason: String(e) }));
    if (Date.now() >= categorizePausedUntil) {
      await drain(() => captures.categorizeNext()).catch(() => {
        // Brainer unavailable (no route, budget, rate limit): keep rule categories for now.
        categorizePausedUntil = Date.now() + CATEGORIZE_PAUSE_MS;
      });
    }
  }

  const timer = setInterval(() => {
    if (running) return;
    running = tick().finally(() => {
      running = undefined;
    });
  }, TICK_MS);
  timer.unref();

  return async () => {
    stopped = true;
    clearInterval(timer);
    await running;
  };
}
