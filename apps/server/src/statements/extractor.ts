import { randomUUID } from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import { extractText, getDocumentProxy } from 'unpdf';
import { logger } from '../brainer/observe.js';
import { isPdfPasswordError, renderPdfPage } from '../email/services/document.service.js';
import type { BlobStore } from '../shared/blob-store.js';
import { AiPausedError } from '../shared/ai-credits.js';
import { isTransientAi, type ChunkInput, type StatementAi } from './ai.js';
import {
  checkTotals, chunkPages, disagreements, mergeMeta, normaliseRows, groundForeign, readingProblems, rupees,
  type ChunkRead, type Row, type StatementMeta, type Totals,
} from './reader.js';

export type ExtractionStatus = 'queued' | 'reading' | 'verified' | 'needs_review' | 'needs_password' | 'failed';

export type Extraction = {
  status: ExtractionStatus;
  pagesTotal: number | null;
  pagesRead: number;
  rowCount: number;
  flaggedRows: number;
  meta: StatementMeta | null;
  totals: Omit<Totals, 'problems'> | null;
  /** Everything the checks could not confirm, in plain words. */
  problems: string[];
  error: string | null;
  /** Times the job had to wait for the AI service (rate limits, outages); never counted as failed tries. */
  waits: number;
  /** Set once the whole statement was re-read because the totals did not reconcile. */
  fullReread: boolean;
  claimToken: string | null;
  claimUntil: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  updatedAt: Date;
};

export interface StatementDoc {
  _id: string;
  userId: string;
  filename: string;
  sizeBytes: number;
  saved: boolean;
  createdAt: Date;
  /** Password that opened the PDF, encrypted; set when the user typed it. */
  password?: { iv: string; tag: string; ciphertext: string } | null;
  extraction?: Extraction;
  /** The saved account the user chose; without it the account is matched from what the statement prints. */
  financeAccountId?: string | null;
}

export type StoredRow = Row & {
  _id: string;
  userId: string;
  statementId: string;
  index: number;
  /** Why this row could not be confirmed; empty when it passed every check. */
  flags: string[];
};

type ChunkDoc = {
  _id: string;
  userId: string;
  statementId: string;
  index: number;
  pages: number[];
  read: ChunkRead | null;
  rows: Row[];
  rowFlags: string[][];
  problems: string[];
  calls: number;
  createdAt: Date;
};

export type StatementCollections = {
  documents: Collection<StatementDoc>;
  rows: Collection<StoredRow>;
  chunks: Collection<ChunkDoc>;
};

export async function statementCollections(db: Db): Promise<StatementCollections> {
  const c = {
    documents: db.collection<StatementDoc>('statement_uploads'),
    rows: db.collection<StoredRow>('statement_rows'),
    chunks: db.collection<ChunkDoc>('statement_chunks'),
  };
  await Promise.all([
    c.documents.createIndex({ 'extraction.status': 1, 'extraction.claimUntil': 1 }),
    c.rows.createIndex({ statementId: 1, index: 1 }),
    c.rows.createIndex({ userId: 1, date: 1 }),
    c.chunks.createIndex({ statementId: 1, index: 1 }),
  ]);
  return c;
}

export const storageKey = (id: string) => `statements/${id}.pdf`;
export const freshExtraction = (): Extraction => ({
  status: 'queued', pagesTotal: null, pagesRead: 0, rowCount: 0, flaggedRows: 0, meta: null, totals: null, problems: [], error: null,
  waits: 0, fullReread: false, claimToken: null, claimUntil: null, startedAt: null, finishedAt: null, updatedAt: new Date(),
});

const LEASE_MS = 10 * 60_000;
/** Re-reads with the stronger model after the two first readings, per chunk. */
const MAX_REREADS = 3;
/** Pages with fewer visible characters than this are treated as scanned and read from an image. */
const MIN_TEXT_CHARS = 40;

