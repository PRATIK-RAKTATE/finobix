import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { BrainerError } from '../brainer/index.js';
import { logger } from '../brainer/observe.js';
import { mailboxFailure, type EmailSource } from '../email/services/attachment.service.js';
import { ApiError } from '../shared/http.js';
import type { Collection, Filter } from 'mongodb';
import type { CaptureDoc } from '../finance/models.js';
import type { BlobStore } from '../shared/blob-store.js';
import type { ItrMailboxSearch } from '@finobix/contracts';
import type { ItrCollections, Run, TransactionCollection } from './models.js';
import type { BillsService } from './services/bills.service.js';
import type { DocumentsService } from './services/documents.service.js';
import { discoverCandidate, discoveryQuery } from './services/discovery.service.js';
import type { InvoiceSearchService } from './services/invoice-search.service.js';
import type { StatementCorroboration } from './services/statement-corroboration.js';
import type { StatementsService } from './services/statements.service.js';

const LEASE = 120_000;
const PERIOD = 250;
const MAX_DISCOVERY_JOBS = 1;
const BILL_MATCH_BATCH = 25;
const DOCUMENT_FAILURE = 'Document processing failed. Retry or review the original.';
type WorkOptions = { waitMs?: number; deletion?: boolean; worker?: boolean; upload?: boolean };

