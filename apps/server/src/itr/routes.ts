import express, { type RequestHandler, type Response } from 'express';
import multer from 'multer';
import type { Collection, Filter } from 'mongodb';
import { z } from 'zod';
import type { ItrRunDto } from '@finobix/contracts';
import { ItrBillEdits, ItrBillStatus, ItrColumnMapping, ItrFy, ItrMatchStatus, ItrScan, ItrSection, ItrSettingsInput, ItrStatementStatus, ItrUnlock } from '@finobix/contracts';
import { MAX_ITR_FILE_BYTES } from '../email/services/attachment.service.js';
import type { CryptoService } from '../email/services/crypto.service.js';
import type { AiCallDoc } from '../finance/models.js';
import type { BlobStore } from '../shared/blob-store.js';
import { ApiError, decodeCursor, encodeCursor, ok, parse, rateLimit } from '../shared/http.js';
import type { Bill, ItrCollections, Run, Statement, StatementRow } from './models.js';
import { billDto, billFields, type BillsService } from './services/bills.service.js';
import { streamBundle } from './services/export.service.js';
import { matchDto, type MatchService } from './services/match.service.js';
import { rowDto, statementDto, type StatementsService } from './services/statements.service.js';
import type { ItrWork } from './work.js';

const json = express.json({ limit: '128kb' });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_ITR_FILE_BYTES, files: 1, fields: 1, parts: 3 } });
const id = z.string().uuid();
const rowId = z.string().max(120).regex(/^[a-zA-Z0-9:-]+$/);
const fyQuery = z.object({ fy: ItrFy }).strict();
const collectionQuery = z.object({ fy: ItrFy, limit: z.coerce.number().int().min(1).max(200).default(50), cursor: z.string().max(300).optional() });
const source = z.enum(['finance', 'statement']);
const uid = (res: Response) => res.locals.user!.id;
/** How long a user request waits for the per-user ITR lease. The worker yields to it after the current document. */
const WAIT = { waitMs: 20_000 };

async function page<T extends { _id: string; createdAt: number }>(
  collection: Collection<T>, filter: Filter<T>, limit: number, cursor?: string,
) {
  const query = { ...filter };
  if (cursor) {
    const position = decodeCursor(cursor);
    const createdAt = Number(position.sortValue);
    if (!Number.isSafeInteger(createdAt)) throw new ApiError('VALIDATION_ERROR', 'Invalid cursor.');
    Object.assign(query, { $or: [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: position.id } }] });
  }
  const rows = await collection.find(query).sort({ createdAt: -1, _id: -1 }).limit(limit + 1).toArray();
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, meta: { pagination: { limit, hasMore, nextCursor: hasMore && last ? encodeCursor(String(last.createdAt), String(last._id)) : null } } };
}

async function runDto(c: ItrCollections, calls: Collection<AiCallDoc>, run: Run): Promise<ItrRunDto> {
  const rows = await c.bills.find({ userId: run.userId, runId: run._id }, { projection: { status: 1 } }).toArray();
  const candidates = rows.length;
  const processed = rows.filter(row => row.status !== 'candidate' && row.status !== 'processing').length;
  const seconds = Math.max(1, ((run.finishedAt ?? Date.now()) - run.startedAt) / 1000);
  const [usage] = await calls.aggregate<{ costUsd: number }>([
    { $match: { userId: run.userId, kind: 'itr_extract', subjectId: { $in: rows.map(row => row._id) }, createdAt: { $gte: new Date(run.startedAt) } } },
    { $group: { _id: null, costUsd: { $sum: '$costUsd' } } },
  ]).toArray();
  return {
    id: run._id, fy: run.fy, state: run.state,
    counters: {
      emailsScanned: run.emailsScanned, candidates, processed,
      needsReview: rows.filter(b => b.status === 'needs_review').length,
      needsPassword: rows.filter(b => b.status === 'needs_password').length,
      failed: rows.filter(b => b.status === 'error').length,
    },
    progress: {
      done: processed, total: candidates, percent: candidates ? Math.round(processed * 100 / candidates) : run.state === 'completed' ? 100 : 0,
      etaSeconds: run.state === 'running' && processed ? Math.ceil((candidates - processed) * seconds / processed) : null,
    },
    costUsd: usage?.costUsd ?? 0, startedAt: new Date(run.startedAt).toISOString(),
    finishedAt: run.finishedAt ? new Date(run.finishedAt).toISOString() : null, error: run.error ?? null,
  };
}

