import { randomUUID } from 'node:crypto';
import type { ItrBillSourceAmounts, ItrMatchDto } from '@finobix/contracts';
import type { AnyBulkWriteOperation } from 'mongodb';
import type { TransactionDoc } from '../../finance/models.js';
import { toApi } from '../../finance/transactions.service.js';
import { ApiError } from '../../shared/http.js';
import { fyOf, fyRange } from '../extraction.types.js';
import type { Bill, ItrCollections, Match, Statement, StatementRow, TransactionCollection } from '../models.js';
import { TIEBREAK_JSON_SCHEMA, TIEBREAK_SCHEMA_NAME, buildTiebreakMessages } from '../prompts/statement.js';
import { LOCKED_MATCH_STATUSES, matchTiebreakSchema } from '../statement.types.js';
import type { ItrAiService } from './ai.service.js';
import { billDto, billFields, type BillsService } from './bills.service.js';
import { parseJsonLoose } from './expense-extractor.service.js';
import { assignMatches, domainLabel, MAX_TIEBREAKS, paymentFor, scorePair, statementLabel, type MatchBill, type MatchDecision, type MatchTxn } from './match-rules.js';
import { analyzeNarration } from './statement-parser.service.js';
import { rowChecksPassed } from './statement-verification.js';
import { rowDto } from './statements.service.js';

const DAY = 86_400_000;
const BILL_STATUSES: Bill['status'][] = ['approved', 'extracted', 'needs_review'];
const NON_BILLS = ['bank_statement', 'card_statement', 'form16', 'form26as_ais', 'broker_pnl', 'mf_cas'];

function istDate(time: number) {
  return new Date(time + 330 * 60_000).toISOString().slice(0, 10);
}

function itemId(source: Match['source'], id: string) {
  return source + ':' + id;
}

export function isMatchableBill(bill: Bill) {
  const fields = billFields(bill);
  return !bill.duplicateOf && BILL_STATUSES.includes(bill.status) && fields
    && !NON_BILLS.includes(fields.documentType) && ((fields.totalPaise ?? 0) > 0 || (fields.foreignAmount?.amountMinor ?? 0) > 0);
}

function adaptBill(bill: Bill, alias: (name: string) => string): MatchBill | undefined {
  if (!isMatchableBill(bill)) return undefined;
  const fields = billFields(bill)!;
  const emailDate = istDate(bill.emailDate);
  return {
    _id: bill._id, date: fields.invoiceDate ?? emailDate, emailDate,
    amountPaise: fields.totalPaise, amountMinor: fields.foreignAmount?.amountMinor ?? null,
    currency: fields.foreignAmount?.currency ?? 'INR', vendor: alias(fields.vendorName),
    domain: domainLabel(bill.fromEmail.split('@').at(-1) ?? ''), invoiceNumber: fields.invoiceNumber,
    paymentMethod: fields.paymentMethod,
    text: (bill.evidence ?? []).map(e => e.quote).join(' ').toLowerCase().replace(/[^a-z0-9]+/g, ''),
  };
}

function toRuleMatch(match?: Match): MatchTxn['match'] {
  return {
    status: match?.status ?? 'unmatched', expenseIds: match?.billIds ?? [], rejectedExpenseIds: match?.rejectedBillIds ?? [],
    reasons: match?.reasons ?? [], candidates: (match?.candidates ?? []).map(c => ({ expenseId: c.billId, score: c.score })),
  };
}

type SourceRow = { source: 'finance'; doc: TransactionDoc; fy: string; label: string; txn: MatchTxn }
  | { source: 'statement'; doc: StatementRow; fy: string; label: string; txn: MatchTxn };

