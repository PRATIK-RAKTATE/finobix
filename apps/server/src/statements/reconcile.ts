import type { StatementReconciliation } from '@finobix/contracts';
import { categorize, referencesConflict } from '@finobix/parsers';
import type { Collection } from 'mongodb';
import type { FinanceAccountDoc } from '../accounts/models.js';
import { matchingAccounts } from '../accounts/match.js';
import type { AccountsService } from '../accounts/service.js';
import type { TransactionDoc } from '../finance/models.js';
import type { NewTransaction, TransactionsService } from '../finance/transactions.service.js';
import { istDate } from '../mail/pipeline.service.js';
import { merchantTokens } from '../shared/merchant.js';
import { rowKeys, rowRefs } from './bill-matcher.js';
import type { StatementCollections, StatementDoc, StoredRow } from './extractor.js';

const DAY = 86_400_000;
/** A bank posts a payment up to this many days after the message about it. */
const POSTING_DAYS = 3;
const noon = (date: string) => new Date(`${date}T12:00:00+05:30`);

type Entry = { row: StoredRow; key: string; account: FinanceAccountDoc };
type Result = { entries: Entry[]; matched: Map<string, string>; missing: Entry[]; notOnStatement: string[] };
const entryId = (e: Entry) => `${e.account._id}:${e.key}`;

/**
 * Compares a verified statement with the recorded transactions of its account. A row that is recorded confirms and
 * completes it; a row that is not is offered to the user; a recorded payment the statement lacks is flagged, never deleted.
 * Rows are identified by account + date, direction, amount and occurrence, so reading a statement again, or another
 * statement over the same dates, finds the same transactions instead of adding them twice.
 */
export class StatementReconciler {
  constructor(
    private readonly c: StatementCollections,
    private readonly txs: Collection<TransactionDoc>,
    private readonly transactions: TransactionsService,
    private readonly accounts: AccountsService,
  ) {}

  /** null: not possible yet (not verified, or no account). */
  async run(doc: StatementDoc): Promise<StatementReconciliation | null> {
    const result = await this.match(doc);
    if (!result) return null;
    return {
      rows: result.entries.length, matched: result.matched.size, missing: result.missing.map((e) => e.row.index),
      notOnStatement: result.notOnStatement,
    };
  }

  /** The user agreed: adds the rows that are not recorded yet (all, or the chosen ones). */
  async addMissing(doc: StatementDoc, indexes?: number[]): Promise<StatementReconciliation | null> {
    const result = await this.match(doc);
    if (!result) return null;
    for (const e of result.missing.filter((m) => !indexes || indexes.includes(m.row.index))) {
      const { row, key, account } = e;
      const counterparty = merchantTokens(row.narration).length ? row.narration.slice(0, 120) : null;
      const channel = /\bupi\b/i.test(row.narration) ? 'upi' as const : account.kind === 'credit_card' ? 'card' as const : 'other' as const;
      const tx: NewTransaction = {
        source: 'statement', sourceRef: entryId(e), direction: row.direction, amountPaise: row.amountPaise, currency: 'INR', foreignAmount: row.foreignAmount ?? null,
        occurredAt: noon(row.date), institution: account.institution, accountKind: account.kind === 'bank' ? 'bank' : 'card', accountLast4: account.last4, financeAccountId: account._id,
        channel, counterparty, reference: rowRefs(row)[0] ?? null, balancePaise: null,
        ...(row.direction === 'credit' && /\brefund|\brevers/i.test(row.narration) ? { refund: true } : {}),
        categoryId: categorize({ direction: row.direction, channel, counterparty, text: row.narration }), categorySource: 'rule',
        status: 'confirmed', confirmedBy: 'statement', statement: { statementId: doc._id, rowKey: key }, note: null,
      };
      await this.transactions.insert(doc.userId, tx, { checkDuplicates: false });
    }
    return this.run(doc);
  }

  private async match(doc: StatementDoc): Promise<Result | null> {
    if (doc.extraction?.status !== 'verified' || doc.extraction.totals?.reconciled !== true) return null;
    const saved = await this.accounts.list(doc.userId);
    const link = this.accounts.linkOf(saved, doc);
    const main = link?.state === 'linked' ? saved.find((a) => a._id === link.financeAccountId) : undefined;
    if (!main) return null;
    const rows = await this.c.rows.find({ statementId: doc._id, userId: doc.userId }).sort({ index: 1 }).toArray();
    const cardOf = (row: StoredRow) => {
      const fits = row.cardLast4 ? matchingAccounts(saved, { institution: main.institution, kind: 'credit_card', last4: row.cardLast4 }) : [];
      return fits.length === 1 ? fits[0] : main;
    };
    const byAccount = new Map<string, { account: FinanceAccountDoc; rows: StoredRow[] }>();
    for (const row of rows) {
      const account = cardOf(row);
      byAccount.set(account._id, { account, rows: [...byAccount.get(account._id)?.rows ?? [], row] });
    }
    const result: Result = { entries: [], matched: new Map(), missing: [], notOnStatement: [] };
    for (const { account, rows: own } of byAccount.values()) {
      const keys = rowKeys(own);
      await this.matchAccount(doc, own.map((row, i) => ({ row, key: keys[i], account })), result);
    }
    return result;
  }

