import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import type { Response } from 'express';
import { ZipArchive } from 'archiver';
import type { ItrSection } from '@finobix/contracts';
import type { ItrCollections } from '../models.js';
import { billFields, type BillsService } from './bills.service.js';
import { formatPaise } from './money.js';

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

export async function streamBundle(res: Response, c: ItrCollections, bills: BillsService, userId: string, fy: string) {
  const archive = new ZipArchive({ zlib: { level: 6 } });
  res.attachment(`finobix-itr-${fy}.zip`).type('application/zip');
  const transfer = pipeline(archive, res);
  // Handle an early disconnect while the source is reading from storage.
  void transfer.catch(() => undefined);
  const summary = new Map<ItrSection, { count: number; totalPaise: number; taxPaise: number }>();
  const ledger: unknown[][] = [[
    'Bill ID', 'Invoice date', 'Vendor', 'Title', 'Invoice number', 'Suggested ITR section', 'Total INR', 'Tax INR',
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
        formatPaise(fields.totalPaise), fields.foreignAmount ? '' : formatPaise(gst),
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
    archive.append(csv(ledger), { name: 'ledger.csv' });
    archive.append(csv(needsReview), { name: 'needs-review.csv' });
    archive.append(csv([
      ['Suggested ITR section (confirm with your CA)', 'Approved bills', 'Total INR', 'Tax INR'],
      ...[...summary].sort(([a], [b]) => a.localeCompare(b)).map(([section, totals]) =>
        [section, totals.count, formatPaise(totals.totalPaise), formatPaise(totals.taxPaise)]),
    ]), { name: 'summary.csv' });
    await archive.finalize();
    await transfer;
  } catch (error) {
    archive.abort();
    archive.destroy();
    throw error;
  }
}
