import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import express, { type RequestHandler, type Router } from 'express';
import type { Collection, Db, Filter } from 'mongodb';
import { z } from 'zod';
import { logger } from '../brainer/observe.js';
import type { Brainer } from '../brainer/index.js';
import type { EmailAccount, EncryptedSecret } from '../email/models.js';
import type { CryptoService } from '../email/services/crypto.service.js';
import type { GmailService } from '../email/services/gmail.service.js';
import { pdfOpens } from '../email/services/document.service.js';
import { AiSettingsService } from '../finance/ai-settings.service.js';
import type { AiCallRecorder } from '../finance/extraction.service.js';
import type { TransactionDoc } from '../finance/models.js';
import type { TransactionsService } from '../finance/transactions.service.js';
import type { AiRate } from '../shared/ai-rate.js';
import type { BlobStore } from '../shared/blob-store.js';
import { ApiError, decodeCursor, encodeCursor, ok, parse } from '../shared/http.js';
import type { UserDataProvider } from '../shared/user-data.js';
import { BrainerMailAi, type MailAi } from './ai.service.js';
import { MailFetchService, type FetchOptions } from './fetch.service.js';
import { MAIL_TYPES, NON_FINANCE_TYPES, mailCollections, type MailCollections, type MailMessage } from './models.js';
import { MAX_ATTEMPTS, MailPipeline } from './pipeline.service.js';
import { MailPoster } from './post.service.js';
import { MailSearch } from './search.service.js';
import { backfillAiPriority, MailStore } from './store.service.js';
import { MATCH_VERSION, MailMatchIndexer } from './match-index.js';

const FETCH_INTERVAL_MS = 60_000;
const FAILED_RETRY_INTERVAL_MS = 5 * 60_000;
const IDLE_MS = 10_000;
const PURGE_BATCH = 200;
const PURGE_MAX_PER_REQUEST = 2000;

export interface MailModule {
  router: Router;
  userData: UserDataProvider;
  fetch: MailFetchService;
  pipeline: MailPipeline;
  search: MailSearch;
  poster: MailPoster;
  store: MailStore;
  collections: MailCollections;
  matchIndex: MailMatchIndexer;
  resumeAi(userId: string): Promise<{ requeued: number; processing: boolean }>;
  startWorkers(): void;
  close(): Promise<void>;
}

const id = z.string().uuid();
const listQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().max(500).optional(),
    accountId: id.optional(),
    type: z.enum(MAIL_TYPES).optional(),
    finance: z.enum(['true', 'false']).optional(),
    stage: z.enum(['stored', 'classified', 'extracted', 'done', 'failed']).optional(),
    q: z.string().trim().min(2).max(200).optional(),
    /** The mail a transaction was read from, and receipts linked to it. */
    transactionId: z.string().min(1).max(64).optional(),
  })
  .strict();