function sendFile(res: Response, filename: string, bytes: Buffer, mimeType: string) {
  res.attachment(filename).type(mimeType).set('Content-Security-Policy', 'sandbox').send(bytes);
}

export function createItrRouter(options: {
  requireUser: RequestHandler;
  c: ItrCollections;
  calls: Collection<AiCallDoc>;
  bills: BillsService;
  statements: StatementsService;
  matches: MatchService;
  work: ItrWork;
  crypto: CryptoService;
  blobs: BlobStore;
}) {
  const { c, calls, work, bills, statements, matches, crypto, blobs } = options;
  const router = express.Router();
  router.use(options.requireUser);
  const scanLimit = rateLimit({ windowMs: 60_000, max: 6, key: (_req, res) => uid(res) });
  const uploadLimit = rateLimit({ windowMs: 60_000, max: 10, key: (_req, res) => uid(res) });

  router.get('/consent', (_req, res) => {
    ok(res, { notice: 'Scanning searches connected Gmail mailboxes for ITR-related email and can read attachments. Candidate emails, extracted bills and stored originals remain after disconnecting Gmail and are removed when you delete your Finobix account. Review suggested ITR sections with your CA.' });
  });
  router.post('/scan', scanLimit, json, async (req, res) => {
    const body = parse(ItrScan, req.body);
    const run = await work.handle(uid(res), () => work.queueRun(uid(res), body.fy, body.accountIds), WAIT);
    res.location(`/v1/itr/scan/status?fy=${run.fy}`);
    ok(res, await runDto(c, calls, run), undefined, 202);
  });
  router.get('/scan/status', async (req, res) => {
    const { fy } = parse(fyQuery, req.query);
    const userId = uid(res);
    const run = await c.runs.findOne({ userId, fy }, { sort: { startedAt: -1, _id: -1 } });
    const [statusCounts, totals] = await Promise.all([
      c.bills.aggregate<{ _id: Bill['status']; count: number }>([
        { $match: { userId, fy } }, { $group: { _id: '$status', count: { $sum: 1 } } },
      ]).toArray(),
      c.bills.find({ userId, fy, status: { $in: ['approved', 'extracted'] }, duplicateOf: { $exists: false } }, {
        projection: { extraction: 1, edits: 1 },
      }).toArray(),
    ]);
    const sections = new Map<string, { section: string; totalPaise: number; count: number }>();
    for (const bill of totals) {
      const fields = billFields(bill);
      if (!fields) continue;
      const entry = sections.get(fields.itrSection) ?? { section: fields.itrSection, totalPaise: 0, count: 0 };
      entry.totalPaise += fields.totalPaise ?? 0;
      entry.count++;
      sections.set(entry.section, entry);
    }
    ok(res, { run: run ? await runDto(c, calls, run) : null, statusCounts: Object.fromEntries(statusCounts.map(r => [r._id, r.count])), sectionTotals: [...sections.values()] });
  });
  for (const action of ['pause', 'resume', 'stop', 'retry'] as const) {
    router.post(`/scan/${action}`, json, async (req, res) => {
      const { fy } = parse(fyQuery, req.body);
      ok(res, await runDto(c, calls, await work.action(uid(res), fy, action)));
    });
  }

  router.get('/settings', async (_req, res) => { ok(res, await bills.settings(uid(res))); });
  router.put('/settings', json, async (req, res) => {
    const input = parse(ItrSettingsInput, req.body);
    ok(res, await work.handle(uid(res), () => bills.setSettings(uid(res), input), WAIT));
  });

  router.get('/bills', async (req, res) => {
    const { fy, status, section, duplicates, cursor, limit } = parse(collectionQuery.extend({
      status: ItrBillStatus.optional(), section: ItrSection.optional(), duplicates: z.enum(['true', 'false']).optional(),
    }).strict(), req.query);
    const filter: Filter<Bill> = {
      userId: uid(res), fy, ...(status ? { status } : {}),
      ...(duplicates ? { duplicateOf: { $exists: duplicates === 'true' } } : {}),
    };
    if (section) filter.$and = [{ $or: [{ 'edits.itrSection': section }, { 'edits.itrSection': { $exists: false }, 'extraction.itrSection': section }] }];
    const result = await page(c.bills, filter, limit, cursor);
    ok(res, result.items.map(billDto), result.meta);
  });
  router.get('/bills/:id', async (req, res) => {
    ok(res, billDto(await bills.get(uid(res), parse(id, req.params.id))));
  });
  router.get('/bills/:id/file', async (req, res) => {
    const userId = uid(res);
    const bill = await bills.get(userId, parse(id, req.params.id));
    const bytes = bill.originalReady || !bill.attachmentId ? await bills.original(bill, false)
      : await work.handle(userId, () => bills.original(bill), WAIT);
    const kind = bill.mimeType.toLowerCase().split(';')[0];
    const safe = ['application/pdf', 'text/plain', 'image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(kind);
    sendFile(res, bill.filename, bytes, safe ? kind : 'application/octet-stream');
  });
  router.patch('/bills/:id', json, async (req, res) => {
    const userId = uid(res);
    const billId = parse(id, req.params.id);
    const edits = parse(ItrBillEdits.refine(value => Object.keys(value).length > 0), req.body);
    // Review doesn't wait for the worker: its write is conditional on the bill not having changed.
    ok(res, await bills.review(await bills.get(userId, billId), 'edit', edits));
  });
  for (const action of ['approve', 'reject', 'reextract', 'unlock'] as const) {
    router.post(`/bills/:id/${action}`, json, async (req, res) => {
      const userId = uid(res);
      const billId = parse(id, req.params.id);
      const password = action === 'unlock' ? parse(ItrUnlock, req.body) : undefined;
      if (action === 'approve' || action === 'reject') {
        ok(res, await bills.review(await bills.get(userId, billId), action));
        return;
      }
      const result = await work.handle(userId, async () => {
        const bill = await bills.get(userId, billId);
        if (action === 'unlock' && bill.status !== 'needs_password') throw new ApiError('RESOURCE_CONFLICT', 'This bill is not waiting for a password.');
        if (['candidate', 'processing'].includes(bill.status)) throw new ApiError('RESOURCE_CONFLICT', 'Work is already queued for this bill.');
        if (password?.remember) await bills.rememberPassword(userId, password.password);
        await c.bills.updateOne({ userId, _id: billId }, {
          $set: {
            status: 'candidate', updatedAt: Date.now(), forceEscalation: action === 'reextract',
            ...(password ? { password: crypto.encryptJson(password.password) } : {}),
          }, $unset: { error: '' },
        });
        return billDto(await bills.get(userId, billId));
      }, WAIT);
      ok(res, result, undefined, 202);
    });
  }

  router.get('/export', async (req, res) => {
    const { fy } = parse(fyQuery, req.query);
    // Read-only: exporting during a scan includes whatever is approved so far.
    await streamBundle(res, c, bills, uid(res), fy);
  });

  router.post('/statements', uploadLimit, upload.single('file'), async (req, res) => {
    const { fy } = parse(fyQuery, req.body);
    if (!req.file) throw new ApiError('VALIDATION_ERROR', 'Choose a statement file.');
    const file = req.file;
    const result = await work.handle(uid(res), () => statements.store(uid(res), fy, file.originalname, file.buffer), WAIT);
    res.location(`/v1/itr/statements/${result.statement._id}`);
    ok(res, statementDto(result.statement), undefined, result.created ? 202 : 200);
  });
  router.post('/statements/import-from-email', uploadLimit, json, async (req, res) => {
    const { fy, billId } = parse(fyQuery.extend({ billId: id }).strict(), req.body);
    const userId = uid(res);
    const result = await work.handle(userId, async () => {
      const bill = await bills.get(userId, billId);
      if (!bill.attachmentId || bill.fy !== fy) throw new ApiError('VALIDATION_ERROR', 'Choose an attachment from this financial year.');
      return statements.store(userId, fy, bill.filename, await bills.original(bill), billId);
    }, WAIT);
    res.location(`/v1/itr/statements/${result.statement._id}`);
    ok(res, statementDto(result.statement), undefined, result.created ? 202 : 200);
  });
  router.get('/statements', async (req, res) => {
    const { fy, cursor, limit, status } = parse(collectionQuery.extend({ status: ItrStatementStatus.optional() }).strict(), req.query);
    const filter: Filter<Statement> = { userId: uid(res), fy, ...(status ? { status } : {}) };
    const result = await page(c.statements, filter, limit, cursor);
    ok(res, result.items.map(statementDto), result.meta);
  });
  router.get('/statements/:id', async (req, res) => {
    ok(res, statementDto(await statements.get(uid(res), parse(id, req.params.id))));
  });
  router.get('/statements/:id/file', async (req, res) => {
    const statement = await statements.get(uid(res), parse(id, req.params.id));
    sendFile(res, statement.filename, await statements.original(statement), statement.mimeType);
  });
  router.get('/statements/:id/rows', async (req, res) => {
    const userId = uid(res);
    const statement = await statements.get(userId, parse(id, req.params.id));
    const { cursor, limit, around, radius } = parse(collectionQuery.omit({ fy: true }).extend({
      around: rowId.optional(), radius: z.coerce.number().int().min(1).max(50).default(8),
    }).strict(), req.query);
    if (statement.status !== 'parsed') throw new ApiError('RESOURCE_CONFLICT', 'Wait for the statement to finish parsing.');
    const filter: Filter<StatementRow> = { userId, statementId: statement._id };
    if (around) {
      const row = await c.rows.findOne({ ...filter, _id: around });
      if (!row) throw new ApiError('RESOURCE_NOT_FOUND', 'Statement row not found.');
      filter.rowIndex = { $gte: row.rowIndex - radius, $lte: row.rowIndex + radius };
      ok(res, (await c.rows.find(filter).sort({ rowIndex: 1 }).toArray()).map(rowDto));
      return;
    }
    const rowCursor = cursor ? Number(decodeCursor(cursor).sortValue) : -1;
    if (!Number.isInteger(rowCursor)) throw new ApiError('VALIDATION_ERROR', 'Invalid cursor.');
    const rows = await c.rows.find({ ...filter, rowIndex: { $gt: rowCursor } }).sort({ rowIndex: 1 }).limit(limit + 1).toArray();
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    const hasMore = rows.length > limit;
    const byId = new Map((await c.matches.find({ userId, source: 'statement', transactionId: { $in: items.map(row => row._id) } }).toArray()).map(match => [match.transactionId, match]));
    ok(res, items.map(row => ({ ...rowDto(row), match: matchDto(byId.get(row._id) ?? null) })), {
      pagination: { limit, hasMore, nextCursor: hasMore && last ? encodeCursor(String(last.rowIndex), last._id) : null },
    });
  });
  router.post('/statements/:id/reparse', async (req, res) => {
    const userId = uid(res);
    const statementId = parse(id, req.params.id);
    ok(res, await work.handle(userId, async () => statements.queue(await statements.get(userId, statementId)), WAIT), undefined, 202);
  });
  router.post('/statements/:id/unlock', json, async (req, res) => {
    const userId = uid(res);
    const statementId = parse(id, req.params.id);
    const input = parse(ItrUnlock, req.body);
    const result = await work.handle(userId, async () => {
      const statement = await statements.get(userId, statementId);
      if (statement.status !== 'needs_password') throw new ApiError('RESOURCE_CONFLICT', 'The statement is not waiting for a password.');
      if (input.remember) await bills.rememberPassword(userId, input.password);
      return statements.queue(statement, { password: input.password });
    }, WAIT);
    ok(res, result, undefined, 202);
  });
  router.put('/statements/:id/mapping', json, async (req, res) => {
    const userId = uid(res);
    const statementId = parse(id, req.params.id);
    const { mapping } = parse(z.object({ mapping: ItrColumnMapping }).strict(), req.body);
    ok(res, await work.handle(userId, async () => {
      const statement = await statements.get(userId, statementId);
      if (!['needs_mapping', 'parsed'].includes(statement.status)) throw new ApiError('RESOURCE_CONFLICT', 'Wait until the spreadsheet is ready for mapping.');
      if (statement.mimeType === 'application/pdf') throw new ApiError('VALIDATION_ERROR', 'Column mapping is available for spreadsheets.');
      return statements.queue(statement, { mapping });
    }, WAIT), undefined, 202);
  });
  router.post('/statements/:id/import-rows', json, async (req, res) => {
    const userId = uid(res);
    const statementId = parse(id, req.params.id);
    const { ids } = parse(z.object({ ids: z.array(rowId).min(1).max(200) }).strict(), req.body);
    ok(res, await work.handle(userId, async () => statements.importRows(await statements.get(userId, statementId), ids), WAIT));
  });
  router.delete('/statements/:id', async (req, res) => {
    const userId = uid(res);
    const statementId = parse(id, req.params.id);
    await work.handle(userId, async () => {
      const statement = await statements.get(userId, statementId);
      await blobs.delete(userId, statement.storageKey);
      const existing = await c.matches.find({ userId, source: 'statement', transactionId: { $regex: '^' + statementId + ':' } }).toArray();
      await c.matches.deleteMany({ userId, source: 'statement', transactionId: { $regex: '^' + statementId + ':' } });
      await c.rows.deleteMany({ userId, statementId });
      await c.statements.deleteOne({ userId, _id: statementId });
      await matches.syncPayments(userId, new Set(existing.flatMap(row => row.billIds)));
    }, WAIT);
    res.status(204).end();
  });

  router.post('/reconcile', scanLimit, json, async (req, res) => {
    const { fy } = parse(fyQuery, req.body);
    ok(res, await work.handle(uid(res), signal => matches.reconcile(uid(res), fy, signal), WAIT));
  });
  router.get('/reconcile/summary', async (req, res) => {
    const { fy } = parse(fyQuery, req.query);
    const counts = await c.matches.aggregate<{ _id: string; count: number }>([
      { $match: { userId: uid(res), fy } }, { $group: { _id: '$status', count: { $sum: 1 } } },
    ]).toArray();
    ok(res, { fy, counts: Object.fromEntries(counts.map(row => [row._id, row.count])) });
  });
  router.get('/transactions', async (req, res) => {
    const { fy, status, limit, cursor } = parse(collectionQuery.extend({ status: ItrMatchStatus.optional() }).strict(), req.query);
    const position = cursor ? decodeCursor(cursor) : null;
    const updatedAt = position ? Number(position.sortValue) : 0;
    if (position && !Number.isSafeInteger(updatedAt)) throw new ApiError('VALIDATION_ERROR', 'Invalid cursor.');
    const existing = await c.matches.find({
      userId: uid(res), fy, ...(status ? { status } : {}),
      ...(position ? { $or: [{ updatedAt: { $lt: updatedAt } }, { updatedAt, _id: { $lt: position.id } }] } : {}),
    }).sort({ updatedAt: -1, _id: -1 }).limit(limit + 1).toArray();
    const visible = existing.slice(0, limit);
    const last = visible.at(-1);
    const hasMore = existing.length > limit;
    ok(res, visible.map(matchDto), { pagination: { limit, hasMore, nextCursor: hasMore && last ? encodeCursor(String(last.updatedAt), last._id) : null } });
  });
  router.get('/transactions/:source/:id', async (req, res) => {
    ok(res, await matches.detail(uid(res), parse(source, req.params.source), parse(rowId, req.params.id)));
  });
  for (const action of ['confirm', 'reject', 'ignore', 'unlink', 'find-in-email'] as const) {
    router.post(`/transactions/:source/:id/${action}`, json, async (req, res) => {
      const userId = uid(res);
      const sourceKind = parse(source, req.params.source);
      const txId = parse(rowId, req.params.id);
      const result = await work.handle(userId, async () => {
        const txn = await matches.row(userId, sourceKind, txId);
        if (action === 'find-in-email') {
          parse(z.object({ consent: z.literal(true) }).strict(), req.body);
          const { fy, query } = matches.findEmailQuery(txn);
          return runDto(c, calls, await work.queueRun(userId, fy, [], query));
        }
        const { billIds } = parse(z.object({ billIds: z.array(id).max(10).default([]) }).strict(), req.body ?? {});
        return matches.review(userId, txn, action, billIds);
      }, WAIT);
      ok(res, result, undefined, action === 'find-in-email' ? 202 : 200);
    });
  }
  return router;
}
