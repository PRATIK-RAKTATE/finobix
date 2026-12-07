import { INSTITUTIONS } from '@finobix/constants';
import { dedupeTransactions } from '@finobix/parsers';
import { createHash, randomUUID } from 'node:crypto';
import type { Filter } from 'mongodb';
import type { AccountBalance, AccountKind, Transaction } from '@finobix/contracts';
import { ApiError, decodeCursor, encodeCursor } from '../shared/http.js';
import { CategoryRulesService } from './category-rules.service.js';
import type { BalanceDoc, FinanceCollections, TransactionDoc } from './models.js';

const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

export function institutionKey(value: string): string {
  const normalized = value.trim().toUpperCase();
  return INSTITUTIONS.find(({ code, name }) => code === normalized || name.toUpperCase() === normalized)?.code ?? normalized;
}

export function requestHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url');
}

/** API shape of a transaction (docs/api standard: camelCase, RFC 3339 times). */
export function toApi(doc: TransactionDoc) {
  return {
    id: doc._id,
    source: doc.source,
    direction: doc.direction,
    amountPaise: doc.amountPaise,
    currency: doc.currency,
    foreignAmount: doc.foreignAmount ?? null,
    occurredAt: doc.occurredAt.toISOString(),
    institution: doc.institution,
    accountKind: doc.accountKind,
    accountLast4: doc.accountLast4,
    channel: doc.channel,
    counterparty: doc.counterparty,
    reference: doc.reference,
    balancePaise: doc.balancePaise,
    categoryId: doc.categoryId,
    categorySource: doc.categorySource,
    status: doc.status,
    note: doc.note,
    captureId: doc.captureId,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}
export type ApiTransaction = ReturnType<typeof toApi>;

/** API shape of a reported balance. */
export function balanceToApi(b: BalanceDoc) {
  return {
    institution: b.institution,
    accountKind: b.accountKind,
    accountLast4: b.accountLast4,
    balancePaise: b.balancePaise,
    reportedAt: b.reportedAt.toISOString(),
    source: b.source,
  };
}

export type NewTransaction = Omit<
  TransactionDoc,
  '_id' | 'userId' | 'createdAt' | 'updatedAt' | 'deletedAt' | 'aiCategorizedAt' | 'rawMessageId' | 'captureId' | 'requestHash'
> &
  Partial<Pick<TransactionDoc, 'rawMessageId' | 'captureId' | 'requestHash'>>;

/** Converts a parser `Transaction` (shared contract) into a stored document's fields. */
export function fromParsed(tx: Transaction, sourceRef: string): NewTransaction {
  return {
    source: tx.source,
    sourceRef,
    direction: tx.direction,
    amountPaise: tx.amountPaise,
    currency: 'INR',
    occurredAt: new Date(tx.occurredAt),
    institution: tx.institution,
    accountKind: tx.accountKind,
    accountLast4: tx.accountLast4,
    channel: tx.channel,
    counterparty: tx.counterparty,
    reference: tx.reference,
    balancePaise: tx.balancePaise,
    categoryId: tx.categoryId,
    categorySource: 'rule',
    status: 'confirmed',
    note: null,
  };
}

export interface ListQuery {
  limit: number;
  cursor?: string;
  from?: Date;
  to?: Date;
  direction?: 'debit' | 'credit';
  categoryId?: string;
  source?: string;
  status?: 'confirmed' | 'needs_review';
  search?: string;
  institution?: string;
  accountLast4?: string;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class TransactionsService {
  constructor(private readonly c: FinanceCollections, private readonly rules = new CategoryRulesService(c)) {}

  matchCategoryRule(userId: string, counterparty: string | null) {
    return this.rules.match(userId, counterparty);
  }

  /**
   * The same spend often arrives twice: bank SMS + UPI app SMS, or SMS + email.
   * Matches on reference number, or on amount + direction + account within 10 minutes.
   */
  async findDuplicate(userId: string, tx: NewTransaction): Promise<TransactionDoc | null> {
    if (tx.reference) {
      const byRef = await this.c.transactions.findOne({ userId, reference: tx.reference, deletedAt: null });
      if (byRef) return byRef;
    }
    const filter: Filter<TransactionDoc> = {
      userId,
      deletedAt: null,
      amountPaise: tx.amountPaise,
      direction: tx.direction,
      // Foreign payments all have amountPaise 0, so compare their own amount.
      ...(tx.foreignAmount ? { 'foreignAmount.currency': tx.foreignAmount.currency, 'foreignAmount.amountMinor': tx.foreignAmount.amountMinor } : {}),
      occurredAt: {
        $gte: new Date(tx.occurredAt.getTime() - DUPLICATE_WINDOW_MS),
        $lte: new Date(tx.occurredAt.getTime() + DUPLICATE_WINDOW_MS),
      },
    };
    if (tx.accountLast4) filter.accountLast4 = { $in: [tx.accountLast4, null] };
    return this.c.transactions.findOne(filter);
  }

  /** Statement rows carry a date rather than a timestamp, so require a matching account or reference. */
  async findStatementDuplicate(userId: string, tx: NewTransaction): Promise<TransactionDoc | null> {
    if (tx.reference) {
      const exact = await this.c.transactions.findOne({ userId, deletedAt: null, direction: tx.direction, reference: tx.reference });
      if (exact) return exact;
    }
    if (!tx.accountLast4 || !tx.institution) return null;
    const candidates = await this.c.transactions.find({
      userId, deletedAt: null, source: { $in: ['sms', 'email', 'manual'] },
      amountPaise: tx.amountPaise, direction: tx.direction, accountLast4: tx.accountLast4,
      occurredAt: { $gte: tx.occurredAt, $lt: new Date(tx.occurredAt.getTime() + 86_400_000) },
      ...(tx.balancePaise === null ? {} : { balancePaise: { $in: [tx.balancePaise, null] } }),
    }).toArray();
    const institution = institutionKey(tx.institution);
    const day = tx.occurredAt.toISOString();
    // A statement row supplies the date without a time. Compare both records at that date.
    return candidates.find(candidate => candidate.institution && institutionKey(candidate.institution) === institution
      && (!tx.reference || !candidate.reference || tx.reference === candidate.reference)
      && dedupeTransactions([{ ...candidate, occurredAt: day }, { ...tx, occurredAt: day }]).length === 1) ?? null;
  }

  /**
   * Inserts unless the same source item exists. Returns the stored document and
   * whether it was created, or null if it is a duplicate of a different record.
   */
  async insert(
    userId: string,
    tx: NewTransaction,
    options: { checkDuplicates: boolean },
  ): Promise<{ doc: TransactionDoc; created: boolean; duplicateOf?: string }> {
    const existing = await this.c.transactions.findOne({ userId, source: tx.source, sourceRef: tx.sourceRef });
    if (existing) return { doc: existing, created: false };
    if (options.checkDuplicates) {
      const dup = await this.findDuplicate(userId, tx);
      if (dup) {
        // Keep the richer record: fill fields the first message didn't have.
        const fill: Partial<TransactionDoc> = {};
        if (!dup.counterparty && tx.counterparty) fill.counterparty = tx.counterparty;
        if (!dup.reference && tx.reference) fill.reference = tx.reference;
        if (dup.balancePaise === null && tx.balancePaise !== null) fill.balancePaise = tx.balancePaise;
        if (!dup.accountLast4 && tx.accountLast4) fill.accountLast4 = tx.accountLast4;
        if (Object.keys(fill).length) await this.c.transactions.updateOne({ _id: dup._id }, { $set: { ...fill, updatedAt: new Date() } });
        return { doc: dup, created: false, duplicateOf: dup._id };
      }
    }
    const now = new Date();
    const rule = tx.categorySource === 'user' ? null : await this.matchCategoryRule(userId, tx.counterparty);
    const doc: TransactionDoc = {
      rawMessageId: null,
      captureId: null,
      requestHash: null,
      ...tx,
      ...(rule && { categoryId: rule.categoryId, categorySource: 'rule', categoryRuleId: rule._id }),
      _id: randomUUID(),
      userId,
      aiCategorizedAt: null,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.c.transactions.insertOne(doc);
      return { doc, created: true };
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      // Lost a race with a concurrent insert of the same source item.
      const raced = await this.c.transactions.findOne({ userId, source: tx.source, sourceRef: tx.sourceRef });
      if (!raced) throw error;
      return { doc: raced, created: false };
    }
  }

  async recordBalance(userId: string, balance: AccountBalance, sourceRef: string): Promise<void> {
    const doc: BalanceDoc = {
      _id: randomUUID(),
      userId,
      institution: balance.institution,
      accountKind: balance.accountKind,
      accountLast4: balance.accountLast4,
      balancePaise: balance.balancePaise,
      reportedAt: new Date(balance.reportedAt),
      source: balance.source,
      sourceRef,
    };
    await this.c.balances.updateOne(
      { userId, source: doc.source, sourceRef },
      { $setOnInsert: doc },
      { upsert: true },
    );
  }

  async get(userId: string, id: string): Promise<TransactionDoc> {
    const doc = await this.c.transactions.findOne({ _id: id, userId, deletedAt: null });
    if (!doc) throw new ApiError('RESOURCE_NOT_FOUND', 'Transaction not found.');
    return doc;
  }

  async list(userId: string, q: ListQuery) {
    const filter: Filter<TransactionDoc> = { userId, deletedAt: null };
    if (q.from || q.to) filter.occurredAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lt: q.to } : {}) };
    if (q.direction) filter.direction = q.direction;
    if (q.categoryId) filter.categoryId = q.categoryId;
    if (q.source) filter.source = q.source as TransactionDoc['source'];
    if (q.status) filter.status = q.status;
    if (q.institution) filter.institution = q.institution;
    if (q.accountLast4) filter.accountLast4 = q.accountLast4;
    if (q.search) filter.counterparty = { $regex: escapeRegex(q.search), $options: 'i' };
    if (q.cursor) {
      const { sortValue, id } = decodeCursor(q.cursor);
      const at = new Date(sortValue);
      filter.$or = [{ occurredAt: { $lt: at } }, { occurredAt: at, _id: { $lt: id } }];
    }
    const docs = await this.c.transactions
      .find(filter)
      .sort({ occurredAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .toArray();
    const hasMore = docs.length > q.limit;
    const page = hasMore ? docs.slice(0, q.limit) : docs;
    const last = page.at(-1);
    return {
      items: page.map(toApi),
      pagination: {
        limit: q.limit,
        hasMore,
        nextCursor: hasMore && last ? encodeCursor(last.occurredAt.toISOString(), last._id) : null,
      },
    };
  }

  async update(userId: string, id: string, patch: Partial<TransactionDoc>): Promise<TransactionDoc> {
    const res = await this.c.transactions.findOneAndUpdate(
      { _id: id, userId, deletedAt: null },
      { $set: { ...patch, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!res) throw new ApiError('RESOURCE_NOT_FOUND', 'Transaction not found.');
    return res;
  }

  async softDelete(userId: string, id: string): Promise<void> {
    const res = await this.c.transactions.updateOne({ _id: id, userId, deletedAt: null }, { $set: { deletedAt: new Date() } });
    if (res.matchedCount === 0) throw new ApiError('RESOURCE_NOT_FOUND', 'Transaction not found.');
  }

  async summary(userId: string, from?: Date, to?: Date) {
    const match: Filter<TransactionDoc> = { userId, deletedAt: null, status: 'confirmed' };
    if (from || to) match.occurredAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lt: to } : {}) };
    // Foreign payments without a rupee amount are reported separately, per currency, never added to rupee totals.
    const unconverted: Filter<TransactionDoc> = { amountPaise: 0, foreignAmount: { $type: 'object' } };
    const foreignRows = await this.c.transactions
      .aggregate<{ _id: { currency: string; decimals: number; direction: 'debit' | 'credit' }; amountMinor: number; count: number }>([
        { $match: { ...match, ...unconverted } },
        {
          $group: {
            _id: { currency: '$foreignAmount.currency', decimals: '$foreignAmount.decimals', direction: '$direction' },
            amountMinor: { $sum: '$foreignAmount.amountMinor' },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .toArray();
    const rows = await this.c.transactions
      .aggregate<{ _id: { direction: string; categoryId: string }; totalPaise: number; count: number }>([
        { $match: { ...match, $nor: [unconverted] } },
        { $group: { _id: { direction: '$direction', categoryId: '$categoryId' }, totalPaise: { $sum: '$amountPaise' }, count: { $sum: 1 } } },
      ])
      .toArray();
    let spentPaise = 0;
    let receivedPaise = 0;
    let count = 0;
    const byCategory: { categoryId: string; spentPaise: number; count: number }[] = [];
    for (const r of rows) {
      count += r.count;
      if (r._id.direction === 'debit') {
        spentPaise += r.totalPaise;
        byCategory.push({ categoryId: r._id.categoryId, spentPaise: r.totalPaise, count: r.count });
      } else receivedPaise += r.totalPaise;
    }
    byCategory.sort((a, b) => b.spentPaise - a.spentPaise);
    const foreign = foreignRows.map((r) => ({ ...r._id, amountMinor: r.amountMinor, count: r.count }));
    return { spentPaise, receivedPaise, count, byCategory, foreign };
  }

  /** Latest reported balance per account. */
  async balances(userId: string) {
    const rows = await this.c.balances
      .aggregate<BalanceDoc>([
        { $match: { userId } },
        { $sort: { reportedAt: -1 } },
        { $group: { _id: { institution: '$institution', accountLast4: '$accountLast4' }, doc: { $first: '$$ROOT' } } },
        { $replaceRoot: { newRoot: '$doc' } },
        { $sort: { reportedAt: -1 } },
      ])
      .toArray();
    return rows.map(balanceToApi);
  }

  /**
   * Distinct accounts seen in the user's (non-deleted) transactions and balances,
   * one per institution + last 4 digits. Entries with neither (e.g. cash) are skipped.
   * When sources disagree on the kind, a known kind wins over `unknown`.
   */
  async accounts(userId: string) {
    type Row = { _id: { institution: string | null; accountLast4: string | null }; kinds: AccountKind[] };
    const hasAccount = { $or: [{ institution: { $type: 'string' } }, { accountLast4: { $type: 'string' } }] };
    const group = { $group: { _id: { institution: '$institution', accountLast4: '$accountLast4' }, kinds: { $addToSet: '$accountKind' } } };
    const [fromTx, fromBalances] = await Promise.all([
      this.c.transactions.aggregate<Row>([{ $match: { userId, deletedAt: null, ...hasAccount } }, group]).toArray(),
      this.c.balances.aggregate<Row>([{ $match: { userId, ...hasAccount } }, group]).toArray(),
    ]);
    const merged = new Map<string, { institution: string | null; accountKind: AccountKind; accountLast4: string | null }>();
    for (const row of [...fromTx, ...fromBalances]) {
      const { institution = null, accountLast4 = null } = row._id;
      const key = JSON.stringify([institution, accountLast4]);
      const known = row.kinds.find((k) => k !== 'unknown');
      const current = merged.get(key);
      if (!current) merged.set(key, { institution, accountKind: known ?? 'unknown', accountLast4 });
      else if (current.accountKind === 'unknown' && known) current.accountKind = known;
    }
    return [...merged.values()].sort(
      (a, b) => (a.institution ?? '').localeCompare(b.institution ?? '') || (a.accountLast4 ?? '').localeCompare(b.accountLast4 ?? ''),
    );
  }
}
