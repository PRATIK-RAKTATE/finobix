import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { BrainerError } from '../brainer/index.js';
import { logger } from '../brainer/observe.js';
import type { EmailSource } from '../email/services/attachment.service.js';
import { ApiError } from '../shared/http.js';
import type { ItrCollections, Run } from './models.js';
import type { BillsService } from './services/bills.service.js';
import { discoverCandidate, discoveryQuery } from './services/discovery.service.js';
import type { StatementsService } from './services/statements.service.js';

const LEASE = 120_000;
const PERIOD = 1_000;
const MAX_DISCOVERY_JOBS = 1;
const transient = new Set(['RATE_LIMIT', 'BUSY', 'TIMEOUT', 'PROVIDER']);

export class ItrWork {
  private readonly busy = new Set<Promise<unknown>>();
  private readonly backoff = new Map<string, { until: number; attempts: number }>();
  private timer?: NodeJS.Timeout;
  private ticking?: Promise<void>;
  private concurrency = 1;
  private goodJobs = 0;
  private discoveryJobs = 0;
  private scanningReady = false;
  private closed = false;

  constructor(
    private readonly c: ItrCollections,
    private readonly email: EmailSource,
    private readonly bills: BillsService,
    private readonly statements: StatementsService,
    private readonly accountExists: (userId: string) => Promise<boolean>,
    /** Matches bills and transactions for one FY. Runs after a scan completes or a statement is parsed. */
    private readonly reconcile?: (userId: string, fy: string, signal: AbortSignal) => Promise<unknown>,
  ) {}

  /** Best effort: a failed match pass never fails the document that triggered it. "Match again" can retry. */
  private async settle(userId: string, fy: string, signal: AbortSignal) {
    if (!this.reconcile) return;
    try {
      await this.reconcile(userId, fy, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      logger.warn({ event: 'itr_reconcile_failed', reason: error instanceof ApiError ? error.code : error instanceof Error ? error.name : 'unknown' });
    }
  }

  private async ensure(userId: string) {
    await this.c.work.updateOne({ userId }, {
      $setOnInsert: { _id: userId, userId, lastWorkedAt: 0 },
    }, { upsert: true }).catch((error) => { if (error?.code !== 11000) throw error; });
  }

  async handle<T>(userId: string, fn: (signal: AbortSignal) => Promise<T>, options: { waitMs?: number; deletion?: boolean; worker?: boolean } = {}): Promise<T> {
    if (!options.deletion && !(await this.accountExists(userId))) throw new ApiError('AUTHENTICATION_REQUIRED');
    await this.ensure(userId);
    const deadline = Date.now() + (options.waitMs ?? 0);
    const lease = randomUUID();
    const signal = new AbortController();
    // A waiting user request asks the worker not to start this user's next document,
    // so the request gets the lease as soon as the current document finishes.
    const waiting = !options.worker && deadline > Date.now();
    if (waiting) await this.c.work.updateOne({ userId }, { $max: { wantedUntil: deadline } });
    try {
      for (;;) {
        const now = Date.now();
        const claimed = await this.c.work.updateOne({
          userId, ...(options.deletion ? {} : { deleting: { $ne: true } }),
          $and: [
            { $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] },
            ...(options.worker ? [{ $or: [{ wantedUntil: { $exists: false } }, { wantedUntil: { $lte: now } }] }] : []),
          ],
        }, { $set: { lease, leaseUntil: now + LEASE, ...(options.worker ? { lastWorkedAt: now } : {}) } });
        if (claimed.matchedCount) break;
        if (now >= deadline) throw new ApiError('RESOURCE_CONFLICT', 'ITR work is already in progress. Try again shortly.');
        await sleep(100);
      }
    } finally {
      if (waiting) await this.c.work.updateOne({ userId, wantedUntil: { $lte: deadline } }, { $unset: { wantedUntil: '' } });
    }
    const renew = setInterval(() => {
      void this.c.work.updateOne({
        userId, lease, ...(options.deletion ? {} : { deleting: { $ne: true } }),
      }, { $set: { leaseUntil: Date.now() + LEASE } }).then((result) => {
        if (!result.matchedCount) signal.abort(new Error('The ITR lease ended.'));
      }).catch(() => signal.abort(new Error('The ITR lease could not be renewed.')));
    }, LEASE / 4);
    renew.unref();
    try {
      if (!options.deletion && !(await this.accountExists(userId))) {
        await this.c.work.deleteOne({ userId, lease });
        throw new ApiError('AUTHENTICATION_REQUIRED');
      }
      return await fn(signal.signal);
    } finally {
      clearInterval(renew);
      await this.c.work.updateOne({ userId, lease }, { $unset: { lease: '', leaseUntil: '' } });
    }
  }

  async purge(userId: string, remove: () => Promise<void>) {
    await this.ensure(userId);
    await this.c.work.updateOne({ userId }, { $set: { deleting: true } });
    await this.handle(userId, async () => {
      await remove();
      await this.c.work.deleteOne({ userId, deleting: true });
    }, { waitMs: LEASE, deletion: true });
    this.backoff.delete(userId);
  }

