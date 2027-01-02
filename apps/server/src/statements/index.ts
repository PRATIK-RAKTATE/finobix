import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { MAX_STATEMENT_BYTES } from '@finobix/constants';
import type { StatementBillCoverage, StatementExtraction, StatementRow, StatementRowBill, StatementRowBillSummary, StatementUpload } from '@finobix/contracts';
import express, { type RequestHandler } from 'express';
import type { Db, Filter } from 'mongodb';
import multer from 'multer';
import { z } from 'zod';
import type { AccountsService } from '../accounts/service.js';
import type { FinanceAccountDoc } from '../accounts/models.js';
import type { TransactionDoc } from '../finance/models.js';
import type { TransactionsService } from '../finance/transactions.service.js';
import type { User } from '../auth/index.js';
import { logger } from '../brainer/observe.js';
import type { CryptoService } from '../email/services/crypto.service.js';
import { putImmutable, type BlobStore } from '../shared/blob-store.js';
import { ApiError, decodeCursor, encodeCursor, ok, parse } from '../shared/http.js';
import type { UserDataProvider } from '../shared/user-data.js';
import type { StatementAi } from './ai.js';
import { BillMatcher, SHOW_FROM, billCollections, rowKeys, merchantKeyOf, type RowBill, type RowMatchState, type StatementBillMatch } from './bill-matcher.js';
import { AiPausedError } from '../shared/ai-credits.js';
import type { BillVerifier } from './bill-verify.js';
import { StatementReconciler } from './reconcile.js';
import {
  StatementExtractor, freshExtraction, statementCollections, storageKey,
  type Extraction, type StatementDoc as StatementDocument, type StoredRow,
} from './extractor.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_STATEMENT_BYTES + 1, files: 1, fields: 1, fieldSize: 1024 },
});

const statementId = z.string().regex(/^[0-9a-f]{64}$/);
const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(255).optional(),
}).strict();
const uploadFields = z.object({ filename: z.string().optional() }).strict();
const rowsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(1000),
  cursor: z.coerce.number().int().min(0).optional(),
}).strict();
const addRowsBody = z.object({ rowIndexes: z.array(z.number().int().min(0)).max(1000).optional() }).strict();
const accountBody = z.object({ financeAccountId: z.string().min(1).max(64).nullable() }).strict();
const passwordBody = z.object({ password: z.string().min(1).max(200) }).strict();

function extractionToApi(e: Extraction | undefined): StatementExtraction {
  const x = e ?? freshExtraction();
  return {
    status: x.status, pagesTotal: x.pagesTotal, pagesRead: x.pagesRead, rowCount: x.rowCount, flaggedRows: x.flaggedRows,
    institution: x.meta?.institution ?? null, accountLast4: x.meta?.accountLast4 ?? null, kind: x.meta?.kind ?? null,
    periodFrom: x.meta?.periodFrom ?? null, periodTo: x.meta?.periodTo ?? null,
    openingPaise: x.meta?.openingPaise ?? null, closingPaise: x.meta?.closingPaise ?? null,
    debitPaise: x.totals?.debitPaise ?? null, creditPaise: x.totals?.creditPaise ?? null,
    reconciled: x.totals?.reconciled ?? null, differencePaise: x.totals?.differencePaise ?? null,
    problems: x.problems, error: x.error,
    updatedAt: e ? x.updatedAt.toISOString() : null, finishedAt: x.finishedAt?.toISOString() ?? null,
  };
}

type WithBillMatch = StatementDocument & { billMatch?: StatementBillMatch };

function coverageToApi(b: StatementBillMatch | undefined): StatementBillCoverage | null {
  if (!b) return null;
  return {
    status: b.status, debitRows: b.debitRows ?? 0, withBill: b.withBill ?? 0, withCandidates: b.withCandidates ?? 0, noEmail: b.noEmail ?? 0,
    finishedAt: b.finishedAt?.toISOString() ?? null, error: b.error ?? null,
  };
}

