import type { ItrMissingStatementSms, ItrRowVerification } from '@finobix/contracts';
import type { TransactionDoc } from '../../finance/models.js';
import { institutionKey } from '../../finance/transactions.service.js';
import type { ItrCollections, Statement, StatementRow, TransactionCollection } from '../models.js';
import { rowChecksPassed } from './statement-verification.js';

export const DAY = 86_400_000;
export function indiaDate(when: number | Date) {
  return new Date(Number(when) + 330 * 60_000).toISOString().slice(0, 10);
}
function day(date: string) {
  return Date.parse(date + 'T00:00:00Z') / DAY;
}
function ref(value: string | undefined | null) {
  return value?.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^0+/, '') || '';
}
function sourceLabel(source: TransactionDoc['source']): 'sms' | 'email' | 'manual' {
  return source === 'sms' || source === 'email' ? source : 'manual';
}

export function corroborateRows(statement: Pick<Statement, 'accountMask' | 'institution' | 'periodFrom' | 'periodTo'>,
  rows: StatementRow[], transactions: TransactionDoc[]) {
  const byAccountDay = new Map<string, TransactionDoc[]>();
  const last4 = statement.accountMask?.slice(-4);
  const known = new Set([last4, ...rows.map(row => row.cardLast4)].filter(Boolean));
  for (const txn of transactions) {
    if (!txn.accountLast4 || !known.has(txn.accountLast4) || txn.source === 'csv') continue;
    if (statement.institution && txn.institution && institutionKey(statement.institution) !== institutionKey(txn.institution)) continue;
    const key = txn.accountLast4 + ':' + day(indiaDate(txn.occurredAt));
    const list = byAccountDay.get(key) ?? [];
    list.push(txn);
    byAccountDay.set(key, list);
  }
  const seen = new Set<string>();
  const decisions = new Map<string, { status: ItrRowVerification['corroboration']; transactionId?: string }>();
  // Resolve explicit references before falling back to the date and amount.
  const ordered = [...rows].sort((a, b) => Number(Boolean(ref(b.ref))) - Number(Boolean(ref(a.ref))));
  for (const row of ordered) {
    const date = day(row.date);
    const account = row.cardLast4 ?? last4;
    const rowRef = ref(row.ref);
    const candidates = [-1, 0, 1].flatMap(offset => byAccountDay.get(account + ':' + (date + offset)) ?? []);
    const sameRef = candidates.filter(txn => rowRef && rowRef === ref(txn.reference));
    const exactRef = sameRef.filter(txn => !seen.has(txn._id) && txn.direction === row.direction && txn.amountPaise === row.amountPaise);
    const sameAmount = candidates.filter(txn => !seen.has(txn._id) && txn.direction === row.direction && txn.amountPaise === row.amountPaise &&
      (!rowRef || !ref(txn.reference)));
    const possible = exactRef.length ? exactRef : sameAmount.length === 1 ? sameAmount : [];
    const conflict = sameRef.some(txn => txn.amountPaise !== row.amountPaise || txn.direction !== row.direction);
    if (conflict) for (const txn of sameRef) seen.add(txn._id);
    const match = possible[0];
    if (match) seen.add(match._id);
    if (!rowChecksPassed(row.verification)) continue;
    decisions.set(row._id, conflict ? { status: 'conflict' }
      : match ? { status: sourceLabel(match.source), transactionId: match._id } : { status: 'none' });
  }
  const missingSms: ItrMissingStatementSms[] = [];
  for (const candidates of byAccountDay.values()) for (const txn of candidates) {
    if (txn.source !== 'sms' || txn.status !== 'confirmed' || seen.has(txn._id)) continue;
    const date = indiaDate(txn.occurredAt);
    if (!statement.periodFrom || !statement.periodTo || date < statement.periodFrom || date > statement.periodTo) continue;
    missingSms.push({ transactionId: txn._id, date, amountPaise: txn.amountPaise, direction: txn.direction, reference: txn.reference ?? undefined });
  }
  return { decisions, missingSms };
}

export class StatementCorroboration {
  constructor(private readonly c: ItrCollections, private readonly finance: TransactionCollection) {}

  async run(statement: Statement, rows: StatementRow[], signal: AbortSignal) {
    const first = statement.periodFrom ?? rows.reduce((min, row) => !min || row.date < min ? row.date : min, '');
    const last = statement.periodTo ?? rows.reduce((max, row) => row.date > max ? row.date : max, '');
    if (!first || !last) return;
    const accounts = [...new Set([statement.accountMask?.slice(-4), ...rows.map(row => row.cardLast4)].filter((value): value is string => !!value))];
    const transactions = accounts.length ? await this.finance.find({
      userId: statement.userId, deletedAt: null, status: 'confirmed', accountLast4: { $in: accounts }, source: { $in: ['sms', 'email', 'manual', 'image', 'text'] },
      occurredAt: { $gte: new Date(Date.parse(first + 'T00:00:00+05:30') - DAY), $lt: new Date(Date.parse(last + 'T00:00:00+05:30') + DAY * 2) },
    }).sort({ occurredAt: 1, _id: 1 }).toArray() : [];
    signal.throwIfAborted();
    const { decisions, missingSms } = corroborateRows({ ...statement, periodFrom: first, periodTo: last }, rows, transactions);
    const updates = rows.filter(row => row.verification).map(row => {
      const decision = decisions.get(row._id);
      row.verification!.corroboration = decision?.status ?? 'none';
      row.corroboratingTransactionId = decision?.transactionId;
      return { updateOne: { filter: { userId: statement.userId, statementId: statement._id, _id: row._id },
        update: {
          $set: { 'verification.corroboration': row.verification!.corroboration,
            ...(decision?.transactionId ? { corroboratingTransactionId: decision.transactionId } : {}) },
          ...(!decision?.transactionId ? { $unset: { corroboratingTransactionId: '' as const } } : {}),
        } } };
    });
    for (let i = 0; i < updates.length; i += 500) {
      signal.throwIfAborted();
      await this.c.rows.bulkWrite(updates.slice(i, i + 500));
    }
    await this.c.statements.updateOne({ userId: statement.userId, _id: statement._id }, { $set: { missingSms, updatedAt: Date.now(), corroborationConflicts: [...decisions.values()].filter(item => item.status === 'conflict').length } });
    return missingSms;
  }
}
