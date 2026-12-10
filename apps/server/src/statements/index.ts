import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { MAX_STATEMENT_BYTES } from '@finobix/constants';
import type { StatementExtraction, StatementRow, StatementUpload } from '@finobix/contracts';
import express, { type RequestHandler } from 'express';
import type { Db, Filter } from 'mongodb';
import multer from 'multer';
import { z } from 'zod';
import type { User } from '../auth/index.js';
import { logger } from '../brainer/observe.js';
import type { CryptoService } from '../email/services/crypto.service.js';
import { putImmutable, type BlobStore } from '../shared/blob-store.js';
import { ApiError, decodeCursor, encodeCursor, ok, parse } from '../shared/http.js';
import type { UserDataProvider } from '../shared/user-data.js';
import type { StatementAi } from './ai.js';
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

function toApi(doc: StatementDocument): StatementUpload {
  return { id: doc._id, filename: doc.filename, sizeBytes: doc.sizeBytes, createdAt: doc.createdAt.toISOString(), extraction: extractionToApi(doc.extraction) };
}

function rowToApi(r: StoredRow): StatementRow {
  return {
    index: r.index, page: r.page, date: r.date, narration: r.narration, ref: r.ref, direction: r.direction,
    amountPaise: r.amountPaise, balancePaise: r.balancePaise, flags: r.flags,
  };
}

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
}) {
  const { db, blobs, requireUser, crypto } = options;
  const c = await statementCollections(db);
  const documents = c.documents;
  const users = db.collection<User>('users');
  await documents.createIndex({ userId: 1, saved: 1, createdAt: -1, _id: -1 });

  /** Passwords the user typed for their statements, decrypted. */
  const statementPasswords = async (userId: string) => {
    const docs = await documents.find({ userId, password: { $type: 'object' } }, { projection: { password: 1 } }).toArray();
    return [...new Set(docs.flatMap((d) => { try { return [crypto.decryptJson<string>(d.password!)]; } catch { return []; } }))];
  };
  const extractor = new StatementExtractor(c, blobs, options.ai, async (userId) => [
    ...await statementPasswords(userId), ...(await options.otherPasswords?.(userId) ?? []),
  ]);
  // Statements uploaded before reading existed (or while it was off) are queued once.
  const queued = await documents.updateMany({ saved: true, extraction: { $exists: false } }, { $set: { extraction: freshExtraction() } });
  if (queued.modifiedCount) logger.info({ event: 'statements_queued', count: queued.modifiedCount });

  const router = express.Router();
  router.use(requireUser);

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
    ok(res, items.map(toApi), {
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
    ok(res, toApi(doc), undefined, created ? 201 : 200);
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
    ok(res, toApi(await owned(res.locals.user!.id, req.params.id)));
  });

  router.get('/:id/rows', async (req, res) => {
    const doc = await owned(res.locals.user!.id, req.params.id);
    const { limit, cursor } = parse(rowsQuery, req.query);
    const rows = await c.rows.find({ statementId: doc._id, userId: doc.userId, ...(cursor !== undefined ? { index: { $gt: cursor } } : {}) })
      .sort({ index: 1 }).limit(limit + 1).toArray();
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    ok(res, page.map(rowToApi), { pagination: { limit, hasMore, nextCursor: hasMore ? String(page.at(-1)!.index) : null } });
  });

  const restart = async (doc: StatementDocument, extra: Partial<StatementDocument> = {}) => {
    await Promise.all([c.chunks.deleteMany({ statementId: doc._id }), c.rows.deleteMany({ statementId: doc._id })]);
    await documents.updateOne(
      { _id: doc._id, userId: doc.userId, 'extraction.status': { $in: RESTARTABLE } },
      { $set: { ...extra, extraction: freshExtraction() } },
    );
    return (await documents.findOne({ _id: doc._id }))!;
  };

  router.post('/:id/extract', async (req, res) => {
    const doc = await owned(res.locals.user!.id, req.params.id);
    if (doc.extraction && !RESTARTABLE.includes(doc.extraction.status)) throw new ApiError('RESOURCE_CONFLICT', 'This statement is already being read.');
    ok(res, toApi(await restart(doc)), undefined, 202);
  });

  router.post('/:id/password', async (req, res) => {
    const doc = await owned(res.locals.user!.id, req.params.id);
    const { password } = parse(passwordBody, req.body ?? {});
    if (doc.extraction?.status !== 'needs_password') throw new ApiError('RESOURCE_CONFLICT', 'This statement does not need a password.');
    const pdf = await StatementExtractor.open(await blobs.get(doc.userId, storageKey(doc._id)), [password]).catch(() => undefined);
    if (!pdf) throw new ApiError('VALIDATION_ERROR', 'That password does not open this PDF.', [{ pointer: '/password', code: 'WRONG_PASSWORD', message: 'Wrong password' }]);
    ok(res, toApi(await restart(doc, { password: crypto.encryptJson(password) })), undefined, 202);
  });

  const userData: UserDataProvider = {
    async export(userId) {
      const saved = await documents.find({ userId, saved: true }).sort({ createdAt: -1, _id: -1 }).toArray();
      const rows = await c.rows.find({ userId }).sort({ statementId: 1, index: 1 }).toArray();
      return { statementUploads: saved.map(toApi), statementRows: rows.map((r) => ({ statementId: r.statementId, ...rowToApi(r) })) };
    },
    async delete(userId) {
      for await (const doc of documents.find({ userId })) {
        await blobs.delete(userId, storageKey(doc._id));
      }
      await Promise.all([c.rows.deleteMany({ userId }), c.chunks.deleteMany({ userId })]);
      await documents.deleteMany({ userId });
    },
  };

  const stopping = new AbortController();
  const loops: Promise<void>[] = [];
  return {
    router,
    userData,
    extractor,
    /** PDF passwords the user typed for statements; also tried on locked mail attachments. */
    passwords: statementPasswords,
    startWorkers() {
      if (loops.length) return;
      for (let i = 0; i < WORKERS; i++) {
        loops.push((async () => {
          while (!stopping.signal.aborted) {
            let worked = false;
            try {
              worked = await extractor.runOnce();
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
