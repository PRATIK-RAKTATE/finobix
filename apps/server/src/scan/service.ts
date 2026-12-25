import { randomUUID } from 'node:crypto';
import type { Collection, Filter } from 'mongodb';
import { MATCH_VERSION } from '../mail/match-index.js';
import type { MailCollections, MailMessage } from '../mail/models.js';
import { MAX_ATTEMPTS } from '../mail/pipeline.service.js';
import { TEXT_VERSION, type MailStore } from '../mail/store.service.js';
import { looksLikePayment } from '../mail/text.js';
import { AiPausedError } from '../shared/ai-credits.js';
import type { BillMatcher } from '../statements/bill-matcher.js';
import type { StatementCollections, StatementDoc } from '../statements/extractor.js';
import { ApiError } from '../shared/http.js';
import { SCAN_STEPS, type RereadReason, type ScanDoc, type ScanStep, type StatementSnapshot } from './models.js';

/** A tick's hold on a scan; a killed worker's scan (e.g. during a deploy) resumes after it. Ticks are ~20 s. */
const LEASE_MS = 2 * 60_000;
/** Long enough for one statement's matching (AI per charge): the search step extends the hold to this. */
const MATCH_LEASE_MS = 30 * 60_000;
/** One tick of the rebuild step works this long at most, then hands the loop to the next user. */
const TICK_MS = 20_000;
/** Mails rebuilt at once: each waits on R2 and MongoDB, so they run side by side. */
const REBUILD_BATCH = 50;
const LOG_KEEP = 100;
const READ_STATUSES = ['verified', 'needs_review'];

/**
 * Why a stored mail should be read by the AI again after its text was rebuilt, or null.
 * Mail the user marked as not financial is never re-read.
 */
export function rereadReason(doc: Pick<MailMessage, 'isFinance' | 'userCorrected' | 'extract' | 'attachments'>, old: string, text: string): RereadReason | null {
  if (doc.userCorrected && doc.isFinance === false) return null;
  if (!doc.isFinance) return looksLikePayment(text, doc.attachments.map((a) => a.filename)) ? 'payment_in_non_finance' : null;
  const e = doc.extract;
  if (!e) return 'never_read';
  if (e.amountPaise === null && !e.foreignAmount) return 'no_amount';
  if (!e.amountGrounded && !e.fromImages) return 'amount_not_in_text';
  if (e.attachmentsRead.length) return 'attachments_cut';
  if (text.length > old.length * 2 + 200) return 'more_text';
  return null;
}

type Deps = {
  scans: Collection<ScanDoc>;
  mail: { c: MailCollections; store: MailStore };
  statements: { c: StatementCollections; matcher: Pick<BillMatcher, 'matchStatement' | 'coverage' | 'aiPaused'> };
};

const freshSteps = (): ScanDoc['steps'] =>
  Object.fromEntries(SCAN_STEPS.map((s) => [s, { status: 'waiting', startedAt: null, finishedAt: null }])) as ScanDoc['steps'];

/**
 * Advanced scanning: re-runs the mail → bill → statement-row path for one user's existing data
 * with the current rules, without downloading mail again.
 *
 * 1. baseline      bill coverage of every read statement, before anything changes
 * 2. rebuild_text  rebuilds each stored mail's text from its stored HTML; mail that now shows a payment,
 *                  or whose amount was missing or cut short, goes back to the AI reader
 * 3. ai            waits for the mail pipeline to sort, read and post that mail, and to index it again
 * 4. search        matches every read statement's charges against mail again, one statement per tick
 * 5. report        bill coverage again, to compare with the baseline
 *
 * Every step is resumable and safe to run twice; a lease keeps one worker per user.
 */
export class AdvancedScan {
  constructor(private readonly d: Deps) {}

