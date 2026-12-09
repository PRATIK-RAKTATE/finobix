import { createHash, randomUUID } from 'node:crypto';
import type { ItrAcceptVerification } from '@finobix/contracts';
import type { z } from 'zod';
import type { ItrColumnMapping, ItrStatementDto, ItrStatementRowDto } from '@finobix/contracts';
import type { CryptoService } from '../../email/services/crypto.service.js';
import type { NewTransaction, TransactionsService } from '../../finance/transactions.service.js';
import { putImmutable, type BlobStore } from '../../shared/blob-store.js';
import { ApiError } from '../../shared/http.js';
import { fyOf } from '../extraction.types.js';
import type { ItrCollections, Statement, StatementRow } from '../models.js';
import { ItrVisionUnavailable, type ItrAiService } from './ai.service.js';
import type { BillsService } from './bills.service.js';
import { detectDocumentKind } from './document.service.js';
import { foreignMinor, minorUnits } from './money.js';
import { analyzeNarration, dedupeKeys, detectStatementFormat, STATEMENT_MIME, StatementParser } from './statement-parser.service.js';

import { rowChecksPassed, verificationStatus, verifyStatement } from './statement-verification.js';

export function statementDto(statement: Statement): ItrStatementDto {
  const { _id, userId: _userId, storageKey: _key, uploadId: _uploadId, sha256: _hash, password: _password, emailSearchAfter: _searchAfter, gmailSearchConsent, gmailBatch: _batch, searchPhaseStartedAt: _started, billsReadSinceMatch: _read,
    savedSearchPending: _saved, savedSearchAfter: _savedAfter, matchingStage: _stage, usage, createdAt, updatedAt, ...fields } = statement;
  return {
    id: _id, ...fields, ...(gmailSearchConsent ? { gmailSearchRequested: true } : {}), createdAt: new Date(createdAt).toISOString(), updatedAt: new Date(updatedAt).toISOString(),
    costUsd: (usage ?? []).reduce((sum, call) => sum + (call.usd ?? 0), 0),
    hasOriginal: statement.status !== 'storing',
  };
}

export function rowDto(row: StatementRow): ItrStatementRowDto {
  const { _id, userId: _userId, dedupeKey: _key, corroboratingTransactionId: _corroborating, createdAt, updatedAt, ...fields } = row;
  return { id: _id, ...fields, createdAt: new Date(createdAt).toISOString(), updatedAt: new Date(updatedAt).toISOString() };
}

export class StatementsService {
  constructor(
    private readonly c: ItrCollections,
    private readonly blobs: BlobStore,
    private readonly bills: BillsService,
    private readonly crypto: CryptoService,
    private readonly ai: ItrAiService,
    private readonly transactions: TransactionsService,
  ) {}

  async get(userId: string, id: string) {
    const entry = await this.c.statements.findOne({ userId, _id: id });
    if (!entry) throw new ApiError('RESOURCE_NOT_FOUND', 'Statement not found.');
    return entry;
  }

  async store(userId: string, fy: string, filename: string, bytes: Buffer, billId?: string, upload?: { id: string; storageKey: string; mimeType: string }) {
    const format = detectStatementFormat(bytes, filename);
    const kind = upload && detectDocumentKind(upload.mimeType, filename, bytes);
    if (!bytes.length || (!format && kind !== 'image' && kind !== 'docx')) throw new ApiError('UNSUPPORTED_MEDIA_TYPE', 'Upload a PDF, XLS, XLSX or CSV statement.');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const now = Date.now();
    const id = randomUUID();
    const initial: Statement = {
      _id: id, userId, fy, filename: filename.slice(0, 200), ...(billId ? { billId } : {}),
      source: billId ? 'email' : 'upload', mimeType: upload?.mimeType ?? STATEMENT_MIME[format!], size: bytes.length, sha256,
      ...(upload ? { uploadId: upload.id } : {}),
      storageKey: upload?.storageKey ?? `itr/statements/${id}/original`, status: 'storing', createdAt: now, updatedAt: now,
    };
    const record = await this.c.statements.findOneAndUpdate({ userId, sha256 }, { $setOnInsert: initial }, { upsert: true, returnDocument: 'after' });
    if (record!.status !== 'storing') return { statement: record!, created: false };
    await putImmutable(this.blobs, userId, record!.storageKey, bytes, initial.mimeType);
    await this.c.statements.updateOne({ userId, _id: record!._id }, { $set: { status: 'uploaded', updatedAt: Date.now() } });
    return { statement: await this.get(userId, record!._id), created: true };
  }

