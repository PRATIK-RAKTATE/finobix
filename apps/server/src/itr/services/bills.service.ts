import { createHash, randomUUID } from 'node:crypto';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { ItrBillDto, ItrBillEdits, ItrBillFields, ItrSettingsInput } from '@finobix/contracts';
import type { EmailSource } from '../../email/services/attachment.service.js';
import type { CryptoService } from '../../email/services/crypto.service.js';
import { putImmutable, type BlobStore } from '../../shared/blob-store.js';
import { ApiError } from '../../shared/http.js';
import type { Bill, ItrCollections, Settings } from '../models.js';
import { ItrVisionUnavailable, redactSensitive, type ItrAiService } from './ai.service.js';
import { extractDocumentText, joinPdfPages, MAX_EXTRACTED_CHARS } from './document.service.js';
import { groupDuplicateItems } from './expense-dedupe.js';
import { MAX_UPLOAD_BYTES } from './document-upload.js';
import { invoicePageRanges, MAX_SCANNED_INVOICE_PAGES, readScannedInvoices, sliceInvoicePdf } from './invoice-pdf.js';
import { ExpenseExtractor } from './expense-extractor.service.js';
import { isDateInFy, isValidGstin, skipReasonForExtraction, validateExpense } from './expense-validation.js';
import { storedFields } from './money.js';

const zipText = promisify(gzip);
const unzipText = promisify(gunzip);
const MATCHABLE = ['extracted', 'needs_review', 'approved'] satisfies Bill['status'][];
const DEFAULT_SETTINGS = {
  senderDomains: ['amazon.in', 'amazonaws.com', 'google.com', 'microsoft.com', 'apple.com', 'razorpay.com', 'swiggy.in', 'uber.com',
    'starhealth.in', 'licindia.com', 'hdfcbank.net', 'icicibank.com', 'sbi.co.in', 'axisbank.com', 'incometax.gov.in'],
  sectionRules: [], merchantAliases: {},
} satisfies Omit<ItrSettingsInput, 'pdfPasswords'>;

export function billFields(bill: Bill): ItrBillFields | null {
  if (!bill.extraction && !bill.edits) return null;
  const base: ItrBillFields = {
    documentType: 'other', title: bill.subject, description: '', purpose: '', vendorName: '',
    vendorGstin: null, invoiceNumber: null, invoiceDate: null, paymentMethod: null, subtotalPaise: null,
    cgstPaise: null, sgstPaise: null, igstPaise: null, taxTotalPaise: null, totalPaise: null,
    foreignAmount: null, lineItems: [], itrSection: 'unknown',
  };
  return { ...base, ...bill.extraction, ...bill.edits };
}