  /** Read-only counts shown before a scan starts. */
  async plan(userId: string) {
    const m = this.d.mail.c.messages;
    const [mails, toRebuild, notFinance, financeNoAmount, financeWithAttachments, statements] = await Promise.all([
      m.countDocuments({ userId }),
      m.countDocuments({ userId, textVersion: { $ne: TEXT_VERSION } }),
      m.countDocuments({ userId, isFinance: false, userCorrected: { $ne: true } }),
      m.countDocuments({ userId, isFinance: true, $or: [{ extract: null }, { 'extract.amountGrounded': false }] }),
      m.countDocuments({ userId, isFinance: true, 'extract.attachmentsRead.0': { $exists: true } }),
      this.readStatements(userId),
    ]);
    const debitRows = await this.d.statements.c.rows.countDocuments({ userId, statementId: { $in: statements.map((s) => s._id) }, direction: 'debit' });
    return { mails, toRebuild, notFinance, financeNoAmount, financeWithAttachments, statements: statements.length, debitRows };
  }

  /** What the page shows: the scan, live pipeline counts and each statement's coverage. */
  async view(userId: string) {
    const scan = await this.d.scans.findOne({ _id: userId }, { projection: { leaseToken: 0 } });
    const [mail, statements, plan] = await Promise.all([
      this.mailQueue(userId),
      this.liveStatements(userId, scan),
      scan?.status === 'running' ? null : this.plan(userId),
    ]);
    return { scan, mail, statements, plan };
  }

  async start(userId: string) {
    const now = new Date();
    const doc: ScanDoc = {
      _id: userId, userId, status: 'running', step: 'baseline', steps: freshSteps(),
      counts: { rebuilt: 0, textChanged: 0, rebuildFailed: 0, reread: {}, statementsMatched: 0, statementsFailed: 0 },
      searchQueue: null, baseline: [], after: [], log: [{ at: now, message: 'Scan started.' }], error: null,
      startedAt: now, updatedAt: now, finishedAt: null, leaseUntil: null, leaseToken: null,
    };
    // Replaces a finished scan; a running one is left alone.
    const result = await this.d.scans.replaceOne({ _id: userId, status: { $ne: 'running' } }, doc, { upsert: true }).catch((error: unknown) => {
      if ((error as { code?: number })?.code === 11000) return null;
      throw error;
    });
    if (!result) throw new ApiError('RESOURCE_CONFLICT', 'A scan is already running.');
    return doc;
  }

  async stop(userId: string) {
    const now = new Date();
    const r = await this.d.scans.updateOne({ _id: userId, status: 'running' }, {
      $set: { status: 'stopped', finishedAt: now, updatedAt: now },
      $push: { log: { $each: [{ at: now, message: 'Stopped. Mail already queued for the AI is still read by the normal pipeline.' }], $slice: -LOG_KEEP } },
    });
    if (!r.matchedCount) throw new ApiError('RESOURCE_CONFLICT', 'No scan is running.');
  }