  async original(statement: Statement) {
    if (statement.status === 'storing') throw new ApiError('RESOURCE_CONFLICT', 'Upload the statement again to finish storing it.');
    return this.blobs.get(statement.userId, statement.storageKey);
  }

  async queue(statement: Statement, options: { mapping?: ItrColumnMapping; password?: string } = {}) {
    if (statement.status === 'storing') throw new ApiError('RESOURCE_CONFLICT', 'Upload the statement again to finish storing it.');
    const { _id, userId } = statement;
    await this.c.statements.updateOne({ userId, _id }, {
      $set: {
        status: 'uploaded', updatedAt: Date.now(),
        ...(options.mapping ? { columnMapping: options.mapping } : {}),
        ...(options.password ? { password: this.crypto.encryptJson(options.password) } : {}),
      },
      $unset: { error: '', matchingPending: '', matchingStage: '', matchingError: '', gmailSearchConsent: '', gmailBatch: '', searchPhaseStartedAt: '', billsReadSinceMatch: '', emailSearchStatus: '', emailSearchError: '', emailSearchAfter: '', savedSearchPending: '', savedSearchAfter: '', mailboxes: '', missingSms: '', corroborationConflicts: '', verification: '' },
    });
    await this.c.bills.updateMany({ userId, statementSearchIds: _id }, { $pull: { statementSearchIds: _id } });
    return statementDto(await this.get(userId, _id));
  }