  private async matchAccount(doc: StatementDoc, entries: Entry[], result: Result) {
    result.entries.push(...entries);
    const account = entries[0].account;
    const base = { userId: doc.userId, financeAccountId: account._id };
    // Already proven by this or an overlapping statement. A deleted one counts too: the user removed it on purpose.
    const proven = await this.txs.find({ ...base, 'statement.rowKey': { $in: entries.map((e) => e.key) } }).toArray();
    const byKey = new Map(proven.map((t) => [t.statement!.rowKey, t]));
    let open: Entry[] = [];
    for (const e of entries) {
      const t = byKey.get(e.key);
      if (t) result.matched.set(entryId(e), t._id); else open.push(e);
    }

    const meta = doc.extraction!.meta!;
    // The whole period, not only the days that have a row: a payment far from any row is checked too.
    const times = [...entries.map((e) => e.row.date), meta.periodFrom, meta.periodTo].flatMap((d) => (d ? [noon(d).getTime()] : []));
    const pool = new Map((await this.txs.find({
      ...base, deletedAt: null, statement: null,
      occurredAt: { $gte: new Date(Math.min(...times) - (POSTING_DAYS + 1) * DAY), $lte: new Date(Math.max(...times) + 2 * DAY) },
    }).sort({ occurredAt: 1, _id: 1 }).toArray()).map((t) => [t._id, t]));
    const sameAmount = (t: TransactionDoc, row: StoredRow) => t.direction === row.direction && (t.amountPaise === row.amountPaise
      || (t.amountPaise === 0 && !!t.foreignAmount && t.foreignAmount.currency === row.foreignAmount?.currency && t.foreignAmount.amountMinor === row.foreignAmount.amountMinor));
    /** Days from the message to the posting. */
    const lag = (t: TransactionDoc, row: StoredRow) => Math.round((Date.parse(row.date) - Date.parse(istDate(t.occurredAt))) / DAY);
    const conflicts = (t: TransactionDoc, row: StoredRow) => rowRefs(row).some((r) => referencesConflict(r, t.reference)) && !rowRefs(row).includes(t.reference!);
    // Surest first, so an equal payment on another day never takes a payment that has its own row.
    const passes: ((t: TransactionDoc, row: StoredRow) => boolean)[] = [
      (t, row) => !!t.reference && rowRefs(row).includes(t.reference.replace(/^0+(?=\d{8})/, '')),
      (t, row) => !conflicts(t, row) && lag(t, row) === 0,
      (t, row) => !conflicts(t, row) && lag(t, row) >= -1 && lag(t, row) <= POSTING_DAYS,
    ];
    for (const fits of passes) {
      const left: Entry[] = [];
      for (const e of open) {
        const t = [...pool.values()].filter((x) => sameAmount(x, e.row) && fits(x, e.row)).sort((a, b) => Math.abs(lag(a, e.row)) - Math.abs(lag(b, e.row)))[0];
        if (!t) { left.push(e); continue; }
        pool.delete(t._id);
        await this.prove(t, doc, e);
        result.matched.set(entryId(e), t._id);
      }
      open = left;
    }
    result.missing.push(...open);

    if (!meta.periodFrom || !meta.periodTo) return;
    // Payments of the last days may be posted on the next statement.
    const until = noon(meta.periodTo).getTime() - POSTING_DAYS * DAY;
    const extra = [...pool.values()].filter((t) => (t.source === 'sms' || t.source === 'email') && istDate(t.occurredAt) >= meta.periodFrom! && t.occurredAt.getTime() < until).map((t) => t._id);
    await this.txs.updateMany({ ...base, notOnStatement: doc._id, _id: { $nin: extra } }, { $set: { notOnStatement: null } });
    if (extra.length) await this.txs.updateMany({ ...base, _id: { $in: extra } }, { $set: { notOnStatement: doc._id } });
    result.notOnStatement.push(...extra);
  }

  private async prove(t: TransactionDoc, doc: StatementDoc, { row, key }: Entry) {
    const set: Partial<TransactionDoc> = { statement: { statementId: doc._id, rowKey: key }, notOnStatement: null, updatedAt: new Date() };
    if (!t.reference && rowRefs(row).length) set.reference = rowRefs(row)[0];
    // A foreign payment waits for its rupee amount; the statement has it.
    if (t.amountPaise === 0) set.amountPaise = row.amountPaise;
    if (t.status === 'needs_review' && !t.keepInReview) Object.assign(set, { status: 'confirmed', confirmedBy: 'statement' });
    await this.txs.updateOne({ _id: t._id, statement: null }, { $set: set });
  }
}
