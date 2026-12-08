import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import type { Response } from 'express';
import { ZipArchive } from 'archiver';
import { utils, write, type WorkBook } from 'xlsx';
import type { ItrConfidenceBand, ItrPackInclude } from '@finobix/contracts';
import type { Bill, ItrCollections, Match, Statement } from '../models.js';
import { billDto, billFields, type BillsService } from './bills.service.js';
import { confidenceBand, statementReviewData } from './statement-review-data.js';
import type { StatementsService } from './statements.service.js';

function safeSegment(value: string, bytes = 100) {
  const cleaned = value.normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').trim().replace(/^[. ]+|[. ]+$/g, '');
  let bounded = '';
  for (const character of cleaned) {
    if (Buffer.byteLength(bounded + character) > bytes) break;
    bounded += character;
  }
  bounded = bounded.replace(/[. ]+$/g, '');
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(bounded)) return '_' + bounded;
  return bounded || 'document';
}

function filenameParts(name: string) {
  const extension = /\.[a-zA-Z0-9]{1,12}$/.exec(name)?.[0] ?? '';
  return { base: safeSegment(extension ? name.slice(0, -extension.length) : name), extension };
}

const INR = '"₹"#,##0.00;[Red]-"₹"#,##0.00';
export function addMoneySheet(book: WorkBook, name: string, rows: unknown[][], columns: number[]) {
  const sheet = utils.aoa_to_sheet(rows);
  for (let r = 1; r < rows.length; r++) for (const c of columns) {
    const cell = sheet[utils.encode_cell({ r, c })];
    if (cell?.t === 'n') { cell.v /= 100; cell.z = INR; }
  }
  utils.book_append_sheet(book, sheet, name);
  return sheet;
}

function includedIds(match: Match | undefined, include: ItrPackInclude, band: ItrConfidenceBand) {
  if (!match || ['ignored', 'rejected'].includes(match.status)) return [];
  if (match.status === 'confirmed') return match.billIds;
  if (include === 'confirmed') return [];
  if (include === 'high') return band === 'high' ? match.billIds : [];
  return match.billIds.length ? match.billIds : match.candidates.slice(0, 1).map(item => item.billId);
}

function invoiceColumns(bill?: Bill) {
  const fields = bill && billFields(bill);
  if (!bill || !fields) return [];
  return [
    fields.vendorName, fields.invoiceNumber, fields.invoiceDate, fields.totalPaise, fields.vendorGstin,
    fields.taxTotalPaise ?? (fields.foreignAmount ? null : (fields.cgstPaise ?? 0) + (fields.sgstPaise ?? 0) + (fields.igstPaise ?? 0)),
    fields.itrSection, billDto(bill).foundIn ?? 'Gmail',
  ];
}

export async function appendZip(archive: ZipArchive, transfer: Promise<unknown>, name: string, bytes: Buffer) {
  const added = once(archive, 'entry');
  archive.append(bytes, { name });
  await Promise.race([added, transfer]);
}