const searchQuery = z
  .object({
    amount: z.coerce.number().positive().max(1e10).optional(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    q: z.string().trim().max(300).optional(),
    daysBefore: z.coerce.number().int().min(0).max(120).optional(),
    daysAfter: z.coerce.number().int().min(0).max(120).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict();
const purgeInput = z
  .object({
    accountId: id.optional(),
    types: z.array(z.enum(MAIL_TYPES)).min(1).max(MAIL_TYPES.length).optional(),
    confirm: z.literal(true),
  })
  .strict();
const unlockInput = z.object({ password: z.string().min(1).max(200) }).strict();
const correction = z
  .object({ isFinance: z.boolean().optional(), type: z.enum(MAIL_TYPES).optional() })
  .strict()
  .refine((v) => v.isFinance !== undefined || v.type !== undefined, 'Nothing to change');
const reprocess = z.object({ stage: z.enum(['classify', 'extract']) }).strict();

function messageToApi(m: MailMessage) {
  return {
    id: m._id,
    accountId: m.accountId,
    gmailId: m.gmailId,
    threadId: m.threadId,
    from: m.from,
    fromEmail: m.fromEmail,
    subject: m.subject,
    snippet: m.snippet,
    date: m.date.toISOString(),
    labelIds: m.labelIds,
    textBytes: m.textBytes,
    htmlBytes: m.htmlBytes,
    bodyInR2: !!(m.textRef || m.htmlRef),
    attachments: m.attachments.map((a) => ({ id: a.id, filename: a.filename, mimeType: a.mimeType, size: a.size, status: a.status })),
    deletedInGmail: m.deletedInGmail,
    stage: m.attempts >= MAX_ATTEMPTS && m.error ? 'failed' : m.stage,
    error: m.error,
    summary: m.summary,
    isFinance: m.isFinance,
    type: m.mailType,
    categoryId: m.categoryId,
    confidence: m.confidence,
    extract: m.extract,
    posting: m.posting
      ? { transaction: m.posting.transaction, transactionId: m.posting.transactionId, billIds: m.posting.billIds, note: m.posting.note, postedAt: m.posting.postedAt.toISOString() }
      : null,
    createdAt: m.createdAt.toISOString(),
  };
}

const LIST_PROJECTION = { text: 0, html: 0, textHead: 0 } as const;

export async function createMailModule(options: {
  db: Db;
  gmail: GmailService;
  accounts: Collection<EmailAccount>;
  blobs: BlobStore;
  brainer: Brainer;
  requireUser: RequestHandler;
  recordAiCall?: AiCallRecorder;
  rate?: AiRate;
  /** AI has no credits: nothing is claimed for AI work until it is back. */
  aiPaused?: (job: 'decision' | 'text') => Promise<boolean>;
  /** AI-classified messages per user per day. */
  dailyLimit: number;
  /** Parallel classify loops and extract loops (default 1 each). */
  aiWorkers?: number;
  /** Gmail download parallelism. */
  fetchOptions?: FetchOptions;
  /** Override the AI (tests). */
  ai?: MailAi;
  /** Where extracted payments go. Without them the mail is only summarized and searchable. */
  transactions?: TransactionsService;
  transactionDocs?: Collection<TransactionDoc>;
  /** Previously saved PDF passwords for locked attachments. */
  passwords?: (userId: string) => Promise<string[]>;
  /** Encrypts the PDF passwords typed on the Mails page. */
  crypto: CryptoService;
}): Promise<MailModule> {
  const c = await mailCollections(options.db);
  const store = new MailStore(c, options.blobs, options.gmail);
  const pdfPasswords = options.db.collection<{ _id: string; userId: string; password: EncryptedSecret; createdAt: Date }>('mail_pdf_passwords');
  await pdfPasswords.createIndex({ userId: 1 });
  const passwords = async (uid: string) => {
    const typed = await pdfPasswords.find({ userId: uid }, { sort: { createdAt: -1 } }).toArray();
    return [...new Set([
      ...typed.flatMap((d) => { try { return [options.crypto.decryptJson<string>(d.password)]; } catch { return []; } }),
      ...(await options.passwords?.(uid) ?? []),
    ])];
  };
  const matchIndex = new MailMatchIndexer(c, store, passwords);
  const fetch = new MailFetchService(options.accounts, c, options.gmail, store, options.fetchOptions);
  const settings = new AiSettingsService(options.db);
  const categories = async () => (await settings.get()).categories.filter((x) => x.enabled).map((x) => ({ id: x.id, label: x.label }));
  const ai = options.ai ?? new BrainerMailAi(options.brainer, options.recordAiCall, options.rate);
  const poster = new MailPoster(c, {
    transactions: options.transactions, transactionDocs: options.transactionDocs,
  });
  const pipeline = new MailPipeline(c, store, ai, categories, options.dailyLimit, passwords,
    async (doc) => { await poster.post(doc); }, options.aiPaused);
  const search = new MailSearch(c);
  if (options.transactions) options.transactions.mailSearch = (uid, words) => search.transactions(uid, words);

  const router = express.Router();
  router.use(options.requireUser);
  const userId = (res: express.Response): string => res.locals.user!.id;
  const own = async (res: express.Response, messageId: string) => {
    const m = await c.messages.findOne({ _id: parse(id, messageId), userId: userId(res) });
    if (!m) throw new ApiError('RESOURCE_NOT_FOUND', 'Email not found.');
    return m;
  };

  router.get('/stats', async (_req, res) => {
    const uid = userId(res);
    const [accounts, states, rows, types] = await Promise.all([
      options.accounts.find({ userId: uid }, { projection: { credentials: 0 } }).sort({ createdAt: 1 }).toArray(),
      c.sync.find({ userId: uid }).toArray(),
      c.messages.aggregate<{
        _id: { accountId: string; stage: string; failed: boolean; finance: boolean | null };
        n: number; mongoBytes: number; r2Bytes: number; attachmentBytes: number; attachments: number;
        transactionsCreated: number; transactionsLinked: number; bills: number;
      }>([
        { $match: { userId: uid } },
        {
          $group: {
            _id: {
              accountId: '$accountId',
              stage: '$stage',
              failed: { $and: [{ $gte: ['$attempts', MAX_ATTEMPTS] }, { $ne: ['$error', null] }] },
              finance: '$isFinance',
            },
            n: { $sum: 1 },
            mongoBytes: { $sum: { $add: [{ $cond: [{ $eq: ['$textRef', null] }, '$textBytes', 0] }, { $cond: [{ $eq: ['$htmlRef', null] }, '$htmlBytes', 0] }] } },
            r2Bytes: { $sum: { $add: [{ $cond: [{ $eq: ['$textRef', null] }, 0, '$textBytes'] }, { $cond: [{ $eq: ['$htmlRef', null] }, 0, '$htmlBytes'] }] } },
            attachmentBytes: { $sum: { $sum: { $map: { input: '$attachments', as: 'a', in: { $cond: [{ $eq: ['$$a.status', 'stored'] }, '$$a.size', 0] } } } } },
            attachments: { $sum: { $size: '$attachments' } },
            transactionsCreated: { $sum: { $cond: [{ $eq: ['$posting.transaction', 'created'] }, 1, 0] } },
            transactionsLinked: { $sum: { $cond: [{ $eq: ['$posting.transaction', 'linked'] }, 1, 0] } },
            bills: { $sum: { $size: { $ifNull: ['$posting.billIds', []] } } },
          },
        },
      ]).toArray(),
      c.messages.aggregate<{ _id: string | null; n: number; finance: number }>([
        { $match: { userId: uid } },
        { $group: { _id: '$mailType', n: { $sum: 1 }, finance: { $sum: { $cond: ['$isFinance', 1, 0] } } } },
        { $sort: { n: -1 } },
      ]).toArray(),
    ]);
    const empty = () => ({
      stored: 0, waitingForAi: 0, classified: 0, finance: 0, extracted: 0, aiFailed: 0, mongoBytes: 0, r2Bytes: 0, attachmentBytes: 0, attachments: 0,
      transactionsCreated: 0, transactionsLinked: 0, bills: 0,
    });
    const per = new Map<string, ReturnType<typeof empty>>();
    for (const r of rows) {
      const t = per.get(r._id.accountId) ?? empty();
      t.stored += r.n;
      if (r._id.failed) t.aiFailed += r.n;
      else if (r._id.stage === 'stored') t.waitingForAi += r.n;
      if (r._id.stage !== 'stored') t.classified += r.n;
      if (r._id.finance) t.finance += r.n;
      if (r._id.stage === 'extracted') t.extracted += r.n;
      t.mongoBytes += r.mongoBytes;
      t.r2Bytes += r.r2Bytes;
      t.attachmentBytes += r.attachmentBytes;
      t.attachments += r.attachments;
      t.transactionsCreated += r.transactionsCreated;
      t.transactionsLinked += r.transactionsLinked;
      t.bills += r.bills;
      per.set(r._id.accountId, t);
    }
    const stateBy = new Map(states.map((s) => [s._id, s]));
    const mailboxes = accounts.map((a) => {
      const s = stateBy.get(a._id);
      return {
        accountId: a._id,
        email: a.email,
        running: fetch.isRunning(a._id) || !!(s?.lease && s.lease.until > Date.now()),
        listing: s
          ? { done: s.listing.done, listed: s.listing.listed, estimatedTotal: s.listing.estimatedTotal, startedAt: s.listing.startedAt.toISOString(), finishedAt: s.listing.finishedAt?.toISOString() ?? null }
          : null,
        live: !!s?.historyId,
        failedDownloads: s?.failedIds.length ?? 0,
        lastRunAt: s?.lastRunAt?.toISOString() ?? null,
        lastError: s?.lastError ?? null,
        ...(per.get(a._id) ?? empty()),
      };
    });
    const totals = empty();
    for (const t of per.values()) for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += t[k];
    ok(res, {
      mailboxes,
      totals: { ...totals, failedDownloads: mailboxes.reduce((n, m) => n + m.failedDownloads, 0) },
      types: types.map((t) => ({ type: t._id, count: t.n, finance: t.finance })),
    });
  });

  router.get('/messages', async (req, res) => {
    const q = parse(listQuery, req.query);
    const filter: Filter<MailMessage> = { userId: userId(res) };
    if (q.accountId) filter.accountId = q.accountId;
    if (q.type) filter.mailType = q.type;
    if (q.finance) filter.isFinance = q.finance === 'true';
    if (q.stage === 'failed') Object.assign(filter, { attempts: { $gte: MAX_ATTEMPTS }, error: { $ne: null } });
    else if (q.stage) filter.stage = q.stage;
    if (q.transactionId) filter['posting.transactionId'] = q.transactionId;
    if (q.q) {
      const found = await search.find({ ...filter, userId: userId(res) }, q.q);
      const from = q.cursor ? found.findIndex((m) => m.id === decodeCursor(q.cursor!).id) + 1 : 0;
      const ids = found.slice(from, from + q.limit);
      const docs = new Map((await c.messages.find({ userId: userId(res), _id: { $in: ids.map((m) => m.id) } }, { projection: LIST_PROJECTION }).toArray()).map((m) => [m._id, m as MailMessage]));
      const hasMore = found.length > from + q.limit;
      const last = ids.at(-1);
      ok(res, ids.flatMap((m) => (docs.has(m.id) ? [{ ...messageToApi(docs.get(m.id)!), foundInPdf: m.pdf }] : [])), {
        pagination: { limit: q.limit, hasMore, nextCursor: hasMore && last ? encodeCursor(last.date.toISOString(), last.id) : null, total: found.length },
      });
      return;
    }
    if (q.cursor) {
      const { sortValue, id: lastId } = decodeCursor(q.cursor);
      const at = new Date(sortValue);
      filter.$or = [{ date: { $lt: at } }, { date: at, _id: { $lt: lastId } }];
    }
    const docs = await c.messages.find(filter, { projection: LIST_PROJECTION, sort: { date: -1, _id: -1 }, limit: q.limit + 1 }).toArray();
    const hasMore = docs.length > q.limit;
    const page = hasMore ? docs.slice(0, q.limit) : docs;
    const last = page.at(-1);
    ok(res, page.map((m) => messageToApi(m as MailMessage)), {
      pagination: { limit: q.limit, hasMore, nextCursor: hasMore && last ? encodeCursor(last.date.toISOString(), last._id) : null },
    });
  });

  router.get('/messages/:id', async (req, res) => {
    const m = await own(res, req.params.id);
    ok(res, { ...messageToApi(m), text: await store.text(m), hasHtml: !!(m.html || m.htmlRef) });
  });

  // The sanitized HTML, for display in a sandboxed iframe only.
  router.get('/messages/:id/html', async (req, res) => {
    const m = await own(res, req.params.id);
    const html = await store.html(m);
    if (html === null) throw new ApiError('RESOURCE_NOT_FOUND', 'This email has no HTML version.');
    res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'" });
    res.send(html);
  });

  router.get('/messages/:id/attachments/:attId', async (req, res) => {
    const m = await own(res, req.params.id);
    const a = m.attachments.find((x) => x.id === req.params.attId);
    if (!a) throw new ApiError('RESOURCE_NOT_FOUND', 'Attachment not found.');
    if (a.status !== 'stored' || !a.storageKey) throw new ApiError('RESOURCE_NOT_FOUND', a.status === 'too_large' ? 'This attachment is too large to keep a copy.'
      : a.status === 'gone' ? 'This attachment is no longer in Gmail, so it could not be copied.'
        : 'This attachment is not copied yet. Finobix tries again automatically.');
    const bytes = await store.attachmentBytes(m.userId, a.storageKey);
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(a.filename)}`,
      'Content-Length': String(bytes.length),
    });
    res.send(bytes);
  });

  // Every stored PDF that needs a password, with its mail. Locked ones first, then newest.
  router.get('/protected-pdfs', async (_req, res) => {
    const uid = userId(res);
    const [docs, checking] = await Promise.all([
      c.messages.find({ userId: uid, 'match.protectedPdfs.0': { $exists: true } } as Filter<MailMessage>, {
        projection: { subject: 1, from: 1, fromEmail: 1, date: 1, attachments: 1, 'match.protectedPdfs': 1, 'match.passwordHint': 1 }, sort: { date: -1, _id: -1 },
      }).toArray(),
      c.messages.countDocuments({ userId: uid, 'attachments.0': { $exists: true }, $or: [{ match: { $exists: false } }, { 'match.v': { $lt: MATCH_VERSION } }] } as Filter<MailMessage>),
    ]);
    const items = docs.flatMap((m) => (m.match?.protectedPdfs ?? []).flatMap((p) => {
      const a = m.attachments.find((x) => x.id === p.id);
      return a ? [{
        messageId: m._id, attachmentId: a.id, filename: a.filename, size: a.size, locked: p.locked, passwordHint: m.match?.passwordHint ?? null,
        subject: m.subject, from: m.from, fromEmail: m.fromEmail, date: m.date.toISOString(),
      }] : [];
    }));
    ok(res, { items: [...items.filter((i) => i.locked), ...items.filter((i) => !i.locked)], checking });
  });

  // Saves a password that opens this PDF, and opens every other locked PDF it fits.
  router.post('/messages/:id/attachments/:attId/unlock', express.json({ limit: '1kb' }), async (req, res) => {
    const m = await own(res, req.params.id);
    const { password } = parse(unlockInput, req.body);
    const a = m.attachments.find((x) => x.id === req.params.attId);
    if (!a || a.status !== 'stored' || !a.storageKey) throw new ApiError('RESOURCE_NOT_FOUND', 'Attachment not found.');
    if (!m.match?.protectedPdfs?.some((p) => p.id === a.id && p.locked)) throw new ApiError('RESOURCE_CONFLICT', 'This PDF does not need a password.');
    const opens = await pdfOpens(await store.attachmentBytes(m.userId, a.storageKey), password);
    if (!opens) throw new ApiError('VALIDATION_ERROR', 'That password does not open this PDF.', [{ pointer: '/password', code: 'WRONG_PASSWORD', message: 'Wrong password' }]);
    if (!(await passwords(m.userId)).includes(password)) {
      await pdfPasswords.insertOne({ _id: randomUUID(), userId: m.userId, password: options.crypto.encryptJson(password), createdAt: new Date() });
    }
    ok(res, { opened: (await matchIndex.unlockWith(m.userId, password)).length });
  });

  router.patch('/messages/:id', express.json({ limit: '4kb' }), async (req, res) => {
    const m = await own(res, req.params.id);
    const body = parse(correction, req.body);
    const isFinance = body.isFinance ?? m.isFinance;
    const set: Partial<MailMessage> = { updatedAt: new Date(), userCorrected: true, ...(body.type ? { mailType: body.type } : {}), ...(body.isFinance !== undefined ? { isFinance } : {}) };
    // Marked as finance but never read for its payment: extract it next.
    if (isFinance && !m.extract && m.stage !== 'stored') Object.assign(set, { stage: 'classified', attempts: 0, error: null, claimUntil: null });
    if (body.isFinance === false) {
      // Not financial after all: remove what it added (unless already confirmed) and don't add it again.
      if (m.posting) await poster.undo(m);
      set.posting = { transaction: 'none', transactionId: null, billIds: [], note: 'You marked this email as not financial.', postedAt: new Date() };
    } else if (isFinance && m.stage === 'extracted' && (body.type || body.isFinance) && m.posting?.transaction !== 'created') {
      // Re-check whether it is a payment or a bill with the corrected type.
      set.posting = null;
      set.postClaimUntil = null;
    }
    await c.messages.updateOne({ _id: m._id, userId: m.userId }, { $set: set });
    ok(res, messageToApi({ ...m, ...set } as MailMessage));
  });

  router.post('/messages/:id/reprocess', express.json({ limit: '1kb' }), async (req, res) => {
    const m = await own(res, req.params.id);
    const { stage } = parse(reprocess, req.body);
    const set = { stage: stage === 'classify' ? 'stored' : 'classified', attempts: 0, error: null, claimUntil: null, claimToken: null, updatedAt: new Date() } as const;
    await c.messages.updateOne({ _id: m._id, userId: m.userId }, { $set: set });
    ok(res, messageToApi({ ...m, ...set }), undefined, 202);
  });

  router.delete('/messages/:id', async (req, res) => {
    const m = await own(res, req.params.id);
    await store.purge(m.userId, [m], { tombstone: true });
    res.status(204).end();
  });

  router.get('/search', async (req, res) => {
    const q = parse(searchQuery, req.query);
    if (q.amount === undefined && !q.date && !q.q) throw new ApiError('VALIDATION_ERROR', 'Give an amount, a date or text to search for.');
    const found = await search.findBills(userId(res), {
      amountPaise: q.amount === undefined ? undefined : Math.round(q.amount * 100),
      date: q.date,
      text: q.q,
      daysBefore: q.daysBefore,
      daysAfter: q.daysAfter,
      limit: q.limit,
    });
    ok(res, found.map((f) => ({ score: f.score, amountMatch: f.amountMatch, dayOffset: f.dayOffset, textMatch: f.textMatch, reasons: f.reasons, message: messageToApi(f.message) })));
  });

  const purgeFilter = (uid: string, accountId?: string, types?: readonly string[]): Filter<MailMessage> => ({
    userId: uid,
    isFinance: false,
    mailType: { $in: [...(types ?? NON_FINANCE_TYPES)] as MailMessage['mailType'][] },
    ...(accountId ? { accountId } : {}),
  });

  // What "delete non-financial mail" would remove, by type.
  router.get('/purge/preview', async (req, res) => {
    const { accountId } = parse(z.object({ accountId: id.optional() }).strict(), req.query);
    const rows = await c.messages.aggregate<{ _id: string; n: number; bytes: number }>([
      { $match: purgeFilter(userId(res), accountId) },
      {
        $group: {
          _id: '$mailType',
          n: { $sum: 1 },
          bytes: { $sum: { $add: ['$textBytes', '$htmlBytes', { $sum: { $map: { input: '$attachments', as: 'a', in: { $cond: [{ $eq: ['$$a.status', 'stored'] }, '$$a.size', 0] } } } }] } },
        },
      },
      { $sort: { n: -1 } },
    ]).toArray();
    ok(res, { types: rows.map((r) => ({ type: r._id, count: r.n, bytes: r.bytes })), total: rows.reduce((n, r) => n + r.n, 0) });
  });

  // Deletes non-financial mail (MongoDB and R2) in batches; call again while `remaining` > 0.
  router.post('/purge', express.json({ limit: '4kb' }), async (req, res) => {
    const body = parse(purgeInput, req.body);
    if (body.types?.some((t) => !NON_FINANCE_TYPES.includes(t))) {
      throw new ApiError('VALIDATION_ERROR', `Only non-financial types can be bulk deleted: ${NON_FINANCE_TYPES.join(', ')}.`);
    }
    const uid = userId(res);
    const filter = purgeFilter(uid, body.accountId, body.types);
    let purged = 0;
    while (purged < PURGE_MAX_PER_REQUEST) {
      const batch = await c.messages.find(filter, { limit: PURGE_BATCH }).toArray();
      if (!batch.length) break;
      purged += await store.purge(uid, batch, { tombstone: true });
    }
    ok(res, { purged, remaining: await c.messages.countDocuments(filter) });
  });

  router.post('/accounts/:id/sync', async (req, res) => {
    const accountId = parse(id, req.params.id);
    const account = await options.accounts.findOne({ _id: accountId, userId: userId(res) }, { projection: { _id: 1 } });
    if (!account) throw new ApiError('RESOURCE_NOT_FOUND', 'Mailbox not found.');
    if (fetch.isRunning(accountId)) throw new ApiError('RESOURCE_CONFLICT', 'This mailbox is already downloading.');
    void fetch.syncAccount(accountId).catch(() => undefined);
    ok(res, { started: true }, undefined, 202);
  });

  const userData: UserDataProvider = {
    async export(uid) {
      const messages = await c.messages
        .find({ userId: uid }, { projection: { text: 0, html: 0, textHead: 0, claimToken: 0, claimUntil: 0 }, sort: { date: -1 } })
        .toArray();
      return { mailMessages: messages.map((m) => messageToApi(m as MailMessage)) };
    },
    async delete(uid) {
      for (;;) {
        const batch = await c.messages.find({ userId: uid }, { limit: PURGE_BATCH }).toArray();
        if (!batch.length) break;
        await store.purge(uid, batch, { tombstone: false });
      }
      await pdfPasswords.deleteMany({ userId: uid });
      await c.tombstones.deleteMany({ userId: uid });
      await c.sync.deleteMany({ userId: uid });
    },
  };

  let timer: NodeJS.Timeout | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  const stopping = new AbortController();
  const loops: Promise<void>[] = [];
  const manualAi = new Map<string, Promise<void>>();
  const loop = (name: string, once: () => Promise<boolean>) =>
    (async () => {
      while (!stopping.signal.aborted) {
        let worked = false;
        try {
          worked = await once();
        } catch (error) {
          logger.warn({ event: `mail_${name}_loop_failed`, reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
        }
        if (!worked) await delay(IDLE_MS, undefined, { signal: stopping.signal }).catch(() => undefined);
      }
    })();

  return {
    router,
    userData,
    fetch,
    pipeline,
    search,
    poster,
    store,
    matchIndex,
    collections: c,
    async resumeAi(userId) {
      if (stopping.signal.aborted) throw new ApiError('SERVICE_UNAVAILABLE');
      const failed: Filter<MailMessage> = {
        userId, stage: { $in: ['stored', 'classified'] }, attempts: { $gte: MAX_ATTEMPTS },
        error: { $ne: null }, $or: [{ claimUntil: null }, { claimUntil: { $lte: new Date() } }],
      };
      const ids = await c.messages.find(failed, { projection: { _id: 1 }, limit: 100 }).map(doc => doc._id).toArray();
      const requeued = ids.length ? (await c.messages.updateMany({ ...failed, _id: { $in: ids } }, {
        $set: { attempts: 0, error: null, claimUntil: null, claimToken: null, updatedAt: new Date() },
      })).modifiedCount : 0;

      if (!timer && !manualAi.has(userId) && !stopping.signal.aborted) {
        const run = (async () => {
          const deadline = Date.now() + 60_000;
          while (!stopping.signal.aborted && Date.now() < deadline) {
            const classified = await pipeline.classifyOnce(userId);
            const extracted = await pipeline.extractOnce(userId);
            if (!classified && !extracted) break;
          }
        })().catch((error: unknown) => {
          logger.warn({ event: 'mail_admin_ai_failed', userId, reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
        }).finally(() => manualAi.delete(userId));
        manualAi.set(userId, run);
      }
      return { requeued, processing: Boolean(timer || manualAi.has(userId)) };
    },
    startWorkers() {
      if (timer) return;
      const tick = () => void fetch.tick().catch((error: unknown) => {
        logger.warn({ event: 'mail_fetch_tick_failed', reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown' });
      });
      tick();
      timer = setInterval(tick, FETCH_INTERVAL_MS);
      timer.unref();
      const retryFailed = () => void pipeline.retryFailed()
        .then((n) => { if (n) logger.info({ event: 'mail_failed_retried', count: n }); })
        .catch((error: unknown) => logger.warn({ event: 'mail_failed_retry_failed', reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown' }));
      retryFailed();
      retryTimer = setInterval(retryFailed, FAILED_RETRY_INTERVAL_MS);
      retryTimer.unref();
      void backfillAiPriority(c)
        .then((n) => { if (n) logger.info({ event: 'mail_ai_priority_backfilled', count: n }); })
        .catch((error: unknown) => logger.warn({ event: 'mail_ai_priority_backfill_failed', reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown' }));
      // Several loops at once: each AI call waits for the shared AI rate, so this only fills it.
      // Extraction is one email per call, so it gets every worker. Classify reads 40 emails per call
      // and shares the decisions.low route (16 at once) with SMS extraction, so it stops at 4.
      const workers = Math.max(1, options.aiWorkers ?? 1);
      for (let k = 0; k < workers; k++) loops.push(loop('extract', () => pipeline.extractOnce()));
      for (let k = 0; k < Math.min(4, workers); k++) loops.push(loop('classify', () => pipeline.classifyOnce()));
      // Bill-matching keys (amounts, refs, sender, links) for every mail, newest first. No AI.
      loops.push(loop('match_index', () => matchIndex.indexOnce()));
      loops.push(
        // Catches up mail extracted before posting existed, and posts that failed (retried after 10 minutes).
        loop('post', () => poster.postOnce()),
      );
    },
    async close() {
      if (timer) clearInterval(timer);
      if (retryTimer) clearInterval(retryTimer);
      stopping.abort();
      await Promise.all([fetch.stop(), ...loops, ...manualAi.values()]);
    },
  };
}
