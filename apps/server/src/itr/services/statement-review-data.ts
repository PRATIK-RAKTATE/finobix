import type { ItrConfidenceBand, ItrReviewInvoice, ItrStatementReview } from '@finobix/contracts';
import type { Bill, ItrCollections, Match, Statement, StatementRow } from '../models.js';
import { HIGH_CONFIDENCE, MEDIUM_CONFIDENCE, TIE_MARGIN } from '../statement.types.js';
import { billDto, billFields } from './bills.service.js';
import { isMatchableBill, matchDto } from './match.service.js';

import { rowDto, statementDto } from './statements.service.js';
import { rowChecksPassed } from './statement-verification.js';

export function confidenceBand(row: Pick<StatementRow, 'direction' | 'verification'>, match?: Match, statementVerified = false): ItrConfidenceBand {
  if (row.direction !== 'debit' || !match || ['ignored', 'rejected'].includes(match.status)) return 'not_found';
  const score = match.score ?? (!match.billIds.length ? match.candidates[0]?.score : undefined);
  if (score === undefined) return match.billIds.length ? 'medium' : 'not_found';
  const leader = match.billIds[0] ?? match.candidates[0]?.billId;
  const rivals = match.candidates.filter(candidate => candidate.billId !== leader);
  const ambiguous = rivals.some(candidate => score - candidate.score < TIE_MARGIN);
  const verified = statementVerified && rowChecksPassed(row.verification) && row.verification?.corroboration !== 'conflict';
  if (score >= HIGH_CONFIDENCE && verified && !ambiguous && ['auto_matched', 'confirmed'].includes(match.status)) return 'high';
  if (score >= MEDIUM_CONFIDENCE || ambiguous) return 'medium';
  return 'low';
}

export async function statementReviewData(c: ItrCollections, statement: Statement, after = -1, limit?: number) {
  const userId = statement.userId;
  const [rows, matches] = statement.status === 'parsed' ? await Promise.all([
    c.rows.find({ userId, statementId: statement._id }).sort({ rowIndex: 1 }).toArray(),
    c.matches.find({ userId, source: 'statement', transactionId: { $regex: '^' + statement._id + ':' } }).toArray(),
  ]) : [[], []];
  const visible = rows.filter(row => row.rowIndex > after).slice(0, limit);
  const allBillIds = [...new Set(matches.flatMap(match => [...match.billIds, ...match.candidates.map(candidate => candidate.billId)]))];
  const linkedBills: Bill[] = [];
  for (let offset = 0; offset < allBillIds.length; offset += 1000) {
    linkedBills.push(...await c.bills.find({ userId, _id: { $in: allBillIds.slice(offset, offset + 1000) } }).toArray());
  }
  const bills = new Map(linkedBills.filter(isMatchableBill).map(bill => [bill._id, bill]));
  const byRow = new Map(matches.map(match => {
    const billIds = match.billIds.filter(id => bills.has(id));
    const candidates = match.candidates.filter(candidate => bills.has(candidate.billId));
    const visibleMatch = billIds.length === match.billIds.length ? { ...match, candidates }
      : { ...match, billIds, candidates, score: undefined, reasons: [] };
    return [match.transactionId, visibleMatch];
  }));
  const periodFrom = statement.periodFrom ?? rows.reduce((min, row) => !min || row.date < min ? row.date : min, '');
  const periodTo = statement.periodTo ?? rows.reduce((max, row) => row.date > max ? row.date : max, '');
  const last4 = statement.accountMask?.match(/\d{4}$/)?.[0];
  const billsWithoutPayment = last4 && periodFrom && periodTo ? (await c.bills.find({
    userId, status: { $in: ['approved', 'extracted', 'needs_review'] }, duplicateOf: { $exists: false },
    'payment.status': { $nin: ['found', 'suggested'] },
    $or: [
      { 'edits.invoiceDate': { $gte: periodFrom, $lte: periodTo } },
      { 'extraction.invoiceDate': { $gte: periodFrom, $lte: periodTo } },
    ],
  }).toArray()).filter(bill => {
    const fields = billFields(bill);
    const date = fields?.invoiceDate;
    const payment = fields?.paymentMethod ?? '';
    return isMatchableBill(bill) && date && date >= periodFrom && date <= periodTo &&
      new RegExp(`(?:^|\\D)${last4}(?:$|\\D)`).test(payment);
  }) : [];
  const matchedIds = new Set([...byRow.values()].filter(match => match.billIds.length && !['ignored', 'rejected'].includes(match.status)).flatMap(match => match.billIds));
  return { rows, visible, byRow, bills, billsWithoutPayment: billsWithoutPayment.filter(bill => !matchedIds.has(bill._id)), periodFrom, periodTo };
}


function reviewInvoice(bill: Bill, score?: number, reasons: ItrReviewInvoice['reasons'] = []): ItrReviewInvoice {
  const dto = billDto(bill);
  return {
    id: dto.id, vendor: dto.fields?.vendorName || dto.fields?.title || dto.filename,
    invoiceNumber: dto.fields?.invoiceNumber ?? null, invoiceDate: dto.fields?.invoiceDate ?? null,
    amountPaise: dto.fields?.totalPaise ?? null, filename: dto.filename,
    fileUrl: dto.hasOriginal ? `/v1/itr/bills/${dto.id}/file` : null, foundIn: dto.foundIn ?? null,
    score, reasons,
  };
}

export async function statementReview(c: ItrCollections, statement: Statement, after: number, limit: number) {
  const data = await statementReviewData(c, statement, after, limit + 1);
  const totals = { high: 0, medium: 0, low: 0, not_found: 0 };
  const verified = statement.verification?.status === 'verified';
  for (const row of data.rows) if (row.direction === 'debit') totals[confidenceBand(row, data.byRow.get(row._id), verified)]++;
  const rows = data.visible.slice(0, limit);
  const result: ItrStatementReview = {
    statement: statementDto(statement), totals, missingSms: statement.missingSms ?? [],
    billsWithoutPayment: data.billsWithoutPayment.map(bill => reviewInvoice(bill)),
    rows: rows.map(row => {
      const match = data.byRow.get(row._id);
      const reasons = match?.reasons ?? [];
      const linkedIds = new Set(match?.billIds);
      const linkedInvoices = [...linkedIds].flatMap(id => {
        const bill = data.bills.get(id);
        return bill ? [reviewInvoice(bill, match?.score, reasons)] : [];
      });
      const otherCandidates = (match?.candidates ?? []).flatMap(candidate => {
        const bill = data.bills.get(candidate.billId);
        return bill && !linkedIds.has(candidate.billId) ? [reviewInvoice(bill, candidate.score, candidate.reasons)] : [];
      });
      const bestInvoice = linkedInvoices[0] ?? otherCandidates.shift() ?? null;
      return { ...rowDto(row), match: matchDto(match ?? null), band: bestInvoice ? confidenceBand(row, match, verified) : 'not_found',
        bestInvoice, linkedInvoices, otherCandidates, reasons: reasons.length ? reasons : bestInvoice?.reasons ?? [] };
    }),
  };
  return { result, hasMore: data.visible.length > limit, last: rows.at(-1) };
}