class Locked extends Error {}
/** The AI service is unavailable for now: the job waits and resumes without losing work. */
class Wait extends Error {}

type ChunkResult = { read: ChunkRead | null; rows: Row[]; rowFlags: string[][]; problems: string[]; calls: number };
type Reading = { read: ChunkRead | null; rows: Row[]; problems: string[] };

export class StatementExtractor {
  constructor(
    private readonly c: StatementCollections,
    private readonly blobs: BlobStore,
    private readonly ai: StatementAi,
    private readonly passwords: (userId: string, doc: StatementDoc) => Promise<string[]>,
    /** Called once a statement has been read, with its final state. */
    private readonly onRead: (doc: StatementDoc) => Promise<void> = async () => undefined,
    private readonly aiPaused: () => Promise<boolean> = async () => false,
  ) {}

  /** Opens a PDF with no password, then each candidate. undefined: still locked. */
  static async open(bytes: Buffer, passwords: string[]) {
    for (const password of [undefined, ...passwords]) {
      try {
        return await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0, ...(password ? { password } : {}) });
      } catch (error) {
        if (!isPdfPasswordError(error)) throw error;
      }
    }
    return undefined;
  }

  /** Claims and reads one statement. false when there is nothing to do. */
  async runOnce(): Promise<boolean> {
    if (await this.aiPaused()) return false;
    const token = randomUUID();
    const now = new Date();
    const doc = await this.c.documents.findOneAndUpdate(
      {
        saved: true, 'extraction.status': { $in: ['queued', 'reading'] },
        $or: [{ 'extraction.claimUntil': null }, { 'extraction.claimUntil': { $lte: now } }],
      },
      {
        $set: {
          'extraction.status': 'reading', 'extraction.claimToken': token, 'extraction.claimUntil': new Date(Date.now() + LEASE_MS),
          'extraction.updatedAt': now,
        },
      },
      { sort: { 'extraction.updatedAt': 1 }, returnDocument: 'after' },
    );
    if (!doc) return false;
    const set = (fields: Partial<Extraction>) => this.c.documents.updateOne(
      { _id: doc._id, 'extraction.claimToken': token },
      { $set: Object.fromEntries(Object.entries({ ...fields, updatedAt: new Date() }).map(([k, v]) => [`extraction.${k}`, v])) },
    );
    try {
      await this.read(doc, set);
    } catch (error) {
      if (error instanceof AiPausedError) {
        // Pages already read are kept; the rest continues when AI is back.
        await set({ status: 'queued', claimToken: null, claimUntil: error.retryAfterMs ? new Date(Date.now() + error.retryAfterMs) : null, error: error.message });
      } else if (error instanceof Wait) {
        const waits = (doc.extraction?.waits ?? 0) + 1;
        await set({ waits, claimToken: null, claimUntil: new Date(Date.now() + Math.min(30, 2 ** Math.min(waits, 5)) * 60_000), error: `Waiting for the AI service: ${error.message}` });
      } else if (error instanceof Locked) {
        await set({ status: 'needs_password', claimToken: null, claimUntil: null, error: 'The PDF is password protected.', finishedAt: new Date() });
      } else {
        const message = error instanceof Error ? error.message.slice(0, 300) : 'Reading failed';
        logger.warn({ event: 'statement_extract_failed', statementId: doc._id, reason: message });
        await set({ status: 'failed', claimToken: null, claimUntil: null, error: message, finishedAt: new Date() });
      }
    }
    return true;
  }

  private async read(doc: StatementDoc, set: (fields: Partial<Extraction>) => Promise<unknown>) {
    const pdf = await StatementExtractor.open(await this.blobs.get(doc.userId, storageKey(doc._id)), await this.passwords(doc.userId, doc));
    if (!pdf) throw new Locked();
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    const scanned = text.map((t) => t.replace(/\s+/g, '').length < MIN_TEXT_CHARS);
    const chunks = chunkPages(text, scanned);
    await set({ pagesTotal: totalPages, error: null, startedAt: doc.extraction?.startedAt ?? new Date() });

    const done = new Map((await this.c.chunks.find({ statementId: doc._id }).toArray()).map((ch) => [ch.index, ch]));
    const pageTexts = (pages: number[]) => new Map(pages.map((p) => [p, text[p - 1]]));
    const input = async (pages: number[], isScanned: boolean): Promise<Omit<ChunkInput, 'tier' | 'variant'>> => ({
      filename: doc.filename,
      totalPages,
      pages,
      text: isScanned ? null : pages.map((p) => `--- page ${p} ---\n${text[p - 1]}`).join('\n\n'),
      images: isScanned ? await Promise.all(pages.map((p) => renderPdfPage(pdf, p))) : [],
    });

    let pagesRead = [...done.values()].reduce((n, ch) => n + ch.pages.length, 0);
    for (const [index, chunk] of chunks.entries()) {
      if (done.has(index)) continue;
      const base = await input(chunk.pages, chunk.scanned);
      const result = await this.readChunk(doc, base, chunk.scanned ? null : pageTexts(chunk.pages));
      const saved: ChunkDoc = { _id: `${doc._id}:${index}`, userId: doc.userId, statementId: doc._id, index, pages: chunk.pages, ...result, createdAt: new Date() };
      await this.c.chunks.replaceOne({ _id: saved._id }, saved, { upsert: true });
      done.set(index, saved);
      pagesRead += chunk.pages.length;
      await set({ pagesRead, claimUntil: new Date(Date.now() + LEASE_MS) });
    }

    let ordered = chunks.map((_, i) => done.get(i)!);
    let rows = ordered.flatMap((ch) => ch.rows);
    let meta = mergeMeta(ordered.flatMap((ch) => (ch.read ? [ch.read] : [])));
    let totals = checkTotals(rows, meta);

    // The totals do not add up: re-read the whole statement once with the stronger model, told by how much it is off.
    if (totals.reconciled === false && !doc.extraction?.fullReread) {
      await set({ fullReread: true });
      const hint = totals.problems[0];
      const reread: ChunkDoc[] = [];
      for (const [index, chunk] of chunks.entries()) {
        const base = await input(chunk.pages, chunk.scanned);
        const r = await this.reread(doc, base, chunk.scanned ? null : pageTexts(chunk.pages), [hint, ...ordered[index].problems], null);
        reread.push({ ...ordered[index], read: r.read ?? ordered[index].read, rows: r.read ? r.rows : ordered[index].rows, rowFlags: r.read ? r.rows.map(() => []) : ordered[index].rowFlags, problems: r.problems, calls: ordered[index].calls + 1 });
      }
      const rerows = reread.flatMap((ch) => ch.rows);
      const remeta = mergeMeta(reread.flatMap((ch) => (ch.read ? [ch.read] : [])));
      const retotals = checkTotals(rerows, remeta);
      if (retotals.reconciled || Math.abs(retotals.differencePaise ?? Infinity) < Math.abs(totals.differencePaise ?? Infinity)) {
        ordered = reread;
        rows = rerows;
        meta = remeta;
        totals = retotals;
        for (const ch of reread) await this.c.chunks.replaceOne({ _id: ch._id }, ch);
      }
    }

    const problems = [...ordered.flatMap((ch) => ch.problems), ...totals.problems];
    if (totals.reconciled === null) {
      problems.push(meta.openingPaise === null && meta.closingPaise === null
        ? 'The opening and closing balances were not found, so the totals could not be checked'
        : `The ${meta.openingPaise === null ? 'opening (previous) balance' : 'closing balance (total due)'} was not found, so the totals could not be checked`);
    }
    // Rows are confirmed by the totals when they reconcile; otherwise every row of a chunk with problems is flagged.
    const flagsFor = (ch: ChunkDoc, i: number) => {
      const own = ch.rowFlags[i] ?? [];
      if (own.length) return own;
      return totals.reconciled ? [] : ch.problems.length ? ['Its pages did not pass every check'] : [];
    };
    const stored: StoredRow[] = [];
    for (const ch of ordered) {
      ch.rows.forEach((row, i) => stored.push({
        ...row, _id: `${doc._id}:${stored.length}`, userId: doc.userId, statementId: doc._id, index: stored.length, flags: flagsFor(ch, i),
      }));
    }
    await this.c.rows.deleteMany({ statementId: doc._id });
    if (stored.length) await this.c.rows.insertMany(stored);
    const { problems: _ignored, ...totalsSummary } = totals;
    const verified = problems.length === 0 && totals.reconciled === true;
    await set({
      status: verified ? 'verified' : 'needs_review', meta, totals: totalsSummary, problems: [...new Set(problems)].slice(0, 50),
      rowCount: stored.length, flaggedRows: stored.filter((r) => r.flags.length).length,
      claimToken: null, claimUntil: null, finishedAt: new Date(), error: null,
    });
    const finished = await this.c.documents.findOne({ _id: doc._id });
    // The reading is saved: a failure in what follows must not mark it as failed.
    if (finished) await this.onRead(finished).catch((error: unknown) => logger.warn({ event: 'statement_after_read_failed', statementId: doc._id, reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
  }

  /** One AI call; transient service errors become Wait, anything else a failed reading with its reason. */
  private async call(doc: StatementDoc, input: ChunkInput, pageTexts: Map<number, string> | null): Promise<Reading> {
    try {
      const read = await this.ai.readChunk(doc.userId, doc._id, input);
      const { rows, problems } = normaliseRows(read, input.pages);
      return { read, rows: groundForeign(rows, pageTexts), problems: [...problems, ...readingProblems(rows, pageTexts)] };
    } catch (error) {
      if (error instanceof AiPausedError) throw error;
      if (isTransientAi(error)) throw new Wait(error instanceof Error ? error.message.slice(0, 200) : 'unavailable');
      return { read: null, rows: [], problems: [`Reading pages ${input.pages.join(', ')} failed: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}`] };
    }
  }

  /**
   * Two independent readings; accepted when both pass the text checks and list the same rows. Otherwise up to
   * three re-reads with the stronger model, each told what failed; a re-read is accepted when it passes the text
   * checks and agrees with one of the earlier readings. A chunk that never gets a reading is split into single pages.
   */
  private async readChunk(doc: StatementDoc, base: Omit<ChunkInput, 'tier' | 'variant'>, pageTexts: Map<number, string> | null): Promise<ChunkResult> {
    const [a, b] = await Promise.all([
      this.call(doc, { ...base, tier: 'medium', variant: 'a' }, pageTexts),
      this.call(doc, { ...base, tier: 'medium', variant: 'b' }, pageTexts),
    ]);
    let calls = 2;
    const agree = a.read && b.read ? disagreements(a.rows, b.rows) : ['Only one reading succeeded'];
    if (a.read && b.read && !a.problems.length && !b.problems.length && !agree.length) {
      return { read: a.read, rows: a.rows, rowFlags: a.rows.map(() => []), problems: [], calls };
    }
    const earlier = [a, b].filter((r) => r.read);
    let best: Reading | null = earlier.sort((x, y) => x.problems.length - y.problems.length)[0] ?? null;
    let bestProblems = best ? [...best.problems, ...agree] : [...a.problems, ...b.problems];
    const r = await this.reread(doc, base, pageTexts, [...new Set([...a.problems, ...b.problems, ...(a.read && b.read ? agree : [])])], earlier);
    calls += r.calls;
    if (r.read && (!r.problems.length || r.problems.length < bestProblems.length)) {
      best = r;
      bestProblems = r.problems;
    }

    if (!best?.read) {
      if (base.pages.length > 1) {
        // Too much for one answer (or unreadable together): read page by page.
        const parts: ChunkResult[] = [];
        for (const page of base.pages) {
          const single = await this.readChunk(doc, { ...base, pages: [page], text: base.text === null ? null : `--- page ${page} ---\n${pageTexts?.get(page) ?? ''}`, images: base.images.length ? [base.images[base.pages.indexOf(page)]] : [] }, pageTexts && new Map([[page, pageTexts.get(page)!]]));
          parts.push(single);
        }
        const reads = parts.flatMap((p) => (p.read ? [p.read] : []));
        return {
          read: reads.length ? { ...reads[0], ...mergeChunkReads(reads) } : null,
          rows: parts.flatMap((p) => p.rows),
          rowFlags: parts.flatMap((p) => p.rowFlags),
          problems: parts.flatMap((p) => p.problems),
          calls: calls + parts.reduce((n, p) => n + p.calls, 0),
        };
      }
      return { read: null, rows: [], rowFlags: [], problems: bestProblems.length ? bestProblems : [`Page ${base.pages[0]} could not be read`], calls };
    }
    const rowFlags = best.rows.map((row) => rowProblems(row, best!, pageTexts, earlier.filter((e) => e !== best)));
    return { read: best.read, rows: best.rows, rowFlags, problems: [...new Set(bestProblems)], calls };
  }

  private async reread(doc: StatementDoc, base: Omit<ChunkInput, 'tier' | 'variant'>, pageTexts: Map<number, string> | null, problems: string[], earlier: Reading[] | null) {
    let last: Reading = { read: null, rows: [], problems };
    let calls = 0;
    for (let attempt = 0; attempt < MAX_REREADS; attempt++) {
      const r = await this.call(doc, { ...base, tier: 'high', variant: 'a', problems: last.problems.length ? last.problems : problems }, pageTexts);
      calls++;
      const agreesWith = !earlier?.length || earlier.some((e) => disagreements(r.rows, e.rows).length === 0);
      const own = r.read && !agreesWith && earlier?.length
        ? [...r.problems, 'This re-reading does not match either earlier reading']
        : r.problems;
      if (r.read && !own.length) return { ...r, calls };
      if (r.read && (!last.read || own.length <= last.problems.length)) last = { ...r, problems: own };
      else if (!last.read) last = { read: null, rows: [], problems: r.problems };
    }
    return { ...last, calls };
  }
}

function mergeChunkReads(reads: ChunkRead[]): Omit<ChunkRead, 'kind' | 'rows'> & { rows: ChunkRead['rows'] } {
  const first = <K extends keyof ChunkRead>(key: K) => reads.map((r) => r[key]).find((v) => v !== null) ?? null;
  return {
    institution: first('institution') as string | null, accountLast4: first('accountLast4') as string | null,
    periodFrom: first('periodFrom') as string | null, periodTo: first('periodTo') as string | null,
    openingBalance: first('openingBalance') as number | null, closingBalance: first('closingBalance') as number | null,
    rows: reads.flatMap((r) => r.rows),
  };
}

/** Row-level reasons: amount not printed on its page, or missing from every other reading. */
function rowProblems(row: Row, reading: Reading, pageTexts: Map<number, string> | null, others: Reading[]): string[] {
  const flags: string[] = [];
  const mention = reading.problems.find((p) => p.includes(`"${row.narration.slice(0, 50)}" (${row.date})`) && p.startsWith(`Amount ${rupees(row.amountPaise)}`));
  if (pageTexts && mention) flags.push(`The amount ${rupees(row.amountPaise)} is not printed on page ${row.page}`);
  if (others.length && others.every((o) => !o.rows.some((r) => r.date === row.date && r.amountPaise === row.amountPaise && r.direction === row.direction))) {
    flags.push('The other reading of this page does not have this row');
  }
  return flags;
}