  async process(statement: Statement, signal: AbortSignal, stage?: (status: 'check1' | 'check2' | 'crosscheck') => Promise<void>) {
    const { userId, _id } = statement;
    const passwords = await this.bills.passwords(userId, statement.password);
    const bytes = await this.original(statement);
    const ai = this.ai.for({ userId, kind: 'itr_statement', subjectType: 'itr_statement', subjectId: _id }, passwords);
    const parser = new StatementParser(ai);
    const parsed = await parser.parse({
      statement, bytes, passwords, signal,
      findSavedMapping: async (fingerprint) => (await this.c.mappings.findOne({ userId, fingerprint }))?.mapping,
    }).catch((error: unknown) => {
      if (error instanceof ItrVisionUnavailable) return { status: 'error' as const, message: error.message, usage: [] };
      throw error;
    });
    signal.throwIfAborted();
    const set = async (fields: Partial<Statement>) => {
      const clear = ['institution', 'accountMask', 'periodFrom', 'periodTo', 'openingBalancePaise', 'closingBalancePaise', 'pages', 'mappingPreview'] as const;
      const absent = fields.status === 'parsed' ? Object.fromEntries(clear.filter(key => fields[key] === undefined).map(key => [key, ''])) : {};
      await this.c.statements.updateOne({ userId, _id, status: 'parsing' }, {
        $set: { ...fields, updatedAt: Date.now() }, $unset: { password: '', ...absent },
      });
    };
    if (parsed.status === 'needs_mapping') {
      await set({ status: parsed.status, error: parsed.message, mappingPreview: parsed.mappingPreview, usage: parsed.usage });
      return;
    }
    if (parsed.status !== 'parsed') {
      await set({ status: parsed.status, error: parsed.message, ...('usage' in parsed ? { usage: parsed.usage } : {}) });
      return;
    }
    if (parsed.txns.length > 100_000) {
      await set({ status: 'error', error: 'Split the statement into files of at most 100,000 transactions.' });
      return;
    }
    const { meta, txns } = parsed;
    await stage?.('check1');
    const checked = verifyStatement(txns, parsed.secondRead ?? [], meta, parsed.printed ?? {}, parsed.secondMethod ?? 'unavailable');
    await stage?.('check2');
    const keys = dedupeKeys(meta.accountMask && meta.institution ? `${meta.institution}:${meta.accountMask}` : _id, txns);
    let debitTotalPaise = 0;
    let creditTotalPaise = 0;
    const now = Date.now();
    const rows = txns.map((row, i): StatementRow => {
      const { amount, balance, originalAmount, originalCurrency, ...rest } = row;
      const amountPaise = minorUnits(amount);
      if (row.direction === 'debit') debitTotalPaise += amountPaise;
      else creditTotalPaise += amountPaise;
      const narration = rest.narration.slice(0, 2000);
      const { ignoredReason: _ignored, ...details } = analyzeNarration(narration, rest.direction);
      return {
        ...rest, ...details, narration, ref: rest.ref?.slice(0, 200) ?? details.ref,
        _id: `${_id}:${keys[i]}`, userId, statementId: _id, fy: fyOf(Date.parse(rest.date)),
        amountPaise, verification: checked.rows[i], ...(balance !== undefined ? { balancePaise: minorUnits(balance) } : {}),
        ...(originalAmount !== undefined && originalCurrency && /^[A-Z]{3}$/.test(originalCurrency) && originalCurrency !== 'INR'
          ? { foreignAmount: foreignMinor(originalCurrency, originalAmount) } : {}),
        dedupeKey: keys[i], createdAt: now, updatedAt: now,
      };
    });
    if (![debitTotalPaise, creditTotalPaise].every(Number.isSafeInteger)) {
      await set({ status: 'error', error: 'The statement totals are outside the supported range.' });
      return;
    }
    for (let offset = 0; offset < rows.length; offset += 1000) {
      signal.throwIfAborted();
      await this.c.rows.bulkWrite(rows.slice(offset, offset + 1000).map(row => ({
        replaceOne: { filter: { userId, statementId: _id, _id: row._id }, replacement: row, upsert: true },
      })));
    }
    await this.c.rows.deleteMany({ userId, statementId: _id, updatedAt: { $ne: now } });
    if (statement.columnMapping && parsed.headerFingerprint && parsed.columnMapping) {
      const fingerprint = parsed.headerFingerprint;
      await this.c.mappings.updateOne({ userId, fingerprint }, {
        $set: { mapping: parsed.columnMapping }, $setOnInsert: { _id: randomUUID(), userId, fingerprint },
      }, { upsert: true });
    }
    await set({
      status: 'parsed', error: '', matchingPending: true, kind: meta.kind, parseMethod: parsed.method, usage: parsed.usage,
      ...(meta.institution ? { institution: meta.institution } : {}),
      ...(meta.accountMask ? { accountMask: meta.accountMask } : {}),
      ...(meta.periodFrom ? { periodFrom: meta.periodFrom } : {}), ...(meta.periodTo ? { periodTo: meta.periodTo } : {}),
      ...(meta.openingBalance !== undefined ? { openingBalancePaise: minorUnits(meta.openingBalance) } : {}),
      ...(meta.closingBalance !== undefined ? { closingBalancePaise: minorUnits(meta.closingBalance) } : {}),
      ...(parsed.pages ? { pages: parsed.pages } : {}),
      ...(parsed.columnMapping ? { columnMapping: parsed.columnMapping } : {}),
      ...(parsed.headerFingerprint ? { headerFingerprint: parsed.headerFingerprint } : {}),
      checks: checked.baseline, verification: checked.verification, txnCount: rows.length, debitTotalPaise, creditTotalPaise,
    });
  }