function pendingReceipt(): Filter<CaptureDoc> {
  return {
    kind: 'image', status: { $in: ['done', 'no_transaction', 'failed'] }, itrForward: true, storageKey: { $type: 'string' },
    $or: [{ itrForwardAfter: { $exists: false } }, { itrForwardAfter: { $lte: new Date() } }],
  };
}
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
    private readonly documents?: DocumentsService,
    private readonly corroboration?: StatementCorroboration,
    private readonly invoices?: InvoiceSearchService,
    private readonly receipts?: { captures: Collection<CaptureDoc>; blobs: BlobStore; transactions: TransactionCollection },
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

  /** Match this FY again once the bills queued for reading are done: one pass for the batch, not one per bill. */
  private async markReconcile(userId: string, fy: string) {
    if (this.reconcile) await this.c.work.updateOne({ userId }, { $addToSet: { reconcileFys: fy }, $inc: { reconcileRevision: 1 } });
  }

  /**
   * For long jobs: true once a user request is waiting for this user's lease, so the job stops at a safe point
   * and the request doesn't time out. Checks the database at most twice a second.
   */
  private yielder(userId: string) {
    let checkedAt = 0;
    let wanted = false;
    return async () => {
      if (wanted || Date.now() - checkedAt < 500) return wanted;
      checkedAt = Date.now();
      wanted = Boolean(await this.c.work.findOne({ userId, wantedUntil: { $gt: checkedAt } }, { projection: { _id: 1 } }));
      return wanted;
    };
  }

  /** Queues the user for the worker (used when another module adds bill candidates). */
  async wake(userId: string, fy?: string) {
    await this.ensure(userId);
    if (fy) await this.markReconcile(userId, fy);
  }

  private async ensure(userId: string) {
    await this.c.work.updateOne({ userId }, {
      $setOnInsert: { _id: userId, userId, lastWorkedAt: 0 },
    }, { upsert: true }).catch((error) => { if (error?.code !== 11000) throw error; });
  }

  /** Store document batches while processing continues. Account deletion waits for both leases. */
  async upload<T>(userId: string, fn: (signal: AbortSignal) => Promise<T>, waitMs: number): Promise<T> {
    return this.withLease(userId, fn, { waitMs, upload: true });
  }

  async handle<T>(userId: string, fn: (signal: AbortSignal) => Promise<T>, options: Omit<WorkOptions, 'upload'> = {}): Promise<T> {
    return this.withLease(userId, fn, options);
  }

  private async withLease<T>(userId: string, fn: (signal: AbortSignal) => Promise<T>, options: WorkOptions): Promise<T> {
    if (!options.deletion && !(await this.accountExists(userId))) throw new ApiError('AUTHENTICATION_REQUIRED');
    await this.ensure(userId);
    const deadline = Date.now() + (options.waitMs ?? 0);
    const lease = randomUUID();
    const leaseKey = options.upload ? 'uploadLease' : 'lease';
    const expiryKey = options.upload ? 'uploadLeaseUntil' : 'leaseUntil';
    const owner = { userId, [leaseKey]: lease };
    const signal = new AbortController();
    // A waiting user request asks the worker not to start this user's next document,
    // so the request gets the lease as soon as the current document finishes.
    const waiting = !options.worker && !options.upload && deadline > Date.now();
    if (waiting) await this.c.work.updateOne({ userId }, { $max: { wantedUntil: deadline } });
    let claimed = false;
    let renew: NodeJS.Timeout | undefined;
    try {
      try {
        for (;;) {
          const now = Date.now();
          const result = await this.c.work.updateOne({
            userId, ...(options.deletion ? {} : { deleting: { $ne: true } }),
            $and: [
              { $or: [{ [expiryKey]: { $exists: false } }, { [expiryKey]: { $lte: now } }] },
              ...(options.worker ? [{ $or: [{ wantedUntil: { $exists: false } }, { wantedUntil: { $lte: now } }] }] : []),
              ...(options.deletion ? [{ $or: [{ uploadLeaseUntil: { $exists: false } }, { uploadLeaseUntil: { $lte: now } }] }] : []),
            ],
          }, { $set: { [leaseKey]: lease, [expiryKey]: now + LEASE, ...(options.worker ? { lastWorkedAt: now } : {}) } });
          claimed = result.matchedCount > 0;
          if (claimed) break;
          if (now >= deadline) {
            throw new ApiError('RESOURCE_CONFLICT', options.upload
              ? 'Another ITR upload is already in progress. Try again shortly.'
              : 'ITR work is already in progress. Try again shortly.');
          }
          await sleep(100);
        }
      } finally {
        if (waiting) await this.c.work.updateOne({ userId, wantedUntil: { $lte: deadline } }, { $unset: { wantedUntil: '' } });
      }
      renew = setInterval(() => {
        void this.c.work.updateOne({
          ...owner, ...(options.deletion || options.upload ? {} : { deleting: { $ne: true } }),
        }, { $set: { [expiryKey]: Date.now() + LEASE } }).then((result) => {
          if (!result.matchedCount) signal.abort(new Error('The ITR lease ended.'));
        }).catch(() => signal.abort(new Error('The ITR lease could not be renewed.')));
      }, LEASE / 4);
      renew.unref();
      if (!options.deletion && !(await this.accountExists(userId))) {
        throw new ApiError('AUTHENTICATION_REQUIRED');
      }
      return await fn(signal.signal);
    } finally {
      clearInterval(renew);
      if (claimed) await this.c.work.updateOne(owner, { $unset: { [leaseKey]: '', [expiryKey]: '' } });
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
    const [runs, statements, bills, matching, documents, receipts, reconciling] = await Promise.all([
      this.c.runs.distinct('userId', { active: true, state: { $in: ['discovering', 'running'] } }),
      this.c.statements.distinct('userId', { status: { $in: ['uploaded', 'parsing'] } }),
      this.c.bills.distinct('userId', { status: { $in: ['candidate', 'processing'] }, $or: [{ forceEscalation: { $exists: true } }, { uploadId: { $exists: true } }, { standalone: true }] }),
      this.invoices ? this.c.statements.distinct('userId', { status: 'parsed', $or: [{ matchingPending: true }, { emailSearchStatus: { $in: ['queued', 'searching', 'reading'] } }] }) : [],
      this.documents ? this.c.documents.distinct('userId', { status: { $in: ['uploaded', 'classifying'] } }) : [],
      this.receipts ? this.receipts.captures.distinct('userId', pendingReceipt()) : [],
      this.c.work.distinct('userId', { 'reconcileFys.0': { $exists: true } }),
    ]);
    for (const userId of receipts) if (await this.accountExists(userId)) await this.ensure(userId);
    const pending = [...new Set([...runs, ...statements, ...bills, ...documents, ...matching, ...receipts, ...reconciling])].filter(userId => (this.backoff.get(userId)?.until ?? 0) <= now);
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
    if (this.receipts && this.documents) {
      const { captures, blobs, transactions } = this.receipts;
      const receipt = await captures.findOne({ userId, ...pendingReceipt() }, { sort: { createdAt: 1 } });
      if (receipt) {
        const filter = { userId, _id: receipt._id, itrForward: true };
        await this.processDocument(userId, signal, async () => {
          const txn = receipt.transactionId && await transactions.findOne({ userId, _id: receipt.transactionId }, { projection: { occurredAt: 1 } });
          const document = await this.documents!.importReceipt(receipt, blobs, txn ? txn.occurredAt : receipt.createdAt);
          signal.throwIfAborted();
          await captures.updateOne(filter, { $set: { itrDocumentId: document._id }, $unset: { itrForward: '', itrForwardAfter: '' } });
        }, async (state) => {
          if (state === 'error') {
            logger.warn({ event: 'itr_receipt_import_failed' });
            await captures.updateOne(filter, { $set: { itrForwardAfter: new Date(Date.now() + 60_000) } });
          }
        });
        return true;
      }
    }
    const doc = this.documents && await this.c.documents.findOneAndUpdate(
      { userId, status: { $in: ['uploaded', 'classifying'] } },
      { $set: { status: 'classifying', updatedAt: Date.now() } }, { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
    if (doc) {
      await this.processDocument(userId, signal, () => this.documents!.dispatch(doc, signal), (state, message) =>
        this.documents!.stage(userId, doc._id, state === 'retry' ? 'uploaded' : 'error', message));
      return true;
    }
    const statement = await this.c.statements.findOneAndUpdate(
      { userId, status: { $in: ['uploaded', 'parsing'] } },
      { $set: { status: 'parsing', updatedAt: Date.now() } }, { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
    if (statement) {
      await this.processDocument(userId, signal, async () => {
        await this.documents?.stageStatement(userId, statement._id, 'extracting');
        await this.statements.process(statement, signal, this.documents
          ? status => this.documents!.stageStatement(userId, statement._id, status) : undefined);
        const result = await this.c.statements.findOne({ userId, _id: statement._id });
        if (result?.status === 'parsed' && !this.invoices) await this.settle(userId, result.fy, signal);
        if (result && result.status !== 'parsed') await this.documents?.stageStatement(userId, statement._id,
          result.status === 'error' ? 'error' : 'needs_review', result.error);
      }, async (state, message) => {
        await this.c.statements.updateOne({ userId, _id: statement._id, status: 'parsing' }, {
          $set: { status: state === 'retry' ? 'uploaded' : 'error', error: message, updatedAt: Date.now() },
          ...(state === 'retry' ? {} : { $unset: { password: '' } }),
        });
        await this.documents?.stageStatement(userId, statement._id, state === 'retry' ? 'extracting' : 'error', message);
      });
      return true;
    }
    if (this.invoices && this.corroboration) {
      const pending = await this.c.statements.findOne({
        userId, status: 'parsed', $or: [{ matchingPending: true }, { emailSearchStatus: { $in: ['queued', 'searching'] } }],
      }, { sort: { matchingPending: -1, createdAt: 1 } });
      if (pending) {
        const filter = { userId, _id: pending._id };
        const shouldYield = this.yielder(userId);
        // Ready saved-mail bills can match before Gmail. Raw candidates are read after the search.
        if (!pending.matchingPending && !pending.savedSearchPending && pending.gmailSearchConsent
          && !pending.gmailBatch && pending.emailSearchAfter === undefined && await this.reconcileNext(userId, signal)) return true;
        await this.processDocument(userId, signal, async () => {
          if (pending.matchingPending) {
            if (pending.matchingStage !== 'matching') {
              await this.documents?.stageStatement(userId, pending._id, 'crosscheck');
              const rows = await this.c.rows.find({ userId, statementId: pending._id }).sort({ rowIndex: 1 }).toArray();
              await this.corroboration!.run(pending, rows, signal);
              await this.c.statements.updateOne(filter, { $set: { matchingStage: 'matching', updatedAt: Date.now() } });
              return;
            }
            await this.documents?.stageStatement(userId, pending._id, 'matching');
            await this.reconcile?.(userId, pending.fy, signal);
            if (pending.verification?.status === 'verified') await this.invoices!.queue(pending, { gmail: pending.gmailSearchConsent });
            else await this.documents?.stageStatement(userId, pending._id, 'needs_review');
            await this.c.statements.updateOne(filter, { $set: { updatedAt: Date.now() }, $unset: { matchingPending: '', matchingStage: '', matchingError: '' } });
          } else if (pending.savedSearchPending) {
            await this.invoices!.stored(pending, signal, shouldYield);
          } else {
            await this.invoices!.remoteBatch(pending, signal, shouldYield);
          }
        }, async (state, message) => {
          if (state === 'retry') return;
          const detail = message === DOCUMENT_FAILURE ? undefined : message;
          if (pending.matchingPending) {
            const error = detail ?? (pending.matchingStage === 'matching' ? 'Matching existing bills failed.' : 'Cross-checking statement payments failed.');
            await this.c.statements.updateOne(filter, {
              $set: { matchingError: error, matchingStage: pending.matchingStage ?? 'checking', updatedAt: Date.now() },
              $unset: { matchingPending: '' },
            });
            await this.documents?.stageStatement(userId, pending._id, 'needs_review', error);
          } else {
            const error = detail ?? (pending.savedSearchPending ? 'Saved mail could not be searched.' : 'Gmail could not be searched.');
            await this.c.statements.updateOne(filter, {
              $set: { emailSearchStatus: 'failed', emailSearchError: error, updatedAt: Date.now() },
            });
            await this.documents?.stageStatement(userId, pending._id, 'needs_review', error);
          }
        });
        return true;
      }
    }
    const finishing = this.invoices && await this.c.statements.findOne({ userId, status: 'parsed', emailSearchStatus: 'reading' },
      { sort: { createdAt: 1 } });
    if (finishing && (finishing.billsReadSinceMatch ?? 0) >= BILL_MATCH_BATCH) {
      const years = await this.c.bills.distinct('fy', { userId, statementSearchIds: finishing._id });
      if (await this.reconcileNext(userId, signal, years)) return true;
      await this.c.statements.updateOne({ userId, _id: finishing._id }, { $unset: { billsReadSinceMatch: '' } });
    }
    const bill = await this.c.bills.findOneAndUpdate(
      { userId, ...(finishing ? { statementSearchIds: finishing._id } : {}), $or: [{ uploadId: { $exists: true } }, { standalone: true }, { forceEscalation: { $exists: true } }, ...(run?.state === 'running' ? [{ runId: run._id }] : [])],
        status: { $in: ['candidate', 'processing'] } },
      { $set: { status: 'processing', updatedAt: Date.now() } }, { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
    if (bill) {
      const yieldRequest = new AbortController();
      const shouldYield = this.yielder(userId);
      const timer = setInterval(() => {
        void shouldYield().then(wanted => {
          if (wanted) yieldRequest.abort();
        }).catch(() => undefined);
      }, 500);
      timer.unref();
      const extractionSignal = AbortSignal.any([signal, yieldRequest.signal]);
      try {
        await this.processDocument(userId, extractionSignal, async () => {
          if (bill.uploadId) await this.documents?.stage(userId, bill.uploadId, 'extracting');
          const batch = !!(this.reconcile && bill.standalone && !bill.uploadId);
          if (batch) await this.markReconcile(userId, bill.fy);
          await this.bills.process(bill, extractionSignal, { deferDedupe: batch });
          if (finishing && batch) {
            await this.c.statements.updateOne({ userId, _id: finishing._id }, { $inc: { billsReadSinceMatch: 1 } });
          }
          if (bill.uploadId) {
            await this.documents?.stage(userId, bill.uploadId, 'matching');
            await this.settle(userId, bill.fy, signal);
            await this.documents?.refreshBills(userId, bill.uploadId);
          }
        }, async (state, message) => {
          await this.c.bills.updateOne({ userId, _id: bill._id, status: 'processing' }, {
            $set: { status: state === 'retry' ? 'candidate' : 'error', error: message, updatedAt: Date.now() },
            ...(state === 'retry' ? {} : { $unset: { password: '', forceEscalation: '' } }),
          });
          if (bill.uploadId) await this.documents?.stage(userId, bill.uploadId, state === 'retry' ? 'extracting' : 'error', message);
        });
      } finally {
        clearInterval(timer);
      }
      return true;
    }
    if (finishing) {
      const years = await this.c.bills.distinct('fy', { userId, statementSearchIds: finishing._id });
      if (await this.reconcileNext(userId, signal, years)) return true;
      await this.c.statements.updateOne({ userId, _id: finishing._id }, {
        $set: { emailSearchStatus: 'complete', updatedAt: Date.now() },
        $unset: { gmailSearchConsent: '', searchPhaseStartedAt: '', billsReadSinceMatch: '' },
      });
      const error = finishing.matchingError ?? (finishing.corroborationConflicts
        ? 'One or more payments conflict with SMS, email or manual records.' : undefined);
      await this.documents?.stageStatement(userId, finishing._id, error ? 'needs_review' : 'ready', error);
      return true;
    }
    if (await this.reconcileNext(userId, signal)) return true;
    if (run?.state === 'running') {
      const completed = await this.c.runs.updateOne({ userId, _id: run._id, state: 'running' }, {
        $set: { active: false, state: 'completed', finishedAt: Date.now(), updatedAt: Date.now() },
      });
      if (completed.modifiedCount) await this.settle(userId, run.fy, signal);
      return completed.modifiedCount > 0;
    }
    return false;
  }

  private async reconcileNext(userId: string, signal: AbortSignal, years?: string[]) {
    if (!this.reconcile) return false;
    const entry = await this.c.work.findOne({ userId, 'reconcileFys.0': { $exists: true } }, { projection: { reconcileFys: 1, reconcileRevision: 1 } });
    const fy = entry?.reconcileFys?.find(year => !years || years.includes(year));
    if (!fy) return false;
    // Retain the work if more bills arrive during this pass.
    const marker = { userId, reconcileRevision: entry?.reconcileRevision ?? { $exists: false } };
    await this.processDocument(userId, signal, async () => {
      await this.bills.dedupe(userId, fy);
      await this.reconcile!(userId, fy, signal);
      signal.throwIfAborted();
      await this.c.work.updateOne(marker, { $pull: { reconcileFys: fy } });
    }, async (state, message) => {
      if (state === 'retry') return;
      const related = (await this.c.bills.distinct('statementSearchIds', { userId, fy, statementSearchIds: { $exists: true } }))
        .filter((id): id is string => typeof id === 'string');
      const error = message === DOCUMENT_FAILURE ? 'Matching newly found bills failed.' : message;
      await this.c.statements.updateMany({ userId, _id: { $in: related }, emailSearchStatus: { $in: ['queued', 'searching', 'reading'] } },
        { $set: { matchingError: error, updatedAt: Date.now() } });
      await this.c.work.updateOne(marker, { $pull: { reconcileFys: fy } });
    });
    return true;
  }

  private async discover(run: Run, signal: AbortSignal) {
    const { _id, userId } = run;
    const settings = await this.bills.settings(userId);
    const filter = { userId, _id, state: 'discovering' as const };
    let scanned = 0;
    try {
      const mailboxes = new Map<string, ItrMailboxSearch>();
      const report = (result: ItrMailboxSearch) => {
        if (mailboxes.get(result.accountId)?.status !== 'failed') mailboxes.set(result.accountId, result);
      };
      for await (const ref of this.email.search(userId, discoveryQuery(run.fy, settings.senderDomains, run.query), run.accountIds, { report, signal })) {
        signal.throwIfAborted();
        if (!(await this.c.runs.findOne(filter, { projection: { _id: 1 } }))) return;
        try {
          await discoverCandidate(this.c, this.email, run, ref, settings, signal);
        } catch (error) {
          signal.throwIfAborted();
          report(mailboxFailure(ref, error));
        }
        scanned++;
        if (scanned % 10 === 0) await this.c.runs.updateOne(filter, { $max: { emailsScanned: scanned } });
      }
      const reports = [...mailboxes.values()];
      const allFailed = !scanned && reports.length > 0 && reports.every(result => result.status === 'failed');
      await this.c.runs.updateOne(filter, { $set: {
        state: allFailed ? 'failed' : 'running', active: !allFailed, discovered: !allFailed,
        emailsScanned: scanned, mailboxes: reports, updatedAt: Date.now(),
        ...(allFailed ? { error: 'The connected mailboxes could not be searched.', finishedAt: Date.now() } : {}),
      } });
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
      await failure('error', message ?? DOCUMENT_FAILURE);
    }
  }
}
