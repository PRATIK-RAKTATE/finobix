import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import type { Response } from 'express';
import { ZipArchive } from 'archiver';
import { utils, write } from 'xlsx';
import type { ItrSection } from '@finobix/contracts';
import type { ItrCollections } from '../models.js';
import { billFields, type BillsService } from './bills.service.js';
import { addMoneySheet, appendStatementPack, packFolder } from './statement-pack.service.js';
import type { StatementsService } from './statements.service.js';

export function csvCell(value: unknown): string {
  if (value == null) return '';
  const text = String(value);
  // Spreadsheet software treats values starting with these characters as formulas.
  const safe = typeof value === 'string' && /^\s*[=+\-@\t\r]/.test(text) && !/^-\d+\.\d{2}$/.test(text) ? "'" + text : text;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

function csv(rows: unknown[][]) {
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function segment(value: string) {
  const cleaned = value.normalize('NFKC').replace(/[^\p{L}\p{N} ._-]/gu, '-').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80);
  return cleaned || 'document';
}

export async function streamBundle(res: Response, c: ItrCollections, bills: BillsService, statements: StatementsService, userId: string, fy: string) {
  const archive = new ZipArchive({ zlib: { level: 6 } });
  res.attachment(`finobix-itr-${fy}.zip`).type('application/zip');
  const transfer = pipeline(archive, res);
  // Handle an early disconnect while the source is reading from storage.
  void transfer.catch(() => undefined);
  const summary = new Map<ItrSection, { count: number; totalPaise: number; taxPaise: number }>();
  const ledger: unknown[][] = [[
    'Bill ID', 'Invoice date', 'Vendor', 'Title', 'Invoice number', 'Suggested ITR section', 'Total', 'Tax',
    'Currency', 'Foreign amount minor units', 'Foreign decimals', 'Payment status', 'Archived document',
  ]];
  const needsReview: unknown[][] = [['Bill ID', 'Status', 'Suggested ITR section', 'Reason']];
  try {
    for await (const bill of c.bills.find({ userId, fy, status: 'approved', duplicateOf: { $exists: false } }).sort({ emailDate: 1, _id: 1 })) {
      if (res.destroyed) throw new Error('Export connection closed');
      const fields = billFields(bill);
      if (!fields) continue;
      const section = fields.itrSection;
      const name = `${section}/${bill._id}-${segment(bill.filename)}`;
      const bytes = await bills.original(bill, false);
      const added = once(archive, 'entry');
      archive.append(bytes, { name });
      await Promise.race([added, transfer]);
      const gst = fields.taxTotalPaise ?? (fields.cgstPaise ?? 0) + (fields.sgstPaise ?? 0) + (fields.igstPaise ?? 0);
      const subtotal = summary.get(section) ?? { count: 0, totalPaise: 0, taxPaise: 0 };
      subtotal.count++;
      subtotal.totalPaise += fields.totalPaise ?? 0;
      subtotal.taxPaise += gst;
      summary.set(section, subtotal);
      ledger.push([
        bill._id, fields.invoiceDate ?? '', fields.vendorName, fields.title, fields.invoiceNumber, section,
        fields.totalPaise, fields.foreignAmount ? null : gst,
        fields.foreignAmount?.currency ?? 'INR', fields.foreignAmount?.amountMinor, fields.foreignAmount?.decimals,
        bill.payment?.status ?? 'none', name,
      ]);
    }
    for await (const bill of c.bills.find({ userId, fy, status: { $in: ['extracted', 'needs_review', 'needs_password', 'error', 'candidate', 'processing'] } })) {
      needsReview.push([
        bill._id, bill.status, billFields(bill)?.itrSection ?? '',
        bill.duplicateOf ? 'Duplicate of ' + bill.duplicateOf : (bill.error || bill.validation?.issues.map(issue => issue.code).join(', ') || 'Awaiting approval'),
      ]);
    }
    const summaryRows = [
      ['Suggested ITR section (confirm with your CA)', 'Approved bills', 'Total', 'Tax'],
      ...[...summary].sort(([a], [b]) => a.localeCompare(b)).map(([section, totals]) =>
        [section, totals.count, totals.totalPaise, totals.taxPaise]),
    ];
    const book = utils.book_new();
    addMoneySheet(book, 'Ledger', ledger, [6, 7]);
    addMoneySheet(book, 'Summary', summaryRows, [2, 3]);
    utils.book_append_sheet(book, utils.aoa_to_sheet(needsReview), 'Needs review');
    for (const [rows, columns] of [[ledger, [6, 7]], [summaryRows, [2, 3]]] as const) {
      for (const column of columns) rows[0][column] += ' (paise)';
    }
    archive.append(csv(ledger), { name: 'ledger.csv' });
    archive.append(csv(needsReview), { name: 'needs-review.csv' });
    archive.append(csv(summaryRows), { name: 'summary.csv' });
    archive.append(write(book, { type: 'buffer', bookType: 'xlsx' }), { name: 'ledger.xlsx' });
    const roots = new Set<string>();
    for await (const statement of c.statements.find({ userId, fy, status: { $ne: 'storing' } }).sort({ createdAt: 1, _id: 1 })) {
      const base = packFolder(statement);
      let root = base;
      for (let n = 2; roots.has(root.toLowerCase()); n++) root = `${base}_${n}`;
      roots.add(root.toLowerCase());
      await appendStatementPack(archive, transfer, c, bills, statements, statement, 'confirmed', `statements/${root}`);
    }
    await archive.finalize();
    await transfer;
  } catch (error) {
    archive.abort();
    archive.destroy();
    throw error;
  }
}