function statementToApi(doc: WithBillMatch, saved: FinanceAccountDoc[], accounts: AccountsService, billMatching: boolean): StatementUpload {
  return {
    id: doc._id, filename: doc.filename, sizeBytes: doc.sizeBytes, createdAt: doc.createdAt.toISOString(),
    extraction: extractionToApi(doc.extraction), billMatching,
    bills: billMatching ? coverageToApi(doc.billMatch) : null,
    account: accounts.linkOf(saved, doc),
  };
}

function billToApi(b: RowBill): StatementRowBill {
  return {
    id: b._id, mailId: b.mailId, attachmentId: b.attachmentId, attachmentName: b.attachmentName, link: b.link, proof: b.proof,
    score: b.score, band: b.band, reasons: b.reasons,
    mail: { from: b.mail.from, fromEmail: b.mail.fromEmail, subject: b.mail.subject, date: b.mail.date.toISOString(), type: b.mail.type },
    status: b.status, decidedBy: b.decidedBy, source: b.source, group: b.group ?? null,
    ai: b.ai ? {
      verdict: b.ai.verdict, proofKind: b.ai.proofKind, reason: b.ai.reason, invoiceNo: b.ai.invoiceNo, invoiceDate: b.ai.invoiceDate,
      gstin: b.ai.gstin, seller: b.ai.seller, itrSection: b.ai.itrSection, checks: b.ai.checks, checkedAt: b.ai.checkedAt.toISOString(),
    } : null,
  };
}

/** Visible candidates first by decision, then score; rejected and AI-"different" ones last. */
const billRank = (b: RowBill) => (b.status === 'confirmed' ? 3 : b.status === 'rejected' ? -2 : b.ai?.verdict === 'different' ? -1 : 1) * 1000 + b.score;

function rowToApi(r: StoredRow & { billMatch?: RowMatchState }, bills: RowBill[] | null): StatementRow {
  let bill: StatementRowBillSummary | null = null;
  if (r.direction === 'debit' && bills) {
    const sorted = [...bills].sort((a, b) => billRank(b) - billRank(a));
    const confirmed = sorted.find((b) => b.status === 'confirmed');
    // "Possible" = still waiting for the AI's final pick. Once the AI has checked a candidate it is either the bill
    // (confirmed) or not; the panel still lists every checked mail with its verdict.
    const open = sorted.filter((b) => b.status === 'candidate' && !b.ai && (b.score >= SHOW_FROM || b.textOnly || b.decidedBy === 'user'));
    const best = confirmed ?? open[0] ?? null;
    bill = {
      state: confirmed ? 'found' : open.length ? 'possible' : r.billMatch?.noEmail ? 'no_email' : r.billMatch ? 'none' : 'not_checked',
      noEmailReason: r.billMatch?.noEmail ?? null,
      best: best ? billToApi(best) : null,
      candidates: open.length,
      checkedAt: r.billMatch?.checkedAt.toISOString() ?? null,
      funnel: r.billMatch?.funnel ?? null,
      aiError: r.billMatch?.aiError ?? null,
    };
  }
  return {
    index: r.index, page: r.page, date: r.date, narration: r.narration, ref: r.ref, direction: r.direction,
    amountPaise: r.amountPaise, foreignAmount: r.foreignAmount ?? null, cardLast4: r.cardLast4 ?? null, balancePaise: r.balancePaise, flags: r.flags, bill,
  };
}

const rowIndex = z.coerce.number().int().min(0).max(100_000);
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const searchQuery = z.object({
  q: z.string().trim().min(2).max(200).optional(),
  from: isoDay.optional(),
  to: isoDay.optional(),
  amountPaise: z.coerce.number().int().min(1).max(1e13).optional(),
}).strict();
const attachBody = z.object({ mailId: z.string().min(1).max(100), attachmentId: z.string().max(100).nullable().optional() }).strict();
const splitBody = z.object({ mailId: z.string().min(1).max(100), rowIndexes: z.array(z.number().int().min(0)).min(2).max(20) }).strict();
const combinedBody = z.object({ mailIds: z.array(z.string().min(1).max(100)).min(2).max(5) }).strict();
const decideBody = z.object({ decision: z.enum(['confirm', 'reject', 'undo']) }).strict();