function financeRow(doc: TransactionDoc): SourceRow {
  const when = doc.occurredAt.getTime();
  const narration = [doc.counterparty ?? '', doc.reference ?? ''].filter(Boolean).join(' ');
  const details = analyzeNarration(narration, doc.direction);
  const account = doc.institution ?? 'Finobix';
  return {
    source: 'finance', doc, fy: fyOf(when), label: [account, doc.accountLast4 ? `XX${doc.accountLast4}` : ''].filter(Boolean).join(' '),
    txn: {
      ...details, _id: itemId('finance', doc._id), statementId: 'finance', rowIndex: 0,
      date: istDate(when), narration, merchant: doc.counterparty ?? details.merchant, ref: doc.reference ?? details.ref,
      cardLast4: doc.channel === 'card' ? doc.accountLast4 ?? undefined : details.cardLast4,
      direction: doc.direction, amountPaise: doc.amountPaise,
      originalMinor: doc.foreignAmount?.amountMinor, originalCurrency: doc.foreignAmount?.currency,
      grounded: doc.status === 'confirmed', match: toRuleMatch(),
    },
  };
}

function uploadedRow(doc: StatementRow, statement: Statement): SourceRow {
  return {
    source: 'statement', doc, fy: doc.fy, label: statementLabel({ ...statement, kind: statement.kind ?? 'unknown' }),
    txn: {
      ...doc, _id: itemId('statement', doc._id), cardLast4: doc.cardLast4 ?? (statement.kind === 'credit_card' ? statement.accountMask?.slice(-4) : undefined), originalMinor: doc.foreignAmount?.amountMinor,
      originalCurrency: doc.foreignAmount?.currency, grounded: rowChecksPassed(doc.verification) && doc.verification?.corroboration !== 'conflict',
      match: toRuleMatch(),
    },
  };
}

export function matchDto(match: Match | null): ItrMatchDto | null {
  if (!match) return null;
  const { _id, userId: _user, updatedAt, ...data } = match;
  return { ...data, updatedAt: new Date(updatedAt).toISOString() };
}

export class MatchService {
  constructor(
    private readonly c: ItrCollections,
    private readonly finance: TransactionCollection,
    private readonly bills: BillsService,
    private readonly ai: ItrAiService,
  ) {}

  async statementBillAmounts(userId: string, billIds: string[]) {
    const amounts = new Map<string, ItrBillSourceAmounts['statement']>();
    if (!billIds.length) return amounts;
    const visibleBills = new Set(billIds);
    const links = await this.c.matches.find({
      userId, source: 'statement', billIds: { $in: billIds }, status: { $in: ['confirmed', 'auto_matched', 'suggested'] },
    }, { projection: { billIds: 1, transactionId: 1, status: 1 }, sort: { status: 1, transactionId: 1 } }).toArray();
    if (!links.length) return amounts;
    const rows = await this.c.rows.find({
      userId, _id: { $in: links.map(link => link.transactionId) }, direction: 'debit',
    }, { projection: { statementId: 1, amountPaise: 1 } }).toArray();
    if (!rows.length) return amounts;
    const statements = await this.c.statements.find({
      userId, _id: { $in: [...new Set(rows.map(row => row.statementId))] }, status: 'parsed',
    }, { projection: { _id: 1 } }).toArray();
    const parsed = new Set(statements.map(statement => statement._id));
    const byId = new Map(rows.map(row => [row._id, row]));
    for (const link of links) {
      const row = byId.get(link.transactionId);
      if (!row || !parsed.has(row.statementId)) continue;
      const payment = { rowId: row._id, statementId: row.statementId, amountPaise: row.amountPaise, suggested: link.status === 'suggested' };
      for (const billId of new Set(link.billIds)) {
        if (!visibleBills.has(billId)) continue;
        const entries = amounts.get(billId) ?? [];
        entries.push(payment);
        amounts.set(billId, entries);
      }
    }
    return amounts;
  }

  async row(userId: string, source: Match['source'], id: string): Promise<SourceRow> {
    if (source === 'finance') {
      const doc = await this.finance.findOne({ userId, _id: id, deletedAt: null });
      if (doc) return financeRow(doc);
    } else {
      const doc = await this.c.rows.findOne({ userId, _id: id });
      const statement = doc && await this.c.statements.findOne({ userId, _id: doc.statementId, status: 'parsed' });
      if (doc && statement) return uploadedRow(doc, statement);
    }
    throw new ApiError('RESOURCE_NOT_FOUND', 'Transaction not found.');
  }