  async queueRun(userId: string, fy: string, accountIds: string[], query?: string) {
    const now = Date.now();
    const record: Run = {
      _id: randomUUID(), userId, fy, accountIds, query, active: true, state: 'discovering',
      discovered: false, emailsScanned: 0, startedAt: now, updatedAt: now,
    };
    try {
      await this.c.runs.insertOne(record);
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) throw new ApiError('RESOURCE_CONFLICT', 'A scan is already active.');
      throw error;
    }
    return record;
  }

  async action(userId: string, fy: string, action: 'pause' | 'resume' | 'stop' | 'retry') {
    const run = await this.c.runs.findOne({ userId, fy }, { sort: { startedAt: -1, _id: -1 } });
    if (!run) throw new ApiError('RESOURCE_NOT_FOUND', 'No scan exists for this FY.');
    const now = Date.now();
    const update = async (from: Run['state'][], state: Run['state'], active: boolean) => {
      try {
        const next = await this.c.runs.findOneAndUpdate({ userId, _id: run._id, state: { $in: from } }, {
          $set: { state, active, updatedAt: now, ...(!active ? { finishedAt: now } : {}) },
          ...(active ? { $unset: { finishedAt: '', error: '' } } : {}),
        }, { returnDocument: 'after' });
        if (!next) throw new ApiError('RESOURCE_CONFLICT', 'The scan cannot make this state change.');
        return next;
      } catch (error) {
        if ((error as { code?: number })?.code === 11000) throw new ApiError('RESOURCE_CONFLICT', 'A different scan is already active.');
        throw error;
      }
    };
    if (action === 'pause') return update(['discovering', 'running'], 'paused', true);
    if (action === 'stop') return update(['discovering', 'running', 'paused'], 'stopped', false);
    if (action === 'resume') return update(['paused', 'stopped'], run.discovered ? 'running' : 'discovering', true);
    return this.handle(userId, async () => {
      const next = await update(['failed', 'completed', 'stopped', 'paused'], run.discovered ? 'running' : 'discovering', true);
      await this.c.bills.updateMany({ userId, runId: run._id, status: 'error' }, { $set: { status: 'candidate', updatedAt: now }, $unset: { error: '' } });
      this.backoff.delete(userId);
      return next;
    });
  }

  async runOnce() {
    this.scanningReady = true;
    const now = Date.now();
    const [runs, statements, bills] = await Promise.all([
      this.c.runs.distinct('userId', { active: true, state: { $in: ['discovering', 'running'] } }),
      this.c.statements.distinct('userId', { status: { $in: ['uploaded', 'parsing'] } }),
      this.c.bills.distinct('userId', { status: { $in: ['candidate', 'processing'] }, forceEscalation: { $exists: true } }),
    ]);
    const pending = [...new Set([...runs, ...statements, ...bills])].filter(userId => (this.backoff.get(userId)?.until ?? 0) <= now);
    const ready = await this.c.work.find({
      userId: { $in: pending }, deleting: { $ne: true },
      $and: [
        { $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] },
        { $or: [{ wantedUntil: { $exists: false } }, { wantedUntil: { $lte: now } }] },
      ],
    }).sort({ lastWorkedAt: 1, userId: 1 }).limit(Math.max(0, this.concurrency - this.busy.size) || 1).toArray();
    this.scanningReady = false;
    if (this.closed) return;
    const jobs = [];
    for (const entry of ready) {
      if (this.busy.size >= this.concurrency) break;
      const userId = entry.userId;
      const job = this.handle(userId, signal => this.processOne(userId, signal), { worker: true }).then((worked) => {
        if (worked && ++this.goodJobs >= 6) {
          this.concurrency = Math.min(4, this.concurrency + 1);
          this.goodJobs = 0;
        }
      }).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 409) return;
        logger.warn({ event: 'itr_worker_error', reason: error instanceof Error ? error.name : 'unknown' });
      }).finally(() => this.busy.delete(job));
      this.busy.add(job);
      jobs.push(job);
    }
    await Promise.all(jobs);
  }

  start() {
    if (this.timer) return;
    this.closed = false;
    this.timer = setInterval(() => {
      // runOnce launches work and updates the busy set. It can overlap with later ticks.
      if (this.busy.size >= Math.max(2, this.concurrency) || this.scanningReady) return;
      const tick = this.runOnce().catch(() => {
        this.scanningReady = false;
        logger.warn({ event: 'itr_tick_error' });
      });
      this.ticking = tick;
    }, PERIOD);
    this.timer.unref();
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = undefined;
    await this.ticking;
    await Promise.all(this.busy);
  }

  private async processOne(userId: string, signal: AbortSignal) {
    const run = await this.c.runs.findOne({ userId, active: true });
    if (run?.state === 'discovering' && this.discoveryJobs < MAX_DISCOVERY_JOBS) {
      this.discoveryJobs++;
      // Discovery can spend minutes waiting for Gmail and must leave a slot for other users.
      this.concurrency = Math.max(2, this.concurrency);
      try { await this.discover(run, signal); } finally { this.discoveryJobs--; }
      return true;
    }
    const statement = await this.c.statements.findOneAndUpdate(
      { userId, status: { $in: ['uploaded', 'parsing'] } },
      { $set: { status: 'parsing', updatedAt: Date.now() } }, { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
    if (statement) {
      await this.processDocument(userId, signal, async () => {
        await this.statements.process(statement, signal);
        const parsed = await this.c.statements.findOne({ userId, _id: statement._id, status: 'parsed' }, { projection: { fy: 1 } });
        if (parsed) await this.settle(userId, parsed.fy, signal);
      }, async (state, message) => {
        await this.c.statements.updateOne({ userId, _id: statement._id, status: 'parsing' }, {
          $set: { status: state === 'retry' ? 'uploaded' : 'error', error: message, updatedAt: Date.now() },
          ...(state === 'retry' ? {} : { $unset: { password: '' } }),
        });
      });
      return true;
    }
    const bill = await this.c.bills.findOneAndUpdate(
      { userId, ...(!run || run.state !== 'running' ? { forceEscalation: { $exists: true } } : { $or: [{ runId: run._id }, { forceEscalation: { $exists: true } }] }),
        status: { $in: ['candidate', 'processing'] } },
      { $set: { status: 'processing', updatedAt: Date.now() } }, { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
    if (bill) {
      await this.processDocument(userId, signal, () => this.bills.process(bill, signal), async (state, message) => {
        await this.c.bills.updateOne({ userId, _id: bill._id, status: 'processing' }, {
          $set: { status: state === 'retry' ? 'candidate' : 'error', error: message, updatedAt: Date.now() },
          ...(state === 'retry' ? {} : { $unset: { password: '', forceEscalation: '' } }),
        });
      });
      return true;
    }
    if (run?.state === 'running') {
      const completed = await this.c.runs.updateOne({ userId, _id: run._id, state: 'running' }, {
        $set: { active: false, state: 'completed', finishedAt: Date.now(), updatedAt: Date.now() },
      });
      if (completed.modifiedCount) await this.settle(userId, run.fy, signal);
      return completed.modifiedCount > 0;
    }
    return false;
  }

  private async discover(run: Run, signal: AbortSignal) {
    const { _id, userId } = run;
    const settings = await this.bills.settings(userId);
    const filter = { userId, _id, state: 'discovering' as const };
    let scanned = 0;
    try {
      for await (const ref of this.email.search(userId, discoveryQuery(run.fy, settings.senderDomains, run.query), run.accountIds)) {
        signal.throwIfAborted();
        if (!(await this.c.runs.findOne(filter, { projection: { _id: 1 } }))) return;
        await discoverCandidate(this.c, this.email, run, ref, settings, signal);
        scanned++;
        if (scanned % 10 === 0) await this.c.runs.updateOne(filter, { $max: { emailsScanned: scanned } });
      }
      await this.c.runs.updateOne(filter, { $set: { state: 'running', discovered: true, emailsScanned: scanned, updatedAt: Date.now() } });
    } catch (error) {
      if (signal.aborted) return;
      const message = error instanceof ApiError ? error.detail : 'A Gmail message could not be read. Retry this scan.';
      await this.c.runs.updateOne(filter, {
        $set: { state: scanned ? 'running' : 'failed', active: scanned > 0, discovered: false,
          error: message ?? 'Discovery failed.', emailsScanned: scanned, ...(!scanned ? { finishedAt: Date.now() } : {}), updatedAt: Date.now() },
      });
    }
  }

  private async processDocument(
    userId: string, signal: AbortSignal, operation: () => Promise<void>,
    failure: (state: 'retry' | 'error', message: string) => Promise<void>,
  ) {
    try {
      await operation();
      this.backoff.delete(userId);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof BrainerError && (transient.has(error.code) || error.retryable)) {
        const attempts = (this.backoff.get(userId)?.attempts ?? 0) + 1;
        const wait = Math.max(error.retryAfterMs ?? 0, Math.min(60_000, 1_000 * 2 ** attempts));
        this.concurrency = Math.max(1, Math.floor(this.concurrency / 2));
        this.goodJobs = 0;
        if (attempts <= 5) {
          this.backoff.set(userId, { attempts, until: Date.now() + wait });
          await failure('retry', 'AI is temporarily busy. Processing will retry.');
          return;
        }
      }
      this.backoff.delete(userId);
      const message = error instanceof BrainerError
        ? error.code === 'BUDGET' ? 'The AI allowance has been reached. Retry when capacity is available.' : `AI processing failed (${error.code}).`
        : error instanceof ApiError ? error.detail : undefined;
      await failure('error', message ?? 'Document processing failed. Retry or review the original.');
    }
  }
}