export function billDto(bill: Bill): ItrBillDto {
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

export class BillsService {
  constructor(
    private readonly c: ItrCollections,
    private readonly email: EmailSource,
    private readonly blobs: BlobStore,
    private readonly crypto: CryptoService,
    private readonly ai: ItrAiService,
  ) {}

  async settings(userId: string) {
    const saved = await this.c.settings.findOne({ userId });
    const { senderDomains, sectionRules, merchantAliases } = saved ?? DEFAULT_SETTINGS;
    return { senderDomains, sectionRules, merchantAliases, pdfPasswordCount: saved?.passwords.length ?? 0 };
  }

  async setSettings(userId: string, input: ItrSettingsInput) {
    const { pdfPasswords, ...settings } = input;
    await this.c.settings.updateOne({ userId }, {
      $set: { ...settings, ...(pdfPasswords ? { passwords: [...new Set(pdfPasswords)].map(p => this.crypto.encryptJson(p)) } : {}) },
      $setOnInsert: { _id: userId, userId, ...(!pdfPasswords ? { passwords: [] } : {}) },
    }, { upsert: true });
    return this.settings(userId);
  }

  async passwords(userId: string, current?: Settings['passwords'][number]) {
    const saved = await this.c.settings.findOne({ userId }, { projection: { passwords: 1 } });
    return [...new Set([...(current ? [current] : []), ...(saved?.passwords ?? [])].map(p => this.crypto.decryptJson<string>(p)))];
  }

  async rememberPassword(userId: string, password: string) {
    const saved = await this.c.settings.findOne({ userId });
    const passwords = await this.passwords(userId);
    if (passwords.includes(password)) return;
    if (passwords.length >= 20) throw new ApiError('RESOURCE_CONFLICT', 'Remove a saved password before adding another.');
    if (saved) {
      await this.c.settings.updateOne({ userId }, { $push: { passwords: this.crypto.encryptJson(password) } });
    } else {
      const { pdfPasswordCount: _count, ...settings } = await this.settings(userId);
      await this.setSettings(userId, { ...settings, pdfPasswords: [password] });
    }
  }

  async get(userId: string, id: string) {
    const bill = await this.c.bills.findOne({ userId, _id: id });
    if (!bill) throw new ApiError('RESOURCE_NOT_FOUND', 'Bill not found.');
    return bill;
  }

  async original(bill: Bill, allowFetch = true, signal?: AbortSignal) {
    if (bill.storageKey) return this.blobs.get(bill.userId, bill.storageKey);
    if (!bill.messageId) throw new ApiError('RESOURCE_NOT_FOUND', 'Bill source not found.');
    if (bill.attachmentId) return (await this.email.getAttachment(bill.userId, bill.attachmentId, allowFetch, signal)).bytes;
    const message = await this.email.getSavedMessage(bill.userId, bill.messageId);
    if (!message) throw new ApiError('RESOURCE_NOT_FOUND', 'Email source not found.');
    return Buffer.from(message.textBody);
  }

  async cacheText(userId: string, id: string, text: string): Promise<string> {
    const key = `itr/text/${id}.txt.gz`;
    const bytes = await zipText(text);
    await this.c.originals.updateOne({ userId, key }, { $setOnInsert: { _id: randomUUID(), userId, key } }, { upsert: true });
    await putImmutable(this.blobs, userId, key, bytes, 'application/gzip');
    return key;
  }

  private async readCached(bill: Bill) {
    if (!bill.textKey) return null;
    try {
      return (await unzipText(await this.blobs.get(bill.userId, bill.textKey), { maxOutputLength: MAX_EXTRACTED_CHARS * 4 })).toString();
    } catch (error) {
      if (['ENOENT', 'NOT_FOUND'].includes((error as { code?: string })?.code ?? '')) return null;
      throw error;
    }
  }

  async process(bill: Bill, signal: AbortSignal, options: { deferDedupe?: boolean } = {}) {
    const { _id, userId, fy } = bill;
    const set = async (fields: Partial<Bill>, clearPassword = false) => {
      signal.throwIfAborted();
      await this.c.bills.updateOne({ userId, _id, status: 'processing' }, {
        $set: { ...fields, updatedAt: Date.now() },
        ...(clearPassword ? { $unset: { password: '', forceEscalation: '' } } : {}),
      });
    };
    const passwords = await this.passwords(userId, bill.password);
    const cache = await this.readCached(bill);
    const bytes = cache === null ? await this.original(bill, !bill.storedOnly, signal).catch(error => {
      if (bill.storedOnly && error instanceof ApiError && error.status === 404) return undefined;
      throw error;
    }) : undefined;;
    if (cache === null && !bytes) {
      await set({ status: 'needs_review', error: 'The attachment is not stored locally. Search Gmail to retrieve it.' });
      return;
    }
    if (bytes) await set({ originalReady: true });
    if (/\.(?:xls[x]?|csv|tsv)$/i.test(bill.filename) && bill.attachmentId) {
      await set({ status: 'needs_review', error: 'Spreadsheet statement. Import it from Statements to parse transactions.' }, true);
      return;
    }
    let document = cache !== null
      ? { ok: true as const, method: 'plain' as const, text: cache, pages: 1, images: [], pageTexts: undefined }
      : await extractDocumentText({ bytes: bytes!, filename: bill.filename, mimeType: bill.mimeType, passwords, explicitUpload: !!bill.uploadId });
    if (!document.ok) {
      await set({
        status: document.reason === 'needs_password' ? 'needs_password' : 'needs_review',
        error: document.reason === 'needs_password' ? document.message : 'Review the original. Text could not be read.',
      }, true);
      return;
    }
    if (bill.uploadId && !bill.pages && bytes && document.method === 'pdf_vision' && document.pages > 1) {
      if (document.pages > MAX_SCANNED_INVOICE_PAGES) {
        await set({ status: 'needs_review', error: `Split the scanned PDF into files of up to ${MAX_SCANNED_INVOICE_PAGES} pages.` }, true);
        return;
      }
      const pageTexts = await readScannedInvoices(bytes, passwords, signal).catch(error => {
        if (error instanceof ItrVisionUnavailable) return undefined;
        throw error;
      });
      if (pageTexts) document = {
        ...document, pageTexts, text: joinPdfPages(pageTexts).slice(0, MAX_EXTRACTED_CHARS), images: [],
      };
    }
    if (bill.uploadId && !bill.pages && bytes && document.pageTexts) {
      const ranges = invoicePageRanges(document.pageTexts);
      if (ranges.length > 1) {
        const pageTexts = document.pageTexts;
        const split = await this.splitUpload(bill, bytes, ranges, pageTexts, passwords, signal);
        if (!split) {
          await set({ status: 'needs_review', error: 'The invoice PDF could not be split. Review the original.' }, true);
          return;
        }
        await set({ storageKey: split, pages: ranges[0] });
        document = { ...document, text: joinPdfPages(pageTexts.slice(0, ranges[0].to)).slice(0, MAX_EXTRACTED_CHARS), pages: ranges[0].to };
      }
    }
    if (cache === null && document.text && !document.images.length) {
      signal.throwIfAborted();
      await set({ textKey: await this.cacheText(userId, bill.attachmentId ?? _id, document.text) });
    }
    const ai = this.ai.for({ userId, kind: 'itr_extract', subjectType: 'itr_bill', subjectId: _id }, passwords);
    try {
      const result = await new ExpenseExtractor(ai).extract({
        expense: bill, document, settings: await this.settings(userId), signal, forceEscalation: bill.forceEscalation,
      });
      const gstins = [...new Set((document.text.match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]\b/gi) ?? [])
        .map(value => value.toUpperCase()).filter(isValidGstin))];
      if (gstins.length === 1) result.extraction.vendorGstin = gstins[0];
      if (result.extraction.vendorGstin && !gstins.includes(result.extraction.vendorGstin)) result.extraction.vendorGstin = null;
      const source = redactSensitive(document.text, passwords).replace(/\s+/g, ' ');
      const evidence = result.extraction.evidence.filter(({ quote }) => quote.trim() &&
        (document.images.length || source.includes(quote.trim().replace(/\s+/g, ' '))));
      const validation = document.images.length ? result.validation : validateExpense(result.extraction, document.text, fy, { emailDate: bill.emailDate });
      const skipped = skipReasonForExtraction(result.extraction);
      const statement = ['bank_statement', 'card_statement'].includes(result.extraction.documentType);
      await set({
        status: skipped && !statement ? 'rejected' : validation.passed && !statement ? 'extracted' : 'needs_review',
        extraction: storedFields(result.extraction),
        evidence: evidence.slice(0, 100).map(({ field, quote }) => ({ field: field.slice(0, 100), quote: quote.slice(0, 1500) })),
        validation,
        error: statement ? 'Statement document. Import it from Statements to parse transactions.' : skipped ?? '',
        usage: result.usage,
      }, true);
      if (!options.deferDedupe) await this.dedupe(userId, fy);
    } catch (error) {
      if (!(error instanceof ItrVisionUnavailable)) throw error;
      await set({ status: 'needs_review', error: error.message }, true);
    }
  }

  private async splitUpload(bill: Bill, original: Buffer, ranges: NonNullable<Bill['pages']>[], pageTexts: string[],
    passwords: string[], signal: AbortSignal) {
    const { userId, uploadId } = bill;
    let parts: Buffer[];
    try {
      parts = await sliceInvoicePdf(original, ranges, passwords, signal);
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
    if (parts.some(bytes => bytes.length > MAX_UPLOAD_BYTES)) return undefined;
    const ids = [bill._id];
    let first: string | undefined;
    for (const [index, pages] of ranges.entries()) {
      signal.throwIfAborted();
      const bytes = parts[index];
      const hash = createHash('sha256').update(bytes).digest('hex');
      const storageKey = `itr/docs/uploads/${uploadId}/pages/${pages.from}-${pages.to}-${hash}`;
      await this.c.originals.updateOne({ userId, key: storageKey }, {
        $setOnInsert: { _id: randomUUID(), userId, key: storageKey },
      }, { upsert: true });
      await putImmutable(this.blobs, userId, storageKey, bytes, 'application/pdf');
      if (index === 0) { first = storageKey; continue; }
      const filter = { userId, uploadId, 'pages.from': pages.from };
      const existing = await this.c.bills.findOne(filter);
      if (existing) { ids.push(existing._id); continue; }
      const _id = randomUUID();
      const text = joinPdfPages(pageTexts.slice(pages.from - 1, pages.to)).slice(0, MAX_EXTRACTED_CHARS);
      const textKey = await this.cacheText(userId, _id, text);
      const child: Bill = {
        _id, userId, uploadId, fy: bill.fy, origin: bill.origin, documentSource: 'upload', status: 'candidate',
        pages, storageKey, textKey, filename: bill.filename, mimeType: 'application/pdf', originalReady: true,
        subject: bill.subject, fromEmail: '', reasons: [], emailDate: bill.emailDate,
        transactionId: bill.transactionId, createdAt: bill.createdAt + index, updatedAt: Date.now(),
      };
      await this.c.bills.insertOne(child);
      ids.push(_id);
    }
    await this.c.documents.updateOne({ userId, _id: uploadId }, { $set: { billIds: ids } });
    return first;
  }

  async dedupe(userId: string, fy: string) {
    const [bills, primaryMailbox] = await Promise.all([
      this.c.bills.find({ userId, fy, status: { $in: MATCHABLE } }).toArray(),
      this.email.primaryMailbox?.(userId),
    ]);
    const groups = groupDuplicateItems(bills.flatMap(bill => {
      const fields = billFields(bill);
      if (!fields || (fields.totalPaise === null && !fields.invoiceNumber) || fields.foreignAmount) return [];
      return [{
        _id: bill._id, status: bill.status, primaryMailbox: Boolean(primaryMailbox && bill.accountId === primaryMailbox), vendor: fields.vendorName, invoiceNumber: fields.invoiceNumber,
        amount: fields.totalPaise, date: fields.invoiceDate ? Date.parse(fields.invoiceDate) : bill.emailDate,
        documentType: fields.documentType, documentSource: bill.documentSource, emailDate: bill.emailDate,
      }];
    }));
    const primaryIds = new Map(groups.flatMap(group => group.duplicateIds.map(id => [id, group.primaryId] as const)));
    const byId = new Map(bills.map(bill => [bill._id, bill]));
    for (const group of groups) {
      const winner = byId.get(group.primaryId)!;
      if (winner.accountId !== primaryMailbox || !primaryMailbox) continue;
      const replaced = group.duplicateIds.filter(id => byId.get(id)?.accountId && byId.get(id)?.accountId !== primaryMailbox);
      const approved = replaced.map(id => byId.get(id)!).find(bill => bill.status === 'approved');
      if (approved && winner.status !== 'approved') {
        await this.c.bills.updateOne({ userId, _id: winner._id, status: { $in: ['extracted', 'needs_review'] } }, {
          $set: { status: 'approved', updatedAt: Date.now(), ...(approved.edits ? { edits: approved.edits } : {}),
            ...(approved.payment ? { payment: approved.payment } : {}) },
        });
      }
      if (replaced.length) {
        const replace = (field: 'billIds' | 'rejectedBillIds') => ({
          $reduce: {
            input: '$' + field, initialValue: [],
            in: { $let: { vars: { billId: { $cond: [{ $in: ['$$this', replaced] }, winner._id, '$$this'] } },
              in: { $cond: [{ $in: ['$$billId', '$$value'] }, '$$value', { $concatArrays: ['$$value', ['$$billId']] }] } } },
          },
        });
        await this.c.matches.updateMany({
          userId, $or: [{ billIds: { $in: replaced } }, { rejectedBillIds: { $in: replaced } }],
        }, [{ $set: { billIds: replace('billIds'), rejectedBillIds: replace('rejectedBillIds'), updatedAt: Date.now() } }]);
      }
    }
    const changes = bills.filter(bill => {
      const winner = byId.get(primaryIds.get(bill._id) ?? '');
      const replacedMailbox = winner?.accountId === primaryMailbox && bill.accountId && bill.accountId !== primaryMailbox;
      return bill.duplicateOf !== winner?._id && (bill.status !== 'approved' || replacedMailbox);
    });
    if (changes.length) await this.c.bills.bulkWrite(changes.map(bill => {
      const primary = primaryIds.get(bill._id);
      return { updateOne: { filter: { userId, _id: bill._id }, update: primary ? { $set: { duplicateOf: primary } } : { $unset: { duplicateOf: '' } } } };
    }));
  }

  async review(bill: Bill, action: 'edit' | 'approve' | 'reject', edits?: ItrBillEdits) {
    if (['processing', 'candidate', 'needs_password'].includes(bill.status) && action !== 'reject') {
      throw new ApiError('RESOURCE_CONFLICT', 'Wait for the document to finish processing.');
    }
    const patch = { ...bill.edits, ...edits };
    const fields = billFields({ ...bill, edits: bill.edits || edits ? patch : undefined });
    if (fields?.foreignAmount && fields.totalPaise !== null) {
      throw new ApiError('VALIDATION_ERROR', 'Use either an INR total or a foreign amount.');
    }
    if (action === 'approve' && ((bill.attachmentId && !bill.originalReady) || !fields || (!fields.title.trim() && !fields.vendorName.trim())
      || (fields.totalPaise === null && !fields.foreignAmount) || bill.duplicateOf
      || (fields.invoiceDate && !isDateInFy(fields.invoiceDate, bill.fy))
      || ['bank_statement', 'card_statement'].includes(fields.documentType))) {
      throw new ApiError('RESOURCE_CONFLICT', 'Approval requires a primary bill with a title or vendor, an amount and a date in the selected FY if provided.');
    }
    const status = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'needs_review';
    // Runs without the worker lease, so only apply it to the version that was checked above.
    const changed = await this.c.bills.updateOne({ userId: bill.userId, _id: bill._id, status: bill.status, updatedAt: bill.updatedAt }, {
      $set: { status, updatedAt: Math.max(Date.now(), bill.updatedAt + 1), ...(edits ? { edits: patch } : {}) },
      ...(action === 'reject' ? { $unset: { password: '', duplicateOf: '' } } : {}),
    });
    if (!changed.matchedCount) throw new ApiError('RESOURCE_CONFLICT', 'This bill changed while you were reviewing it. Reload it and try again.');
    await this.dedupe(bill.userId, bill.fy);
    return billDto(await this.get(bill.userId, bill._id));
  }
}
