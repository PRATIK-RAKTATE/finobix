import type { ItrBillDto, ItrBillFields, ItrDocumentDto, ItrStatementDto, ItrStatementRowDto } from '@finobix/contracts';
import type { Db } from 'mongodb';
import type { EmailAttachment } from '../email/models.js';
import type { CryptoService } from '../email/services/crypto.service.js';
import type { BlobStore } from '../shared/blob-store.js';
import type { UserDataProvider } from '../shared/user-data.js';
import { itrCollections, type Bill, type ItrDocument, type Statement, type StatementRow } from './models.js';

function billFields(bill: Bill): ItrBillFields | null {
  if (!bill.extraction && !bill.edits) return null;
  const base: ItrBillFields = {
    documentType: 'other', title: bill.subject, description: '', purpose: '', vendorName: '',
    vendorGstin: null, invoiceNumber: null, invoiceDate: null, paymentMethod: null, subtotalPaise: null,
    cgstPaise: null, sgstPaise: null, igstPaise: null, taxTotalPaise: null, totalPaise: null,
    foreignAmount: null, lineItems: [], itrSection: 'unknown',
  };
  return { ...base, ...bill.extraction, ...bill.edits };
}

function billDto(bill: Bill): ItrBillDto {
  return {
    id: bill._id, fy: bill.fy, filename: bill.filename, mimeType: bill.mimeType, documentSource: bill.documentSource,
    origin: bill.origin ?? 'gmail', uploadId: bill.uploadId, pages: bill.pages, transactionId: bill.transactionId,
    foundIn: bill.origin === 'upload' ? 'Uploaded' : bill.origin === 'capture' ? 'Phone capture' : bill.mailbox,
    emailDate: new Date(bill.emailDate).toISOString(), subject: bill.subject, fromEmail: bill.fromEmail,
    status: bill.status, fields: billFields(bill), evidence: bill.evidence ?? [], validation: bill.validation ?? null,
    duplicateOf: bill.duplicateOf ?? null, payment: bill.payment ?? null, error: bill.error ?? null,
    hasOriginal: Boolean(bill.originalReady || !bill.attachmentId), updatedAt: new Date(bill.updatedAt).toISOString(),
  };
}

/** Without what the AI reading cost: that is for admins only. */
function statementDto(statement: Statement): Omit<ItrStatementDto, 'costUsd'> {
  const { _id, userId: _userId, storageKey: _key, uploadId: _uploadId, sha256: _hash, password: _password, emailSearchAfter: _searchAfter, gmailSearchConsent, gmailBatch: _batch, searchPhaseStartedAt: _started, billsReadSinceMatch: _read,
    savedSearchPending: _saved, savedSearchAfter: _savedAfter, matchingStage: _stage, usage: _usage, createdAt, updatedAt, ...fields } = statement;
  return {
    id: _id, ...fields, ...(gmailSearchConsent ? { gmailSearchRequested: true } : {}), createdAt: new Date(createdAt).toISOString(), updatedAt: new Date(updatedAt).toISOString(),
    hasOriginal: statement.status !== 'storing',
  };
}

function rowDto(row: StatementRow): ItrStatementRowDto {
  const { _id, userId: _userId, dedupeKey: _key, corroboratingTransactionId: _corroborating, createdAt, updatedAt, ...fields } = row;
  return { id: _id, ...fields, createdAt: new Date(createdAt).toISOString(), updatedAt: new Date(updatedAt).toISOString() };
}

function documentDto(doc: ItrDocument): ItrDocumentDto {
  const { _id, filename, mimeType, size, origin, fy, status, createdAt, updatedAt } = doc;
  return {
    id: _id, filename, mimeType, size, origin, fy, status, kind: doc.kind ?? null,
    statementId: doc.statementId ?? null, billIds: doc.billIds ?? [], error: doc.error ?? null,
    createdAt: new Date(createdAt).toISOString(), updatedAt: new Date(updatedAt).toISOString(),
  };
}

export function legacyItrData(db: Db, blobs: BlobStore, crypto: CryptoService) {
  const c = itrCollections(db);
  const attachments = db.collection<EmailAttachment>('email_attachments');
  const messages = db.collection('email_messages_lite');
  const userData: UserDataProvider = {
    async export(userId) {
      const [bills, statements, documents] = await Promise.all([
        c.bills.find({ userId }).toArray(),
        c.statements.find({ userId }).toArray(),
        c.documents.find({ userId }).toArray(),
      ]);
      const rows = await c.rows.find({
        userId, statementId: { $in: statements.filter(statement => statement.status === 'parsed').map(statement => statement._id) },
      }).toArray();
      return {
        itrDocuments: documents.map(documentDto), itrBills: bills.map(billDto),
        itrStatements: statements.map(statementDto), itrStatementTransactions: rows.map(rowDto),
      };
    },
    async delete(userId) {
      for await (const statement of c.statements.find({ userId, uploadId: { $exists: false } })) {
        await blobs.delete(userId, statement.storageKey);
      }
      for await (const original of c.originals.find({ userId })) await blobs.delete(userId, original.key);
      for await (const attachment of attachments.find({ userId })) await blobs.delete(userId, attachment.storageKey);
      await Promise.all([
        ...Object.values(c).map(collection => collection.deleteMany({ userId })),
        attachments.deleteMany({ userId }), messages.deleteMany({ userId }),
      ]);
    },
  };
  return {
    userData,
    async pdfPasswords(userId: string) {
      const saved = await c.settings.findOne({ userId }, { projection: { passwords: 1 } });
      return [...new Set((saved?.passwords ?? []).map(password => crypto.decryptJson<string>(password)))];
    },
  };
}