  async acceptVerification(statement: Statement, input: z.infer<typeof ItrAcceptVerification>) {
    const { userId, _id } = statement;
    const verification = statement.verification;
    if (statement.status !== 'parsed' || verification?.revision !== input.revision) {
      throw new ApiError('RESOURCE_CONFLICT', 'Review the current verification results. They may have changed.');
    }
    const eligible = new Set([...verification.check1.issues, ...verification.check2.extraRows.map(row => row.id)]);
    if (input.issues.some(issue => !eligible.has(issue))) throw new ApiError('VALIDATION_ERROR', 'An issue does not belong to this verification.');
    const filter = { userId, statementId: _id };
    const rows = await this.c.rows.find({ ...filter, _id: { $in: input.rows.map(row => row.id) } }).toArray();
    const byId = new Map(rows.map(row => [row._id, row.verification]));
    for (const row of input.rows) {
      const checks = byId.get(row.id);
      if (!checks || row.checks.some(check => check === 'check1' ? checks.check1 === 'pass' : checks.check2 === 'agree')) {
        throw new ApiError('VALIDATION_ERROR', 'Choose a failed check on a row in this statement.');
      }
    }
    if (input.rows.length) await this.c.rows.bulkWrite(input.rows.map(row => ({
      updateOne: { filter: { ...filter, _id: row.id }, update: { $addToSet: { 'verification.acceptedChecks': { $each: row.checks } } } },
    })));
    const wasVerified = verification.status === 'verified';
    verification.acceptedIssues = [...new Set([...verification.acceptedIssues, ...input.issues])];
    const all = await this.c.rows.find(filter, { projection: { verification: 1 } }).toArray();
    verification.status = verificationStatus(verification, all.map(row => row.verification));
    await this.c.statements.updateOne({ userId, _id, 'verification.revision': input.revision },
      { $set: { verification, ...(!wasVerified && verification.status === 'verified' ? { matchingPending: true } : {}), updatedAt: Date.now() } });
    return this.get(userId, _id);
  }

  async importRows(statement: Statement, ids: string[]) {
    if (statement.status !== 'parsed') throw new ApiError('RESOURCE_CONFLICT', 'Wait for statement parsing to finish.');
    const rows = await this.c.rows.find({ userId: statement.userId, statementId: statement._id, _id: { $in: ids } }).toArray();
    if (rows.length !== new Set(ids).size) throw new ApiError('RESOURCE_NOT_FOUND', 'A statement row was not found.');
    let imported = 0;
    let duplicates = 0;
    let skipped = 0;
    for (const row of rows) {
      if (statement.verification?.status !== 'verified' || !rowChecksPassed(row.verification)) { skipped++; continue; }
      const input: NewTransaction = {
        source: 'csv', sourceRef: `itr:${row.dedupeKey}`, direction: row.direction, amountPaise: row.amountPaise, currency: 'INR',
        occurredAt: new Date(`${row.date}T00:00:00+05:30`), institution: statement.institution ?? null,
        accountKind: statement.kind === 'credit_card' ? 'card' : statement.kind === 'bank' ? 'bank' : 'unknown',
        accountLast4: statement.accountMask?.slice(-4) ?? null,
        channel: row.upiVpa ? 'upi' : row.cardLast4 ? 'card' : 'other',
        counterparty: row.merchant ?? row.narration, reference: row.ref ?? null, balancePaise: row.balancePaise ?? null,
        categoryId: 'uncategorized', categorySource: 'rule', status: 'confirmed', note: null,
        foreignAmount: row.foreignAmount ?? null,
      };
      const dateDuplicate = await this.transactions.findStatementDuplicate(statement.userId, input);
      if (dateDuplicate) { duplicates++; continue; }
      const result = await this.transactions.insert(statement.userId, input, { checkDuplicates: true });
      if (!result.created) duplicates++;
      else imported++;
    }
    return { imported, duplicates, skipped };
  }
}