/** A bills report prepared for the user (zip: statements, bill files, CSVs); the bytes are in object storage. */
export type StatementReport = { _id: string; userId: string; storageKey: string; filename: string; sizeBytes: number; createdAt: Date };
export const REPORT_STORAGE_KEY = 'statements/report/bills-report.zip';

const IDLE_MS = 5_000;
const WORKERS = 2;
const RESTARTABLE: Extraction['status'][] = ['verified', 'needs_review', 'failed', 'needs_password'];

export async function createStatementsModule(options: {
  db: Db;
  blobs: BlobStore;
  requireUser: RequestHandler;
  ai: StatementAi;
  crypto: CryptoService;
  /** Passwords the user saved elsewhere (bank PDFs from mail). */
  otherPasswords?: (userId: string) => Promise<string[]>;
  /** AI final check of bill candidates; null turns it off (rules only). */
  billVerifier: BillVerifier | null;
  /** AI has no credits: statements stay queued until it is back. */
  aiPaused?: (job: 'decision' | 'text') => Promise<boolean>;
  accounts: AccountsService;
  transactions: TransactionsService;
  /** Automatic bill matching: off (default), on for everyone, or only for these user ids. */
  billMatching?: 'off' | 'hidden' | 'on' | string[];
  /** Automatic matching also suggests mail that only names the merchant. */
  billTextSuggestions?: boolean;
}) {
  const { db, blobs, requireUser, crypto, accounts } = options;
  const c = { ...await statementCollections(db), ...await billCollections(db) };
  const matcher = new BillMatcher(db, c, options.billVerifier, accounts, options.aiPaused && (() => options.aiPaused!('decision')));
  matcher.textSuggestions = options.billTextSuggestions ?? false;
  const documents = c.documents;
  const reconciler = new StatementReconciler(c, db.collection<TransactionDoc>('transactions'), options.transactions, accounts);
  const users = db.collection<User>('users');
  const reports = db.collection<StatementReport>('statement_reports');
  await documents.createIndex({ userId: 1, saved: 1, createdAt: -1, _id: -1 });

  /** Passwords the user typed for their statements, decrypted. */
  const statementPasswords = async (userId: string) => {
    const docs = await documents.find({ userId, password: { $type: 'object' } }, { projection: { password: 1 } }).toArray();
    return [...new Set(docs.flatMap((d) => { try { return [crypto.decryptJson<string>(d.password!)]; } catch { return []; } }))];
  };
  const extractor = new StatementExtractor(c, blobs, options.ai, async (userId, doc) => [...new Set([
    ...await accounts.passwords(userId, doc.financeAccountId), ...await statementPasswords(userId), ...(await options.otherPasswords?.(userId) ?? []),
  ])], async (doc) => {
    await accounts.keepPassword(doc);
    await reconciler.run(doc);
  }, options.aiPaused && (() => options.aiPaused!('text')));
  // Statements uploaded before reading existed (or while it was off) are queued once.
  const queued = await documents.updateMany({ saved: true, extraction: { $exists: false } }, { $set: { extraction: freshExtraction() } });
  if (queued.modifiedCount) logger.info({ event: 'statements_queued', count: queued.modifiedCount });

  /** Automatic matching: off unless the owner turned it on. Searching mail by hand works for everyone. */
  const auto = options.billMatching ?? 'off';
  const autoMatched = (userId: string) => auto === 'on' || (Array.isArray(auto) && auto.includes(userId));
  /** What a user may see: without automatic matching, only the bills they decided on (not what hidden matching found). */
  const visibleBills = (userId: string): Filter<RowBill> => (autoMatched(userId) ? { userId } : {
    userId, decidedBy: 'user',
    // An automatic bill replaced by the user's own choice is a "user" candidate too, but not their find.
    $or: [{ status: { $ne: 'candidate' } }, { source: 'search' }],
  });
  const requireAuto = (userId: string) => {
    if (!autoMatched(userId)) throw new ApiError('ACCESS_DENIED', 'Automatic bill matching is off. Search the mail instead.');
  };
  const toApi = async (doc: WithBillMatch) => statementToApi(doc, await accounts.list(doc.userId), accounts, autoMatched(doc.userId));

  const router = express.Router();
  router.use(requireUser);
  const json = express.json({ limit: '2kb' });

  router.get('/', async (req, res) => {
    const userId = res.locals.user!.id;
    const { limit, cursor } = parse(listQuery, req.query);
    const filter: Filter<StatementDocument> = { userId, saved: true };
    if (cursor) {
      const { sortValue, id } = decodeCursor(cursor);
      const createdAt = new Date(sortValue);
      if (!Number.isFinite(createdAt.getTime()) || !statementId.safeParse(id).success) {
        throw new ApiError('VALIDATION_ERROR', 'Invalid statement cursor.');
      }
      filter.$or = [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: id } }];
    }

    const docs = await documents.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit + 1).toArray();
    const hasMore = docs.length > limit;
    const items = docs.slice(0, limit);
    const last = items.at(-1);
    const savedAccounts = await accounts.list(userId);
    ok(res, items.map((d) => statementToApi(d, savedAccounts, accounts, autoMatched(userId))), {
      pagination: { limit, hasMore, nextCursor: hasMore && last ? encodeCursor(last.createdAt.toISOString(), last._id) : null },
    });
  });

  router.post('/', upload.single('file'), async (req, res) => {
    const file = req.file;
    const userId = res.locals.user!.id;
    const fields = parse(uploadFields, req.body ?? {});
    if (!file) throw new ApiError('VALIDATION_ERROR', 'Choose a PDF statement.');
    if (file.size > MAX_STATEMENT_BYTES) throw new ApiError('PAYLOAD_TOO_LARGE', 'Each PDF must be 25 MB or smaller.');
    if (!/^%PDF-\d\.\d/.test(file.buffer.subarray(0, 8).toString('ascii'))) {
      throw new ApiError('UNSUPPORTED_MEDIA_TYPE', 'Choose a PDF statement.');
    }

    const id = createHash('sha256').update(userId).update(':').update(file.buffer).digest('hex');
    const basename = (fields.filename || file.originalname).split(/[\\/]/).at(-1) ?? '';
    const filename = Array.from(basename.replace(/[\x00-\x1f\x7f]/g, '').trim()).slice(0, 240).join('');
    const filter = { _id: id, userId };
    // Record the upload before writing bytes so a retry or account deletion can find it.
    const doc = await documents.findOneAndUpdate({ _id: id }, {
      $setOnInsert: { userId, filename: filename || 'statement.pdf', sizeBytes: file.size, createdAt: new Date(), saved: false, extraction: freshExtraction() },
    }, { upsert: true, returnDocument: 'after' });
    if (!doc) throw new ApiError('SERVICE_UNAVAILABLE', 'The statement could not be saved. Try the upload again.');

    let created = false;
    if (!doc.saved) {
      const active = await users.findOne({ _id: userId, deletingAt: { $exists: false } }, { projection: { _id: 1 } });
      if (!active) {
        await blobs.delete(userId, storageKey(id));
        await documents.deleteOne({ ...filter, saved: false });
        throw new ApiError('AUTHENTICATION_REQUIRED');
      }

      await putImmutable(blobs, userId, storageKey(id), file.buffer, 'application/pdf');
      const saved = await documents.updateOne(filter, { $set: { saved: true } });
      if (!saved.matchedCount) {
        await blobs.delete(userId, storageKey(id));
        throw new ApiError('AUTHENTICATION_REQUIRED');
      }
      created = saved.modifiedCount > 0;
    }

    res.location(`/v1/statements/${id}/file`);
    ok(res, await toApi(doc), undefined, created ? 201 : 200);
  });

  // The prepared bills report: one per user, offered as "Download all" on the statements page.
  router.get('/report', async (_req, res) => {
    const report = await reports.findOne({ userId: res.locals.user!.id });
    ok(res, report ? { filename: report.filename, sizeBytes: report.sizeBytes, createdAt: report.createdAt.toISOString() } : null);
  });

  router.get('/report/file', async (_req, res) => {
    const userId = res.locals.user!.id;
    const report = await reports.findOne({ userId });
    if (!report) throw new ApiError('RESOURCE_NOT_FOUND', 'No report is ready yet.');
    res.attachment(report.filename).type('application/zip').send(await blobs.get(userId, report.storageKey));
  });

  router.get('/:id/file', async (req, res) => {
    const userId = res.locals.user!.id;
    const id = parse(statementId, req.params.id);
    const doc = await documents.findOne({ _id: id, userId, saved: true });
    if (!doc) throw new ApiError('RESOURCE_NOT_FOUND', 'Statement not found.');
    const pdf = await blobs.get(userId, storageKey(id));
    res.attachment(doc.filename).type('application/pdf').send(pdf);
  });

  const owned = async (userId: string, raw: string) => {
    const id = parse(statementId, raw);
    const doc = await documents.findOne({ _id: id, userId, saved: true });
    if (!doc) throw new ApiError('RESOURCE_NOT_FOUND', 'Statement not found.');
    return doc;
  };

  router.get('/:id', async (req, res) => {
    ok(res, await toApi(await owned(res.locals.user!.id, req.params.id)));
  });

  router.get('/:id/rows', async (req, res) => {
    const doc = await owned(res.locals.user!.id, req.params.id);
    const { limit, cursor } = parse(rowsQuery, req.query);
    const rows = await c.rows.find({ statementId: doc._id, userId: doc.userId, ...(cursor !== undefined ? { index: { $gt: cursor } } : {}) })
      .sort({ index: 1 }).limit(limit + 1).toArray();
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    // Bills are keyed by a row key that survives a re-read, computed over the whole statement.
    const all = await c.rows.find({ statementId: doc._id, userId: doc.userId }, { projection: { index: 1, date: 1, amountPaise: 1, direction: 1 } }).sort({ index: 1 }).toArray();
    const keyOf = new Map(rowKeys(all).map((k, i) => [all[i].index, k]));
    const bills = await c.bills.find({ ...visibleBills(doc.userId), statementId: doc._id }).toArray();
    const auto = autoMatched(doc.userId);
    const byKey = new Map<string, RowBill[]>();
    for (const b of bills) byKey.set(b.rowKey, [...(byKey.get(b.rowKey) ?? []), b]);
    ok(res, page.map((r) => rowToApi(auto ? r : { ...r, billMatch: undefined }, byKey.get(keyOf.get(r.index)!) ?? [])), { pagination: { limit, hasMore, nextCursor: hasMore ? String(page.at(-1)!.index) : null } });
  });

  /** The row, all rows of its statement, and its stable key. */
  const ownedRow = async (userId: string, rawId: string, rawIndex: string) => {
    const doc = await owned(userId, rawId);
    const index = parse(rowIndex, rawIndex);
    const rows = await c.rows.find({ statementId: doc._id, userId }).sort({ index: 1 }).toArray();
    const at = rows.findIndex((r) => r.index === index);
    if (at < 0) throw new ApiError('RESOURCE_NOT_FOUND', 'Row not found.');
    return { doc, rows, row: rows[at], key: rowKeys(rows)[at] };
  };
  const rowBills = async (doc: StatementDocument, key: string) =>
    (await c.bills.find({ ...visibleBills(doc.userId), statementId: doc._id, rowKey: key }).toArray()).sort((a, b) => billRank(b) - billRank(a)).map(billToApi);

  /** Every candidate for one row (including rejected and AI-"different" ones), best first. */
  router.get('/:id/rows/:index/bills', async (req, res) => {
    const { doc, key } = await ownedRow(res.locals.user!.id, req.params.id, req.params.index);
    ok(res, await rowBills(doc, key));
  });

  /** Recheck one row now: candidates again, AI asked again. */
  router.post('/:id/rows/:index/recheck', async (req, res) => {
    const { doc, rows, row, key } = await ownedRow(res.locals.user!.id, req.params.id, req.params.index);
    if (row.direction !== 'debit') throw new ApiError('VALIDATION_ERROR', 'Only charges (debits) are matched to bills.');
    requireAuto(doc.userId);
    await matcher.matchRow(doc, row, rows, key, { forceAi: true }).catch((error: unknown) => {
      throw error instanceof AiPausedError ? new ApiError('SERVICE_UNAVAILABLE', error.message) : error;
    });
    ok(res, await rowBills(doc, key));
  });

  /** Research: search the user's mail for this row (words, dates, amount); results are scored, not saved. */
  router.get('/:id/rows/:index/search', async (req, res) => {
    const { doc, rows, row } = await ownedRow(res.locals.user!.id, req.params.id, req.params.index);
    const q = parse(searchQuery, req.query);
    const { scored, foundInPdf } = await matcher.candidates(doc, row, rows, q);
    ok(res, scored.slice(0, 30).map((s) => ({
      mailId: s.mailId, attachmentId: s.attachmentId, attachmentName: s.attachmentName, link: s.link, proof: s.proof,
      score: s.score, band: s.band, reasons: s.reasons, foundInPdf: foundInPdf.has(s.mailId),
      mail: { from: s.mail.from, fromEmail: s.mail.fromEmail, subject: s.mail.subject, date: s.mail.date.toISOString(), type: s.mail.type },
    })));
  });

  /** The user picks a mail (from the candidates or a search) as this row's bill. */
  router.post('/:id/rows/:index/bills', json, async (req, res) => {
    const { doc, rows, row, key } = await ownedRow(res.locals.user!.id, req.params.id, req.params.index);
    const body = parse(attachBody, req.body ?? {});
    const { scored } = await matcher.candidates(doc, row, rows, { from: '2000-01-01', to: '2999-12-31', amountPaise: row.amountPaise });
    let s = scored.find((x) => x.mailId === body.mailId);
    if (!s) {
      // Any mail of the user may be chosen; score it on its own.
      const mail = await db.collection('mail_messages').findOne({ _id: body.mailId as never, userId: doc.userId });
      if (!mail) throw new ApiError('RESOURCE_NOT_FOUND', 'Mail not found.');
      s = await matcher.scoreOne(doc, row, mail as never);
    }
    const { refMatch: _r, daysAfter: _d, inWindow: _w, exactAmount: _e, provenByRules: _p, ...fields } = s;
    void _r; void _d; void _w; void _e; void _p;
    const mailDoc = await db.collection('mail_messages').findOne({ _id: body.mailId as never, userId: doc.userId }, { projection: { attachments: 1 } });
    const chosen = body.attachmentId ? (mailDoc?.attachments as { id: string; filename: string }[] | undefined)?.find((a) => a.id === body.attachmentId) : null;
    if (body.attachmentId && !chosen) throw new ApiError('VALIDATION_ERROR', 'That attachment is not in the mail.');
    const now = new Date();
    // One confirmed bill per row: the previous one goes back to being a candidate.
    await c.bills.updateMany({ statementId: doc._id, rowKey: key, status: 'confirmed' }, { $set: { status: 'candidate', decidedBy: 'user', updatedAt: now } });
    await c.bills.updateOne({ _id: `${doc._id}:${key}:${body.mailId}` }, {
      $set: {
        ...fields, ...(chosen ? { attachmentId: chosen.id, attachmentName: chosen.filename, proof: 'invoice_pdf' as const } : {}),
        userId: doc.userId, statementId: doc._id, rowKey: key, rowIndex: row.index, merchantKey: merchantKeyOf(row.narration), group: null, status: 'confirmed', decidedBy: 'user', updatedAt: now,
      },
      $setOnInsert: { source: 'search', ai: null },
    }, { upsert: true });
    ok(res, await rowBills(doc, key), undefined, 201);
  });

  /** Confirm, reject, or undo (back to automatic) one candidate. */
  router.post('/:id/rows/:index/bills/:billId', json, async (req, res) => {
    const { doc, row, key } = await ownedRow(res.locals.user!.id, req.params.id, req.params.index);
    const { decision } = parse(decideBody, req.body ?? {});
    const billId = z.string().max(400).parse(req.params.billId);
    const bill = await c.bills.findOne({ _id: billId, statementId: doc._id, rowKey: key, userId: doc.userId });
    if (!bill) throw new ApiError('RESOURCE_NOT_FOUND', 'Bill not found.');
    const now = new Date();
    // Decisions teach which sender belongs to this merchant; older bills were saved without the merchant.
    await c.bills.updateOne({ _id: billId }, { $set: { merchantKey: merchantKeyOf(row.narration) } });
    if (decision === 'confirm') {
      await c.bills.updateMany({ statementId: doc._id, rowKey: key, status: 'confirmed', _id: { $ne: billId } }, { $set: { status: 'candidate', decidedBy: 'user', updatedAt: now } });
      await c.bills.updateOne({ _id: billId }, { $set: { status: 'confirmed', decidedBy: 'user', updatedAt: now } });
    } else if (decision === 'reject') {
      await c.bills.updateOne({ _id: billId }, { $set: { status: 'rejected', decidedBy: 'user', updatedAt: now } });
    } else {
      await c.bills.updateOne({ _id: billId }, { $set: { status: 'candidate', decidedBy: 'rules', updatedAt: now } });
    }
    ok(res, await rowBills(doc, key));
  });

  /** Bills that several charges of one merchant add up to. */
  router.get('/:id/split-suggestions', async (req, res) => {
    const doc = await owned(res.locals.user!.id, req.params.id);
    ok(res, !autoMatched(doc.userId) ? [] : await matcher.splitSuggestions(doc, await c.rows.find({ statementId: doc._id, userId: doc.userId }).sort({ index: 1 }).toArray()));
  });

  /** The user confirms that one bill was paid with several charges. */
  router.post('/:id/split-bills', json, async (req, res) => {
    const doc = await owned(res.locals.user!.id, req.params.id);
    const body = parse(splitBody, req.body ?? {});
    const rows = await c.rows.find({ statementId: doc._id, userId: doc.userId }).sort({ index: 1 }).toArray();
    await matcher.confirmSplit(doc, rows, body.rowIndexes, body.mailId);
    const keys = rowKeys(rows);
    ok(res, await rowBills(doc, keys[rows.findIndex((r) => r.index === body.rowIndexes[0])]), undefined, 201);
  });

  /** The user confirms that one charge paid several bills. */
  router.post('/:id/rows/:index/combined-bills', json, async (req, res) => {
    const { doc, row, key } = await ownedRow(res.locals.user!.id, req.params.id, req.params.index);
    await matcher.confirmCombined(doc, row, key, parse(combinedBody, req.body ?? {}).mailIds);
    ok(res, await rowBills(doc, key), undefined, 201);
  });

  /** Recheck the whole statement against mail (runs in the background). */
  router.post('/:id/match', async (req, res) => {
    const doc = await owned(res.locals.user!.id, req.params.id);
    requireAuto(doc.userId);
    if (!['verified', 'needs_review'].includes(doc.extraction?.status ?? '')) throw new ApiError('RESOURCE_CONFLICT', 'The statement has not been read yet.');
    await c.documents.updateOne({ _id: doc._id }, { $set: { 'billMatch.status': 'queued', 'billMatch.updatedAt': new Date() } as never });
    ok(res, await toApi((await c.documents.findOne({ _id: doc._id }))!), undefined, 202);
  });

  /** The user says which saved account this statement belongs to; null goes back to automatic matching. */
  router.put('/:id/account', json, async (req, res) => {
    const doc = await owned(res.locals.user!.id, req.params.id);
    await accounts.chooseForStatement(doc.userId, doc._id, parse(accountBody, req.body ?? {}).financeAccountId);
    const updated = await owned(doc.userId, doc._id);
    await reconciler.run(updated);
    ok(res, await toApi(updated));
  });

  /** Statement rows against recorded transactions; null until the statement is verified and has an account. */
  router.get('/:id/reconciliation', async (req, res) => {
    ok(res, await reconciler.run(await owned(res.locals.user!.id, req.params.id)));
  });

  /** The user agreed to add the rows that are not recorded yet. */
  router.post('/:id/reconciliation', json, async (req, res) => {
    const { rowIndexes } = parse(addRowsBody, req.body ?? {});
    const result = await reconciler.addMissing(await owned(res.locals.user!.id, req.params.id), rowIndexes);
    if (!result) throw new ApiError('RESOURCE_CONFLICT', 'The statement must be verified and linked to an account first.');
    ok(res, result);
  });

  const restart = async (doc: StatementDocument, extra: Partial<StatementDocument> = {}) => {
    await Promise.all([
      c.chunks.deleteMany({ statementId: doc._id }), c.rows.deleteMany({ statementId: doc._id }),
      c.bills.deleteMany({ statementId: doc._id, decidedBy: { $ne: 'user' } }),
    ]);
    await documents.updateOne(
      { _id: doc._id, userId: doc.userId, 'extraction.status': { $in: RESTARTABLE } },
      { $set: { ...extra, extraction: freshExtraction() }, $unset: { billMatch: '' } },
    );
    return (await documents.findOne({ _id: doc._id }))!;
  };

  router.post('/:id/extract', async (req, res) => {
    const doc = await owned(res.locals.user!.id, req.params.id);
    if (doc.extraction && !RESTARTABLE.includes(doc.extraction.status)) throw new ApiError('RESOURCE_CONFLICT', 'This statement is already being read.');
    ok(res, await toApi(await restart(doc)), undefined, 202);
  });

  router.post('/:id/password', json, async (req, res) => {
    const doc = await owned(res.locals.user!.id, req.params.id);
    const { password } = parse(passwordBody, req.body ?? {});
    if (doc.extraction?.status !== 'needs_password') throw new ApiError('RESOURCE_CONFLICT', 'This statement does not need a password.');
    const pdf = await StatementExtractor.open(await blobs.get(doc.userId, storageKey(doc._id)), [password]).catch(() => undefined);
    if (!pdf) throw new ApiError('VALIDATION_ERROR', 'That password does not open this PDF.', [{ pointer: '/password', code: 'WRONG_PASSWORD', message: 'Wrong password' }]);
    const restarted = await restart(doc, { password: crypto.encryptJson(password) });
    // The password may also open bills in the user's mail; a failure there must not fail this upload.
    await accounts.onPasswordSaved(doc.userId).catch((error: unknown) => logger.warn({ event: 'locked_mail_retry_failed', reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
    ok(res, await toApi(restarted), undefined, 202);
  });

  const userData: UserDataProvider = {
    async export(userId) {
      const saved = await documents.find({ userId, saved: true }).sort({ createdAt: -1, _id: -1 }).toArray();
      const rows = await c.rows.find({ userId }).sort({ statementId: 1, index: 1 }).toArray();
      const bills = await c.bills.find({ userId }).toArray();
      return {
        statementUploads: await Promise.all(saved.map(toApi)),
        statementRows: rows.map((r) => ({ statementId: r.statementId, ...rowToApi(r, null) })),
        statementRowBills: bills.map((b) => ({ statementId: b.statementId, rowIndex: b.rowIndex, ...billToApi(b) })),
      };
    },
    async delete(userId) {
      for await (const doc of documents.find({ userId })) {
        await blobs.delete(userId, storageKey(doc._id));
      }
      for await (const report of reports.find({ userId })) await blobs.delete(userId, report.storageKey);
      await Promise.all([c.rows.deleteMany({ userId }), c.chunks.deleteMany({ userId }), c.bills.deleteMany({ userId }), reports.deleteMany({ userId })]);
      await documents.deleteMany({ userId });
    },
  };

  const stopping = new AbortController();
  const loops: Promise<void>[] = [];
  return {
    router,
    userData,
    extractor,
    /** Statement → bill matching and the collections it reads; used by advanced scanning. */
    matcher,
    collections: c,
    /** PDF passwords the user typed for statements; also tried on locked mail attachments. */
    passwords: async (userId: string) => [...new Set([...await accounts.passwords(userId), ...await statementPasswords(userId)])],
    startWorkers() {
      if (loops.length) return;
      for (let i = 0; i < WORKERS; i++) {
        loops.push((async () => {
          while (!stopping.signal.aborted) {
            let worked = false;
            try {
              worked = await extractor.runOnce();
              if (!worked && auto !== 'off') worked = await matcher.runOnce(Array.isArray(auto) ? auto : undefined);
            } catch (error) {
              logger.warn({ event: 'statement_loop_failed', reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
            }
            if (!worked) await delay(IDLE_MS, undefined, { signal: stopping.signal }).catch(() => undefined);
          }
        })());
      }
    },
    async close() {
      stopping.abort();
      await Promise.all(loops);
    },
  };
}