  /** Advances one running scan by one chunk; false when there was nothing to do right now. */
  async tickOnce(): Promise<boolean> {
    const now = new Date();
    const token = randomUUID();
    const scan = await this.d.scans.findOneAndUpdate(
      {
        status: 'running',
        $or: [
          { leaseUntil: null },
          { leaseUntil: { $lte: now } },
          // Only statement matching holds a scan longer than a tick; a longer hold elsewhere is stale (an older server's).
          { step: { $ne: 'search' }, leaseUntil: { $gt: new Date(now.getTime() + LEASE_MS) } },
        ],
      },
      { $set: { leaseUntil: new Date(now.getTime() + LEASE_MS), leaseToken: token } },
      { sort: { updatedAt: 1 }, returnDocument: 'after' },
    );
    if (!scan) return false;
    const mine = { _id: scan._id, leaseToken: token };
    try {
      const worked = await this.advance(scan, mine);
      await this.d.scans.updateOne(mine, { $set: { leaseUntil: null, leaseToken: null, updatedAt: new Date() } });
      return worked;
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 300) : 'Scan step failed';
      const at = new Date();
      await this.d.scans.updateOne({ ...mine, status: 'running' }, {
        $set: { status: 'failed', error: message, finishedAt: at, updatedAt: at, leaseUntil: null, leaseToken: null },
        $push: { log: { $each: [{ at, message: `Failed during ${scan.step}: ${message}` }], $slice: -LOG_KEEP } },
      });
      return true;
    }
  }

  private async advance(scan: ScanDoc, mine: Filter<ScanDoc>): Promise<boolean> {
    const { userId } = scan;
    if (scan.steps[scan.step].status === 'waiting') {
      await this.d.scans.updateOne(mine, { $set: { [`steps.${scan.step}`]: { status: 'running', startedAt: new Date(), finishedAt: null } } });
    }
    switch (scan.step) {
      case 'baseline': {
        const baseline = await this.snapshot(userId);
        await this.d.scans.updateOne(mine, { $set: { baseline } });
        await this.next(scan, mine, `Baseline: ${baseline.length} statements, ${sum(baseline, 'debitRows')} charges, ${sum(baseline, 'withBill')} with a bill, ${sum(baseline, 'withCandidates')} with possible bills.`);
        return true;
      }
      case 'rebuild_text':
        return this.rebuild(scan, mine);
      case 'ai': {
        const q = await this.mailQueue(userId);
        if (q.waitingToSort + q.waitingToRead + q.waitingToPost + q.waitingToIndex > 0) return false;
        await this.next(scan, mine, 'The AI has sorted, read and posted every queued mail, and the mail is indexed for matching.');
        return true;
      }
      case 'search':
        return this.search(scan, mine);
      case 'report': {
        const after = await this.snapshot(userId);
        const at = new Date();
        await this.d.scans.updateOne({ ...mine, status: 'running' }, {
          $set: { after, status: 'done', finishedAt: at, 'steps.report': { status: 'done', startedAt: scan.steps.report.startedAt ?? at, finishedAt: at } },
          $push: { log: { $each: [{ at, message: `Done: ${sum(after, 'withBill')} charges with a bill (was ${sum(scan.baseline, 'withBill')}), ${sum(after, 'withCandidates')} with possible bills (was ${sum(scan.baseline, 'withCandidates')}).` }], $slice: -LOG_KEEP } },
        });
        return true;
      }
    }
  }

  private async next(scan: ScanDoc, mine: Filter<ScanDoc>, message: string) {
    const at = new Date();
    const step = SCAN_STEPS[SCAN_STEPS.indexOf(scan.step) + 1] as ScanStep;
    await this.d.scans.updateOne({ ...mine, status: 'running' }, {
      $set: {
        step,
        [`steps.${scan.step}`]: { status: 'done', startedAt: scan.steps[scan.step].startedAt ?? at, finishedAt: at },
        [`steps.${step}`]: { status: 'running', startedAt: at, finishedAt: null },
      },
      $push: { log: { $each: [{ at, message }], $slice: -LOG_KEEP } },
    });
  }

  /** Rebuilds the text of stored mail in batches (no Gmail, no AI) and queues what should be read again. */
  private async rebuild(scan: ScanDoc, mine: Filter<ScanDoc>): Promise<boolean> {
    const started = Date.now();
    const { userId } = scan;
    while (Date.now() - started < TICK_MS) {
      const current = await this.d.scans.findOne(mine, { projection: { status: 1 } });
      if (current?.status !== 'running') return false;
      const docs = await this.d.mail.c.messages.find({ userId, textVersion: { $ne: TEXT_VERSION } }, { limit: REBUILD_BATCH }).toArray();
      if (!docs.length) {
        const fresh = await this.d.scans.findOne(mine);
        const reread = Object.values(fresh?.counts.reread ?? {}).reduce((n, v) => n + (v ?? 0), 0);
        await this.next(scan, mine, `Rebuilt the text of ${fresh?.counts.rebuilt ?? 0} mails (${fresh?.counts.textChanged ?? 0} changed); ${reread} sent back to the AI reader.`);
        return true;
      }
      const inc: Record<string, number> = {};
      const add = (key: string) => { inc[key] = (inc[key] ?? 0) + 1; };
      await Promise.all(docs.map(async (doc) => {
        try {
          const { changed, text, old } = await this.d.mail.store.rebuildText(doc);
          add('counts.rebuilt');
          if (changed) add('counts.textChanged');
          const reason = rereadReason(doc, old, text);
          if (reason && await this.reread(doc)) add(`counts.reread.${reason}`);
        } catch {
          // A missing R2 body must not stop the scan: the mail keeps its old text.
          await this.d.mail.c.messages.updateOne({ _id: doc._id, userId }, { $set: { textVersion: TEXT_VERSION } });
          add('counts.rebuildFailed');
        }
      }));
      await this.d.scans.updateOne(mine, { $inc: inc, $set: { updatedAt: new Date() } });
    }
    return true;
  }

  /** Sends a finished mail back to the AI reader. Mail still waiting in the pipeline is left where it is. */
  private async reread(doc: MailMessage) {
    const r = await this.d.mail.c.messages.updateOne(
      { _id: doc._id, userId: doc.userId, stage: { $in: ['done', 'extracted'] }, $or: [{ claimUntil: null }, { claimUntil: { $lte: new Date() } }] },
      { $set: { stage: 'classified', attempts: 0, error: null, claimUntil: null, claimToken: null, updatedAt: new Date() } },
    );
    return r.modifiedCount > 0;
  }

  /**
   * Matches every read statement against mail again, one statement per tick. Automatic matching is paused
   * on the server, so this is the user's explicit request (like "Recheck"); their own choices are kept.
   */
  private async search(scan: ScanDoc, mine: Filter<ScanDoc>): Promise<boolean> {
    const { userId } = scan;
    const docs = this.d.statements.c.documents;
    if (!scan.searchQueue) {
      const queue = (await this.readStatements(userId)).map((s) => s._id);
      await this.d.scans.updateOne(mine, { $set: { searchQueue: queue } });
      return true;
    }
    const [statementId, ...rest] = scan.searchQueue;
    if (!statementId) {
      await this.next(scan, mine, `Matched ${scan.counts.statementsMatched} statements again${scan.counts.statementsFailed ? ` (${scan.counts.statementsFailed} failed)` : ''}.`);
      return true;
    }
    const doc = await docs.findOne({ _id: statementId, userId, saved: true, 'extraction.status': { $in: READ_STATUSES } } as Filter<StatementDoc>);
    let message: string | null = null;
    let failed = false;
    if (doc) {
      if (await this.d.statements.matcher.aiPaused()) return false;
      const now = new Date();
      const until = new Date(now.getTime() + MATCH_LEASE_MS);
      await this.d.scans.updateOne(mine, { $set: { leaseUntil: until } });
      await docs.updateOne({ _id: doc._id }, { $set: { 'billMatch.status': 'running', 'billMatch.updatedAt': now, 'billMatch.claimUntil': until } as never });
      try {
        const coverage = await this.d.statements.matcher.matchStatement(doc);
        await docs.updateOne({ _id: doc._id }, {
          $set: { billMatch: { status: 'done', claimUntil: null, ...coverage, error: null, updatedAt: new Date(), finishedAt: new Date() } } as never,
        });
        message = `${doc.filename}: ${coverage.withBill} of ${coverage.debitRows} charges with a bill, ${coverage.withCandidates} with possible bills.`;
      } catch (error) {
        if (error instanceof AiPausedError) {
          // The statement stays first in the queue and is matched when AI is back.
          await docs.updateOne({ _id: doc._id }, { $set: { 'billMatch.status': 'queued', 'billMatch.claimUntil': null } as never });
          return false;
        }
        const reason = error instanceof Error ? error.message.slice(0, 200) : 'Matching failed';
        await docs.updateOne({ _id: doc._id }, {
          $set: { 'billMatch.status': 'done', 'billMatch.claimUntil': null, 'billMatch.error': reason, 'billMatch.finishedAt': new Date() } as never,
        });
        failed = true;
        message = `${doc.filename}: ${reason}`;
      }
    }
    await this.d.scans.updateOne(mine, {
      $set: { searchQueue: rest },
      ...(doc ? { $inc: { [failed ? 'counts.statementsFailed' : 'counts.statementsMatched']: 1 } } : {}),
      ...(message ? { $push: { log: { $each: [{ at: new Date(), message }], $slice: -LOG_KEEP } } } : {}),
    });
    return true;
  }

  private readStatements(userId: string) {
    return this.d.statements.c.documents
      .find({ userId, saved: true, 'extraction.status': { $in: READ_STATUSES } } as Filter<StatementDoc>)
      .sort({ createdAt: 1, _id: 1 })
      .toArray();
  }

  private async mailQueue(userId: string) {
    const m = this.d.mail.c.messages;
    const live = { attempts: { $lt: MAX_ATTEMPTS } };
    const [total, toRebuild, waitingToSort, waitingToRead, waitingToPost, waitingToIndex, failed] = await Promise.all([
      m.countDocuments({ userId }),
      m.countDocuments({ userId, textVersion: { $ne: TEXT_VERSION } }),
      m.countDocuments({ userId, stage: 'stored', ...live }),
      m.countDocuments({ userId, stage: 'classified', ...live }),
      m.countDocuments({ userId, stage: 'extracted', posting: null }),
      m.countDocuments({ userId, $or: [{ match: { $exists: false } }, { 'match.v': { $lt: MATCH_VERSION } }] } as Filter<MailMessage>),
      m.countDocuments({ userId, attempts: { $gte: MAX_ATTEMPTS }, error: { $ne: null } }),
    ]);
    return { total, toRebuild, waitingToSort, waitingToRead, waitingToPost, waitingToIndex, failed };
  }

  private async liveStatements(userId: string, scan: ScanDoc | null) {
    const statements = await this.readStatements(userId);
    const coverage = await this.snapshot(userId, statements);
    const queued = new Set(scan?.status === 'running' ? scan.searchQueue ?? [] : []);
    return coverage.map((s, i) => {
      const bm = (statements[i] as StatementDoc & { billMatch?: { status: string; error: string | null } }).billMatch;
      return { ...s, searchStatus: bm?.status === 'running' ? 'matching' : queued.has(s.statementId) ? 'queued' : bm ? 'done' : 'idle', searchError: bm?.error ?? null };
    });
  }

  /** Bill coverage of each read statement's debit rows. */
  async snapshot(userId: string, given?: StatementDoc[]): Promise<StatementSnapshot[]> {
    const statements = given ?? await this.readStatements(userId);
    const out: StatementSnapshot[] = [];
    for (const s of statements) {
      const rows = await this.d.statements.c.rows.find({ userId, statementId: s._id }).sort({ index: 1 }).toArray();
      const cov = await this.d.statements.matcher.coverage(s._id, rows);
      const meta = s.extraction?.meta ?? null;
      out.push({
        statementId: s._id, filename: s.filename, institution: meta?.institution ?? null, accountLast4: meta?.accountLast4 ?? null,
        periodFrom: meta?.periodFrom ?? null, periodTo: meta?.periodTo ?? null, verified: s.extraction?.status === 'verified',
        debitRows: cov.debitRows, withBill: cov.withBill, withCandidates: cov.withCandidates,
      });
    }
    return out;
  }
}

function sum(list: StatementSnapshot[], key: 'debitRows' | 'withBill' | 'withCandidates') {
  return list.reduce((n, s) => n + s[key], 0);
}
