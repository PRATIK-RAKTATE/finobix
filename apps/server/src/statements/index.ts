import { createHash } from 'node:crypto';
import { MAX_STATEMENT_BYTES } from '@finobix/constants';
import type { StatementUpload } from '@finobix/contracts';
import express, { type RequestHandler } from 'express';
import type { Db, Filter } from 'mongodb';
import multer from 'multer';
import { z } from 'zod';
import type { User } from '../auth/index.js';
import { putImmutable, type BlobStore } from '../shared/blob-store.js';
import { ApiError, decodeCursor, encodeCursor, ok, parse } from '../shared/http.js';
import type { UserDataProvider } from '../shared/user-data.js';

interface StatementDocument {
  _id: string;
  userId: string;
  filename: string;
  sizeBytes: number;
  createdAt: Date;
  saved: boolean;
}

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

function toApi(doc: StatementDocument): StatementUpload {
  return { id: doc._id, filename: doc.filename, sizeBytes: doc.sizeBytes, createdAt: doc.createdAt.toISOString() };
}

const storageKey = (id: string) => `statements/${id}.pdf`;

export async function createStatementsModule(db: Db, blobs: BlobStore, requireUser: RequestHandler) {
  const documents = db.collection<StatementDocument>('statement_uploads');
  const users = db.collection<User>('users');
  await documents.createIndex({ userId: 1, saved: 1, createdAt: -1, _id: -1 });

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
      $setOnInsert: { userId, filename: filename || 'statement.pdf', sizeBytes: file.size, createdAt: new Date(), saved: false },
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

  const userData: UserDataProvider = {
    async export(userId) {
      const saved = await documents.find({ userId, saved: true }).sort({ createdAt: -1, _id: -1 }).toArray();
      return { statementUploads: saved.map(toApi) };
    },
    async delete(userId) {
      for await (const doc of documents.find({ userId })) {
        await blobs.delete(userId, storageKey(doc._id));
      }
      await documents.deleteMany({ userId });
    },
  };

  return { router, userData };
}