  async detail(userId: string, source: Match['source'], id: string) {
    const [row, match] = await Promise.all([
      this.row(userId, source, id), this.c.matches.findOne({ userId, source, transactionId: id }),
    ]);
    const linked = match?.billIds.length ? await this.c.bills.find({ userId, _id: { $in: match.billIds } }).toArray() : [];
    return {
      source, transaction: row.source === 'finance' ? toApi(row.doc) : rowDto(row.doc), match: matchDto(match),
      bills: linked.filter(isMatchableBill).map(billDto),
    };
  }

  async review(userId: string, row: SourceRow, action: 'confirm' | 'reject' | 'ignore' | 'unlink', billIds: string[]) {
    const { source, fy } = row;
    const transactionId = row.doc._id;
    const filter = { userId, source, transactionId };
    const previous = await this.c.matches.findOne(filter);
    const selected = [...new Set(billIds.length ? billIds : previous?.billIds ?? [])];
    if (action === 'reject' && billIds.length) {
      const owned = await this.c.bills.countDocuments({ userId, _id: { $in: selected } });
      if (owned !== selected.length) throw new ApiError('RESOURCE_NOT_FOUND', 'A bill was not found.');
    }
    if (action === 'confirm') {
      if (!selected.length) throw new ApiError('VALIDATION_ERROR', 'Select at least one bill.');
      const bills = await this.c.bills.find({ userId, _id: { $in: selected } }).toArray();
      if (bills.length !== selected.length || bills.some(bill => !isMatchableBill(bill))) throw new ApiError('RESOURCE_NOT_FOUND', 'A matchable bill was not found.');
      const alreadyPaid = await this.c.matches.find({ userId, status: 'confirmed', billIds: { $in: selected } }).toArray();
      if (row.txn.direction === 'debit') for (const match of alreadyPaid) {
        if (match.source === source && match.transactionId === transactionId) continue;
        const other = await this.row(userId, match.source, match.transactionId).catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 404) return null;
          throw error;
        });
        const samePayment = other?.source === 'finance' && row.source === 'statement' && row.doc.corroboratingTransactionId === other.doc._id
          || other?.source === 'statement' && row.source === 'finance' && other.doc.corroboratingTransactionId === row.doc._id;
        const sameStatement = other?.source === 'statement' && row.source === 'statement' && other.doc.statementId === row.doc.statementId;
        if (other?.txn.direction === 'debit' && !samePayment && !sameStatement) throw new ApiError('RESOURCE_CONFLICT', 'A selected bill already has a confirmed payment.');
      }
    }
    const ids = action === 'confirm' ? selected : [];
    const rejectedBillIds = action === 'reject' ? [...new Set([...(previous?.rejectedBillIds ?? []), ...selected])]
      : action === 'unlink' ? [] : (previous?.rejectedBillIds ?? []).filter(id => !ids.includes(id));
    const statuses = { confirm: 'confirmed', reject: 'rejected', ignore: 'ignored', unlink: 'unmatched' } as const;
    const same = action === 'confirm' && ids.length === previous?.billIds.length && ids.every(id => previous.billIds.includes(id));
    const choice = action === 'confirm' && ids.length === 1 ? previous?.candidates.find(candidate => candidate.billId === ids[0]) : undefined;
    const score = same ? previous?.score : choice?.score;
    const reasons = (same ? previous?.reasons : choice?.reasons) ?? [];
    await this.c.matches.updateOne(filter, {
      $set: { fy, status: statuses[action], billIds: ids, rejectedBillIds, reasons, candidates: action === 'confirm' ? previous?.candidates ?? [] : [],
        updatedAt: Date.now(), ...(score === undefined ? {} : { score }) },
      $setOnInsert: { _id: randomUUID(), ...filter }, ...(score === undefined ? { $unset: { score: '' } } : {}),
    }, { upsert: true });
    await this.syncPayments(userId, new Set([...(previous?.billIds ?? []), ...ids]));
    return this.detail(userId, source, transactionId);
  }

  async reconcile(userId: string, fy: string, signal: AbortSignal, options: { tiebreakMs?: number } = {}) {
    const { start, end } = fyRange(fy);
    const before = start - 90 * DAY;
    const after = end + 90 * DAY;
    const years = [fyOf(before), fy, fyOf(after)];
    const [bills, finance, statementRows, statements, existing, settings, passwords] = await Promise.all([
      this.c.bills.find({ userId, fy: { $in: years }, status: { $in: BILL_STATUSES }, duplicateOf: { $exists: false } }).limit(20_001).toArray(),
      this.finance.find({ userId, deletedAt: null, occurredAt: { $gte: new Date(before), $lt: new Date(after) } }).sort({ occurredAt: 1, _id: 1 }).limit(25_001).toArray(),
      this.c.rows.find({ userId, date: { $gte: istDate(before), $lt: istDate(after) } }).sort({ date: 1, _id: 1 }).limit(25_001).toArray(),
      this.c.statements.find({ userId, status: 'parsed' }).toArray(),
      this.c.matches.find({ userId, fy: { $in: years } }).toArray(),
      this.bills.settings(userId), this.bills.passwords(userId),
    ]);
    if (bills.length > 20_000 || finance.length > 25_000 || statementRows.length > 25_000) {
      throw new ApiError('RESOURCE_CONFLICT', 'This FY exceeds the prototype reconciliation limit.');
    }
    const choices = new Map(existing.map(m => [itemId(m.source, m.transactionId), m]));
    const byStatement = new Map(statements.map(s => [s._id, s]));
    const aliases = Object.entries(settings.merchantAliases);
    const alias = (value: string) => aliases.find(([from]) => value.toLowerCase().includes(from.toLowerCase()))?.[1] ?? value;
    const candidates = bills.flatMap(bill => adaptBill(bill, alias) ?? []);
    const currentIds = new Set<string>();
    const mirrored = new Map<string, Match>();
    const statementItems: SourceRow[] = [];
    const superseded = new Set<string>();
    for (const row of statementRows) {
      const statement = byStatement.get(row.statementId);
      if (!statement) continue;
      const item = uploadedRow(row, statement);
      statementItems.push(item);
      const corroborating = row.corroboratingTransactionId;
      if (!corroborating || !item.txn.grounded || statement.verification?.status !== 'verified') continue;
      superseded.add(corroborating);
      const prior = choices.get(itemId('finance', corroborating));
      if (prior?.status === 'confirmed') mirrored.set(item.txn._id, prior);
    }
    const all = [...statementItems, ...finance.filter(txn => !superseded.has(txn._id) ||
      LOCKED_MATCH_STATUSES.includes(choices.get(itemId('finance', txn._id))?.status ?? 'unmatched')).map(financeRow)];
    for (const item of all) {
      const txn = item.txn;
      currentIds.add(txn._id);
      txn.merchant = alias(txn.merchant ?? txn.narration);
      const previous = choices.get(txn._id);
      txn.match = toRuleMatch(previous);
    }
    const unverified = new Set(statements.filter(s => s.verification?.status !== 'verified').map(s => s._id));
    const decisions = assignMatches({ txns: all.map(r => r.txn), bills: candidates, takenBillIds: new Set(), unverifiedStatementIds: unverified });
    for (const decision of decisions) {
      const confirmed = mirrored.get(decision.txnId);
      if (!confirmed) continue;
      const rejected = new Set(choices.get(decision.txnId)?.rejectedBillIds);
      const ids = confirmed.billIds.filter(id => !rejected.has(id) && candidates.some(bill => bill._id === id));
      if (!ids.length) continue;
      decision.status = 'suggested';
      decision.expenseIds = ids;
      decision.score = confirmed.score;
      decision.reasons = [{ code: 'corroborated_payment', detail: 'Invoice confirmed on the corroborating transaction', positive: true }];
    }
    const sourceById = new Map(all.map(row => [row.txn._id, row]));
    const byBill = new Map(candidates.map(bill => [bill._id, bill]));
    const focus = new Set(bills.filter(bill => bill.fy === fy).map(bill => bill._id));
    const scoped = decisions.filter(d => sourceById.get(d.txnId)!.fy === fy || d.expenseIds.some(id => focus.has(id))
      || choices.get(d.txnId)?.billIds.some(id => focus.has(id)));
    const tiebreakSignal = options.tiebreakMs ? AbortSignal.any([signal, AbortSignal.timeout(options.tiebreakMs)]) : signal;
    await this.breakTies(userId, scoped, sourceById, byBill, choices, passwords, tiebreakSignal);
    signal.throwIfAborted();
    const affectedBills = new Set<string>();
    const affectedStatements = new Set<string>();
    const counts = { matched: 0, needsReview: 0, unmatched: 0 };
    const updates: AnyBulkWriteOperation<Match>[] = [];
    for (const decision of scoped) {
      signal.throwIfAborted();
      const item = sourceById.get(decision.txnId)!;
      const prev = choices.get(decision.txnId);
      const filter = { userId, source: item.source, transactionId: item.doc._id };
      const { expenseIds: billIds, candidates: possible, status, score, reasons } = decision;
      if (status === 'auto_matched') counts.matched++;
      else if (status === 'suggested') counts.needsReview++;
      else counts.unmatched++;
      const candidates = possible.map(p => ({ billId: p.expenseId, score: p.score, reasons: p.reasons }));
      if (prev?.fy === item.fy && prev.status === status && prev.score === score
        && JSON.stringify([prev.billIds, prev.reasons, prev.candidates]) === JSON.stringify([billIds, reasons, candidates])) {
        // Refresh payment summaries even when the match's method and bill did not change.
        billIds.forEach(id => affectedBills.add(id));
        continue;
      }
      if (item.source === 'statement') affectedStatements.add(item.doc.statementId);
      updates.push({ updateOne: { filter, update: {
        $set: {
          fy: item.fy, billIds, status, reasons, candidates,
          updatedAt: Date.now(), ...(score !== undefined ? { score } : {}),
        },
        $setOnInsert: { _id: randomUUID(), ...filter, rejectedBillIds: [] },
        ...(score === undefined ? { $unset: { score: '' } } : {}),
      }, upsert: true } });
      [...billIds, ...(prev?.billIds ?? [])].forEach(id => affectedBills.add(id));
    }
    for (let i = 0; i < updates.length; i += 500) {
      signal.throwIfAborted();
      await this.c.matches.bulkWrite(updates.slice(i, i + 500));
    }
    for (const previous of existing) {
      if (previous.fy !== fy || currentIds.has(itemId(previous.source, previous.transactionId)) || LOCKED_MATCH_STATUSES.includes(previous.status)) continue;
      await this.c.matches.deleteOne({ userId, _id: previous._id });
      previous.billIds.forEach(id => affectedBills.add(id));
    }
    if (affectedStatements.size) await this.c.statements.updateMany({ userId, _id: { $in: [...affectedStatements] } },
      { $inc: { reviewRevision: 1 }, $set: { updatedAt: Date.now() } });
    await this.syncPayments(userId, affectedBills);
    return counts;
  }

  private async breakTies(
    userId: string, decisions: MatchDecision[], rows: Map<string, SourceRow>, bills: Map<string, MatchBill>,
    previous: Map<string, Match>, passwords: string[], signal: AbortSignal,
  ) {
    const taken = new Set(decisions.flatMap(d => d.expenseIds));
    let calls = 0;
    for (const d of decisions) {
      if (!d.tie || d.tie.length < 2 || calls >= MAX_TIEBREAKS) continue;
      const row = rows.get(d.txnId)!;
      const last = previous.get(d.txnId);
      const lastId = last?.billIds[0];
      let pick: string | null | undefined;
      let reason = last?.reasons.find(r => r.code === 'ai_tiebreak')?.detail;
      if (reason && lastId && d.tie.some(c => c.expenseId === lastId)) pick = lastId;
      else {
        if (signal.aborted) continue;
        calls++;
        try {
          const ai = this.ai.for({ userId, kind: 'itr_tiebreak', subjectType: 'itr_match', subjectId: row.doc._id }, passwords);
          const result = await ai.decisions.low({
            requestId: randomUUID(), signal,
            input: {
              messages: buildTiebreakMessages({
                txn: { ...row.txn, amount: row.txn.amountPaise / 100 },
                candidates: d.tie.map(candidate => {
                  const bill = bills.get(candidate.expenseId)!;
                  return { expenseId: bill._id, vendor: bill.vendor, title: bill.vendor, date: bill.date,
                    amountInr: bill.amountPaise === null ? null : bill.amountPaise / 100, invoiceNumber: bill.invoiceNumber };
                }),
              }),
              schema: { name: TIEBREAK_SCHEMA_NAME, schema: TIEBREAK_JSON_SCHEMA as Record<string, never> }, max_tokens: 200,
            },
          });
          const parsed = matchTiebreakSchema.safeParse(result.output.decision ?? parseJsonLoose(result.output.text));
          if (parsed.success) ({ expenseId: pick, reason } = parsed.data);
        } catch {
          // The rule-based decision is available when the tiebreak is interrupted or unavailable.
        }
      }
      if (!pick || !d.tie.some(c => c.expenseId === pick)) continue;
      if (pick !== d.expenseIds[0]) {
        if (taken.has(pick)) continue;
        taken.delete(d.expenseIds[0]);
        taken.add(pick);
        d.expenseIds = [pick];
        const pair = scorePair(row.txn, bills.get(pick)!);
        d.score = pair?.score;
        d.reasons = pair?.reasons ?? [];
      }
      d.status = 'suggested';
      d.reasons.push({ code: 'ai_tiebreak', detail: reason?.slice(0, 240) || 'AI suggested this bill among close candidates.', positive: true });
    }
  }

  async syncPayments(userId: string, billIds: Set<string>) {
    if (!billIds.size) return;
    const links = await this.c.matches.find({ userId, billIds: { $in: [...billIds] }, status: { $in: ['confirmed', 'auto_matched', 'suggested'] } }).toArray();
    const byBill = new Map<string, MatchTxn[]>();
    const labels = new Map<string, string>();
    const statementIds = links.filter(link => link.source === 'statement').map(link => link.transactionId);
    const financeIds = links.filter(link => link.source === 'finance').map(link => link.transactionId);
    const [statementRows, financeRows] = await Promise.all([
      this.c.rows.find({ userId, _id: { $in: statementIds } }).toArray(),
      this.finance.find({ userId, _id: { $in: financeIds }, deletedAt: null }).toArray(),
    ]);
    const statements = await this.c.statements.find({
      userId, _id: { $in: [...new Set(statementRows.map(row => row.statementId))] }, status: 'parsed',
    }).toArray();
    const statementById = new Map(statements.map(statement => [statement._id, statement]));
    const rows = new Map<string, SourceRow>();
    for (const doc of statementRows) {
      const statement = statementById.get(doc.statementId);
      if (!statement) continue;
      rows.set(itemId('statement', doc._id), uploadedRow(doc, statement));
    }
    for (const doc of financeRows) rows.set(itemId('finance', doc._id), financeRow(doc));
    for (const link of links) {
      const row = rows.get(itemId(link.source, link.transactionId));
      if (!row) continue;
      labels.set(row.txn._id, row.label);
      const txn = { ...row.txn, _id: row.doc._id, statementId: row.txn._id, match: toRuleMatch(link) };
      for (const id of link.billIds) {
        const group = byBill.get(id) ?? [];
        group.push(txn);
        byBill.set(id, group);
      }
    }
    await this.c.bills.bulkWrite([...billIds].map(id => ({
      updateOne: { filter: { userId, _id: id }, update: { $set: { payment: paymentFor(byBill.get(id) ?? [], labels) } } },
    })));
  }
}