export async function appendStatementPack(
  archive: ZipArchive, transfer: Promise<unknown>, c: ItrCollections, bills: BillsService, statements: StatementsService,
  statement: Statement, include: ItrPackInclude, root: string,
) {
  const { base, extension } = filenameParts(statement.filename);
  const data = await statementReviewData(c, statement);
  const names = new Map<string, string>();
  const bandCounts = { high: 0, medium: 0, low: 0, not_found: 0 };
  const sectionTotals = new Map<string, number>();
  const transactionRecords: unknown[][] = [[
    'Row', 'Date', 'Narration', 'Reference', 'Debit', 'Credit', 'Balance', 'Check 1', 'Check 2',
    'SMS/email confirmation', 'Match status', 'Confidence', 'Score', 'Bill file',
    'Vendor', 'Invoice number', 'Invoice date', 'Invoice amount', 'GSTIN', 'GST amount', 'Suggested ITR section', 'Found in',
  ]];
  let debitTotalPaise = 0;
  let coveredPaise = 0;
  await appendZip(archive, transfer, `${root}/${base}${extension}`, await statements.original(statement));
  for (const row of data.rows) {
    const match = data.byRow.get(row._id);
    const band = confidenceBand(row, match, statement.verification?.status === 'verified');
    const selected = includedIds(match, include, band).map(id => data.bills.get(id)).filter(bill => bill !== undefined);
    if (row.direction === 'debit') {
      bandCounts[band]++;
      debitTotalPaise += row.amountPaise;
      if (selected.length) coveredPaise += row.amountPaise;
    }
    const common = [
      row.rowIndex + 1, row.date, row.narration, row.ref,
      row.direction === 'debit' ? row.amountPaise : null, row.direction === 'credit' ? row.amountPaise : null,
      row.balancePaise,
      row.verification?.check1, row.verification?.check2, row.verification?.corroboration,
      match?.status ?? 'unmatched', band, match?.score ?? match?.candidates[0]?.score,
    ];
    if (!selected.length) transactionRecords.push(common);
    for (const [index, bill] of selected.entries()) {
      let name = names.get(bill._id);
      if (!name) {
        const fields = billFields(bill)!;
        const suffix = index ? `_${index + 1}` : '';
        const { extension: billExtension } = filenameParts(bill.filename);
        name = `bills/${String(row.rowIndex + 1).padStart(3, '0')}_${row.date}_${safeSegment(fields.vendorName, 48)}_${safeSegment(fields.invoiceNumber ?? fields.title ?? 'bill', 48)}${suffix}${billExtension}`;
        await appendZip(archive, transfer, `${root}/${name}`, await bills.original(bill, false));
        names.set(bill._id, name);
        const section = fields.itrSection;
        sectionTotals.set(section, (sectionTotals.get(section) ?? 0) + (fields.totalPaise ?? 0));
      }
      const repeated = common.map((value, column) => column >= 4 && column <= 6 ? null : value);
      transactionRecords.push([...(index ? repeated : common), name, ...invoiceColumns(bill)]);
    }
  }
  const book = utils.book_new();
  const transactions = addMoneySheet(book, 'Transactions', transactionRecords, [4, 5, 6, 17, 19]);
  for (let r = 1; r < transactionRecords.length; r++) {
    const link = transactionRecords[r][13];
    if (typeof link === 'string') utils.cell_set_hyperlink(transactions[utils.encode_cell({ r, c: 13 })], link);
  }
  addMoneySheet(book, 'Bills without payment', [[
    'Vendor', 'Invoice number', 'Invoice date', 'Invoice amount', 'GSTIN', 'GST amount', 'Suggested ITR section', 'Found in',
  ], ...data.billsWithoutPayment.map(invoiceColumns)], [3, 5]);
  addMoneySheet(book, 'Summary', [
    ['Statement summary', 'Value', 'Amount'],
    ['Filename', statement.filename], ['Institution', statement.institution], ['Account', statement.accountMask],
    ['Period from', data.periodFrom], ['Period to', data.periodTo],
    ['Opening balance', null, statement.openingBalancePaise], ['Closing balance', null, statement.closingBalancePaise],
    ['Check 1', statement.verification?.check1.result ?? 'Pending'],
    ['Check 2', statement.verification?.check2.result ?? 'Pending'],
    ['Verification', statement.verification?.status ?? 'Pending'],
    ['Payment conflicts', statement.corroborationConflicts],
    ['Possibly missing SMS', statement.missingSms?.length],
    ['Accepted issues', statement.verification?.acceptedIssues.join(', ')],
    ['Printed debit total', null, statement.verification?.check1.printedDebitTotalPaise],
    ['Printed credit total', null, statement.verification?.check1.printedCreditTotalPaise],
    ['Printed row count', statement.verification?.check1.printedTransactionCount],
    ...Object.entries(bandCounts).map(([band, count]) => [band, count]),
    ['Debit total', null, debitTotalPaise], ['Debit total covered by bills', null, coveredPaise],
    ['Debit total missing bills', null, debitTotalPaise - coveredPaise],
    ['Suggested ITR sections (confirm with your CA)'],
    ...[...sectionTotals].map(([section, amount]) => [section, null, amount]),
  ], [2]);
  await appendZip(archive, transfer, `${root}/${base}_records.xlsx`, write(book, { bookType: 'xlsx', type: 'buffer' }));
}

export async function streamStatementPack(res: Response, c: ItrCollections, bills: BillsService, statements: StatementsService,
  statement: Statement, include: ItrPackInclude) {
  const { base } = filenameParts(statement.filename);
  const archive = new ZipArchive({ zlib: { level: 6 } });
  res.attachment(base + '.zip').type('application/zip');
  const transfer = pipeline(archive, res);
  void transfer.catch(() => undefined);
  try {
    await appendStatementPack(archive, transfer, c, bills, statements, statement, include, base);
    await archive.finalize();
    await transfer;
  } catch (error) {
    archive.destroy();
    throw error;
  }
}

export function packFolder(statement: Statement) {
  return filenameParts(statement.filename).base;
}
