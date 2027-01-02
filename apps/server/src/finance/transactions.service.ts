import { INSTITUTIONS } from '@finobix/constants';
import { referencesConflict } from '@finobix/parsers';
import { createHash, randomUUID } from 'node:crypto';
import type { Filter } from 'mongodb';
import type { AccountBalance, AccountKind, Transaction } from '@finobix/contracts';
import { ApiError, decodeCursor, encodeCursor } from '../shared/http.js';
import { parseSearch, soundsLike } from '../shared/search-text.js';
import { searchFilter, searchRank, similarFilter, type CategoryName, type MailHits } from './transaction-search.js';
import { CategoryRulesService } from './category-rules.service.js';
import type { AccountsService } from '../accounts/service.js';
import { merchantHit, merchantTokens } from '../shared/merchant.js';
import { isUnproven, type BalanceDoc, type FinanceCollections, type TransactionDoc, type TransactionLink } from './models.js';

const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
const DAY = 86_400_000;
/** A refund is looked for among purchases this far back. */
const REFUND_DAYS = 180;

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
    cardLast4: doc.cardLast4 ?? null,
    financeAccountId: doc.financeAccountId ?? null,
    channel: doc.channel,
    counterparty: doc.counterparty,
    reference: doc.reference,
    balancePaise: doc.balancePaise,
    categoryId: doc.categoryId,
    categorySource: doc.categorySource,
    status: doc.status,
    note: doc.note,
    captureId: doc.captureId,
    link: doc.link ?? null,
    refundOf: doc.refundOf ?? null,
    confirmedBy: doc.confirmedBy ?? null,
    onStatement: !!doc.statement,
    notOnStatement: !!doc.notOnStatement,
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
    cardLast4: tx.cardLast4 ?? null,
    channel: tx.channel,
    counterparty: tx.counterparty,
    reference: tx.reference,
    balancePaise: tx.balancePaise,
    ...(tx.refund ? { refund: true } : {}),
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


export class TransactionsService {
  constructor(
    private readonly c: FinanceCollections,
    private readonly rules = new CategoryRulesService(c),
    private readonly accountsService?: AccountsService,
  ) {}

  /** The saved account these details belong to; null when unclear. */
  async financeAccountId(userId: string, tx: Pick<TransactionDoc, 'institution' | 'accountKind' | 'accountLast4' | 'cardLast4'>): Promise<string | null> {
    return await this.accountsService?.forTransaction(userId, tx) ?? null;
  }

  matchCategoryRule(userId: string, counterparty: string | null) {
    return this.rules.match(userId, counterparty);
  }

  /**
   * The same spend often arrives twice: bank SMS + UPI app SMS, or SMS + email.
   * Matches on reference number + direction, or on amount + direction + account within 10 minutes
   * unless the two references prove different payments.
   */
  async findDuplicate(userId: string, tx: NewTransaction, differs: (t: TransactionDoc) => boolean = () => false): Promise<TransactionDoc | null> {
    if (tx.reference) {
      const byRef = await this.c.transactions.findOne({ userId, reference: tx.reference, direction: tx.direction, deletedAt: null });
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
    if (tx.accountLast4) {
      const digits = [tx.accountLast4, ...(tx.cardLast4 ? [tx.cardLast4] : [])];
      filter.$or = [{ accountLast4: { $in: [...digits, null] } }, { cardLast4: { $in: digits } }];
    }
    const near = await this.c.transactions.find(filter).sort({ occurredAt: 1, _id: 1 }).toArray();
    return near.find((t) => !referencesConflict(t.reference, tx.reference) && !differs(t)) ?? this.findFromStatement(userId, tx);
  }

  /** A message about a payment that a statement already added: same account and amount, posted up to 3 days later. */
  private async findFromStatement(userId: string, tx: NewTransaction): Promise<TransactionDoc | null> {
    if (!tx.accountLast4 || tx.source === 'statement') return null;
    const at = tx.occurredAt.getTime();
    const rows = await this.c.transactions.find({
      userId, source: 'statement', deletedAt: null, 'statement.seen': { $ne: true }, amountPaise: tx.amountPaise, direction: tx.direction, accountLast4: tx.accountLast4,
      occurredAt: { $gte: new Date(at - DAY), $lte: new Date(at + 4 * DAY) },
    }).toArray();
    return rows.filter((r) => !referencesConflict(r.reference, tx.reference)).sort((a, b) => Math.abs(a.occurredAt.getTime() - at) - Math.abs(b.occurredAt.getTime() - at))[0] ?? null;
  }

  /** Finds the other side of a transaction: a transfer between the user's accounts, a reversal, or the refunded purchase. */
  private async relate(doc: TransactionDoc): Promise<TransactionDoc> {
    if (doc.link || doc.refundOf || doc.relationByUser || doc.deletedAt) return doc;
    const opposite = doc.direction === 'debit' ? 'credit' : 'debit';
    const link = async (other: TransactionDoc, kind: TransactionLink['kind']) => {
      const claimed = await this.c.transactions.updateOne({ _id: other._id, link: null, relationByUser: { $ne: true } }, { $set: { link: { transactionId: doc._id, kind }, updatedAt: new Date() } });
      if (!claimed.modifiedCount) return doc;
      const own = { link: { transactionId: other._id, kind } };
      await this.c.transactions.updateOne({ _id: doc._id }, { $set: own });
      return { ...doc, ...own };
    };
    if (doc.reference) {
      const other = await this.c.transactions.findOne({ userId: doc.userId, deletedAt: null, reference: doc.reference, amountPaise: doc.amountPaise, direction: opposite, link: null, relationByUser: { $ne: true } });
      if (other) {
        const known = !!doc.accountLast4 && !!other.accountLast4;
        const sameBank = !other.institution || !doc.institution || institutionKey(other.institution) === institutionKey(doc.institution);
        const same = doc.financeAccountId && other.financeAccountId ? doc.financeAccountId === other.financeAccountId : other.accountLast4 === doc.accountLast4 && sameBank;
        const linked = await link(other, known && !same ? 'self_transfer' : 'possible_reversal');
        // The same reference came back to the same account: the payment was undone.
        return known && same ? await this.payBack(linked, other) : linked;
      }
    }
    const transfer = await this.otherAccountSide(doc, opposite);
    if (transfer) return link(transfer, 'self_transfer');
    const purchase = doc.direction === 'credit' && doc.refund ? await this.refundedPurchase(doc) : null;
    return purchase ? this.setRefundOf(doc, purchase) : doc;
  }

  private payBack(doc: TransactionDoc, other: TransactionDoc) {
    return doc.direction === 'credit' ? this.setRefundOf(doc, other) : this.setRefundOf(other, doc).then(() => doc);
  }

  private async setRefundOf(credit: TransactionDoc, purchase: TransactionDoc): Promise<TransactionDoc> {
    const set: Partial<TransactionDoc> = { refundOf: purchase._id, ...(credit.categorySource === 'user' ? {} : { categoryId: purchase.categoryId }) };
    await this.c.transactions.updateOne({ _id: credit._id }, { $set: { ...set, updatedAt: new Date() } });
    return { ...credit, ...set };
  }

  /**
   * The other side of a transfer that carries no shared reference: a card bill payment (credit on a saved credit card),
   * or a payment to one of the user's own UPI IDs. Same amount within 3 days, and only when exactly one fits.
   */
  private async otherAccountSide(doc: TransactionDoc, opposite: 'debit' | 'credit'): Promise<TransactionDoc | null> {
    if (!doc.financeAccountId || !this.accountsService || doc.refund || !doc.amountPaise) return null;
    const accounts = new Map((await this.accountsService.list(doc.userId)).map((a) => [a._id, a]));
    const ownUpi = new Set([...accounts.values()].flatMap((a) => a.upiIds));
    const at = doc.occurredAt.getTime();
    const near = await this.c.transactions.find({
      userId: doc.userId, deletedAt: null, direction: opposite, amountPaise: doc.amountPaise, link: null, relationByUser: { $ne: true }, refund: { $ne: true },
      financeAccountId: { $type: 'string', $ne: doc.financeAccountId }, occurredAt: { $gte: new Date(at - 3 * DAY), $lte: new Date(at + 3 * DAY) },
    }).toArray();
    const fits = near.filter((other) => {
      const [debit, credit] = doc.direction === 'debit' ? [doc, other] : [other, doc];
      return accounts.get(credit.financeAccountId!)?.kind === 'credit_card' || (!!debit.counterparty && ownUpi.has(debit.counterparty.toLowerCase()));
    });
    return fits.length === 1 ? fits[0] : null;
  }

  /** What is left of a purchase after the refunds already linked to it. */
  private async unrefunded(purchase: TransactionDoc, exceptId?: string): Promise<number> {
    const refunds = await this.c.transactions.find({ userId: purchase.userId, refundOf: purchase._id, deletedAt: null, _id: { $ne: exceptId ?? '' } }, { projection: { amountPaise: 1 } }).toArray();
    return purchase.amountPaise - refunds.reduce((n, r) => n + r.amountPaise, 0);
  }

  /** The earlier purchase from the same merchant and account; null unless one clearly fits. */
  private async refundedPurchase(credit: TransactionDoc): Promise<TransactionDoc | null> {
    const words = merchantTokens(credit.counterparty ?? '');
    if (!credit.reference && !words.length) return null;
    const earlier = await this.c.transactions.find({
      userId: credit.userId, deletedAt: null, direction: 'debit', amountPaise: { $gte: credit.amountPaise }, link: null,
      occurredAt: { $gte: new Date(credit.occurredAt.getTime() - REFUND_DAYS * DAY), $lte: credit.occurredAt },
    }).toArray();
    const sameAccount = (p: TransactionDoc) => (credit.financeAccountId && p.financeAccountId ? credit.financeAccountId === p.financeAccountId
      : !credit.accountLast4 || !p.accountLast4 || credit.accountLast4 === p.accountLast4);
    const fits: { purchase: TransactionDoc; left: number }[] = [];
    for (const purchase of earlier) {
      const sameReference = !!credit.reference && credit.reference === purchase.reference;
      if (!sameAccount(purchase) || (!sameReference && !merchantHit(words, purchase.counterparty ?? ''))) continue;
      const left = await this.unrefunded(purchase);
      if (sameReference && left >= credit.amountPaise) return purchase;
      if (left >= credit.amountPaise) fits.push({ purchase, left });
    }
    const full = fits.filter((f) => f.left === credit.amountPaise);
    return (full.length === 1 ? full[0] : fits.length === 1 ? fits[0] : null)?.purchase ?? null;
  }

  /** The user says which purchase a credit pays back; null removes the link. */
  async chooseRefund(userId: string, id: string, purchaseId: string | null): Promise<TransactionDoc> {
    const credit = await this.get(userId, id);
    if (!purchaseId) return this.update(userId, id, { refundOf: null, relationByUser: true });
    const purchase = await this.get(userId, purchaseId);
    if (credit.direction !== 'credit' || purchase.direction !== 'debit') throw new ApiError('VALIDATION_ERROR', 'Link a credit to the purchase it pays back.');
    if (credit.link?.kind === 'self_transfer' || purchase.link?.kind === 'self_transfer') throw new ApiError('VALIDATION_ERROR', 'A transfer between your accounts is not a refund.');
    if (await this.unrefunded(purchase, credit._id) < credit.amountPaise) throw new ApiError('VALIDATION_ERROR', 'The refunds would be more than the purchase.');
    await this.setRefundOf(credit, purchase);
    return this.update(userId, id, { relationByUser: true });
  }

  /** The user says that a payment and its linked record do not belong together. */
  async unlink(userId: string, id: string): Promise<TransactionDoc> {
    const doc = await this.get(userId, id);
    if (doc.link) {
      const pair = [doc._id, doc.link.transactionId];
      await this.c.transactions.updateMany({ userId, _id: { $in: pair } }, { $set: { link: null, relationByUser: true, updatedAt: new Date() } });
      // A reversal also counted as a refund of the other side.
      await this.c.transactions.updateMany({ userId, _id: { $in: pair }, refundOf: { $in: pair } }, { $set: { refundOf: null } });
    }
    return this.get(userId, id);
  }

  /** Looks again for transfers and refunds, after the user's accounts changed. */
  async relateAll(userId: string): Promise<void> {
    for await (const doc of this.c.transactions.find({ userId, deletedAt: null, direction: 'credit', link: null, refundOf: null })) await this.relate(doc);
  }

  /**
   * Inserts unless the same source item exists. Returns the stored document and
   * whether it was created, or null if it is a duplicate of a different record.
   */
  async insert(
    userId: string,
    tx: NewTransaction,
    /** `differs`: what else shows that a payment of the same amount and time is another one. */
    options: { checkDuplicates: boolean; differs?: (t: TransactionDoc) => boolean },
  ): Promise<{ doc: TransactionDoc; created: boolean; duplicateOf?: string }> {
    const existing = await this.c.transactions.findOne({ userId, source: tx.source, sourceRef: tx.sourceRef });
    if (existing) return { doc: existing, created: false };
    if (options.checkDuplicates) {
      const dup = await this.findDuplicate(userId, tx, options.differs);
      if (dup) {
        // Keep the richer record: fill fields the first message didn't have.
        const fill: Partial<TransactionDoc> = {};
        if (!dup.counterparty && tx.counterparty) fill.counterparty = tx.counterparty;
        if (!dup.reference && tx.reference) fill.reference = tx.reference;
        if (dup.balancePaise === null && tx.balancePaise !== null) fill.balancePaise = tx.balancePaise;
        if (!dup.accountLast4 && tx.accountLast4) Object.assign(fill, { accountLast4: tx.accountLast4, accountKind: tx.accountKind });
        if (!dup.institution && tx.institution) fill.institution = tx.institution;
        // The card message named only the card; this one names its bank account too.
        if (!dup.cardLast4 && tx.cardLast4) Object.assign(fill, { accountLast4: tx.accountLast4, accountKind: tx.accountKind, cardLast4: tx.cardLast4 });
        if (fill.accountLast4 || fill.institution) fill.financeAccountId = await this.financeAccountId(userId, { ...dup, ...fill });
        if (dup.source === 'statement' && dup.statement) fill.statement = { ...dup.statement, seen: true };
        // Read by AI from an email, and now a bank message reports the same payment on the same account.
        if (isUnproven(dup) && !dup.keepInReview && !isUnproven(tx) && tx.source !== dup.source
          && tx.amountPaise === dup.amountPaise && !!tx.accountLast4 && tx.accountLast4 === dup.accountLast4) {
          Object.assign(fill, { status: 'confirmed', confirmedBy: 'sources' });
        }
        if (Object.keys(fill).length) await this.c.transactions.updateOne({ _id: dup._id }, { $set: { ...fill, updatedAt: new Date() } });
        return { doc: { ...dup, ...fill }, created: false, duplicateOf: dup._id };
      }
    }
    const now = new Date();
    const rule = tx.categorySource === 'user' ? null : await this.matchCategoryRule(userId, tx.counterparty);
    const doc: TransactionDoc = {
      rawMessageId: null,
      captureId: null,
      requestHash: null,
      ...tx,
      financeAccountId: tx.financeAccountId ?? await this.financeAccountId(userId, tx),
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
      return { doc: await this.relate(doc), created: true };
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

  /** Set by the mail module: transactions whose mail or PDF attachment has all these words. */
  mailSearch: (userId: string, words: string[]) => Promise<MailHits> = async () => ({ pdf: [], mail: [] });

  /** One page of `base` that matches the text, best match first. `similar`: nothing matched, these come close. */
  private async search(userId: string, base: Filter<TransactionDoc>, text: string, page: Pick<ListQuery, 'limit' | 'cursor'>, categories: readonly CategoryName[]) {
    const q = parseSearch(text);
    const mail = q.words.length ? await this.mailSearch(userId, q.words) : { pdf: [], mail: [] };
    let filter: Filter<TransactionDoc> = { $and: [base, searchFilter(q, categories, mail)] };
    let total = await this.c.transactions.countDocuments(filter);
    let similar = false;
    if (!total && (q.words.length || q.amounts.length)) {
      const names = q.words.length ? (await this.c.transactions.distinct('counterparty', { userId, deletedAt: null })).filter((n): n is string => !!n && soundsLike(q.words, n)) : [];
      filter = { $and: [base, similarFilter(q, names)] };
      total = await this.c.transactions.countDocuments(filter);
      similar = total > 0;
    }
    const after: object[] = [];
    if (page.cursor) {
      const { sortValue, id } = decodeCursor(page.cursor);
      const [rank, iso] = sortValue.split('|');
      const at = new Date(iso ?? '');
      if (Number.isNaN(at.getTime()) || !Number.isFinite(Number(rank))) throw new ApiError('VALIDATION_ERROR', 'Invalid cursor.', [{ pointer: '/cursor', code: 'INVALID_CURSOR', message: 'Invalid cursor' }]);
      after.push({ $match: { $or: [{ rank: { $gt: Number(rank) } }, { rank: Number(rank), occurredAt: { $lt: at } }, { rank: Number(rank), occurredAt: at, _id: { $lt: id } }] } });
    }
    const docs = await this.c.transactions.aggregate<TransactionDoc & { rank: number }>([
      { $match: filter }, { $addFields: { rank: searchRank(q, mail) } }, ...after, { $sort: { rank: 1, occurredAt: -1, _id: -1 } }, { $limit: page.limit + 1 },
    ]).toArray();
    const hasMore = docs.length > page.limit;
    const items = docs.slice(0, page.limit);
    const last = items.at(-1);
    const inPdf = new Set(mail.pdf);
    return {
      items: items.map((d) => ({ ...toApi(d), foundInPdf: inPdf.has(d._id) })),
      pagination: { limit: page.limit, hasMore, nextCursor: hasMore && last ? encodeCursor(`${last.rank}|${last.occurredAt.toISOString()}`, last._id) : null, total, similar },
    };
  }

  async list(userId: string, q: ListQuery, categories: readonly CategoryName[] = []) {
    const filter: Filter<TransactionDoc> = { userId, deletedAt: null };
    if (q.from || q.to) filter.occurredAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lt: q.to } : {}) };
    if (q.direction) filter.direction = q.direction;
    if (q.categoryId) filter.categoryId = q.categoryId;
    if (q.source) filter.source = q.source as TransactionDoc['source'];
    if (q.status) filter.status = q.status;
    if (q.institution) filter.institution = q.institution;
    if (q.accountLast4) filter.accountLast4 = q.accountLast4;
    if (q.search) return this.search(userId, filter, q.search, q, categories);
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
    // Nothing may point at a deleted record.
    await this.c.transactions.updateMany({ userId, 'link.transactionId': id }, { $set: { link: null } });
    await this.c.transactions.updateMany({ userId, refundOf: id }, { $set: { refundOf: null } });
  }

  /**
   * Totals of confirmed transactions. Transfers between the user's own accounts (card bill payments too) are neither
   * spending nor income and are reported apart; a refund lowers the spending of its purchase's category.
   */
  async summary(userId: string, from?: Date, to?: Date) {
    const period: Filter<TransactionDoc> = { userId, deletedAt: null };
    if (from || to) period.occurredAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lt: to } : {}) };
    const all: Filter<TransactionDoc> = { ...period, status: 'confirmed' };
    const match: Filter<TransactionDoc> = { ...all, 'link.kind': { $ne: 'self_transfer' } };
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
      .aggregate<{ _id: { direction: string; categoryId: string; refund: boolean }; totalPaise: number; count: number }>([
        { $match: { ...match, $nor: [unconverted] } },
        { $group: { _id: { direction: '$direction', categoryId: '$categoryId', refund: { $eq: [{ $type: '$refundOf' }, 'string'] } }, totalPaise: { $sum: '$amountPaise' }, count: { $sum: 1 } } },
      ])
      .toArray();
    let spentPaise = 0;
    let receivedPaise = 0;
    let count = 0;
    let refundedPaise = 0;
    const categories = new Map<string, { categoryId: string; spentPaise: number; count: number }>();
    for (const r of rows) {
      count += r.count;
      const refund = r._id.direction === 'credit' && r._id.refund;
      if (r._id.direction === 'credit' && !refund) { receivedPaise += r.totalPaise; continue; }
      const spent = refund ? -r.totalPaise : r.totalPaise;
      if (refund) refundedPaise += r.totalPaise;
      spentPaise += spent;
      const c = categories.get(r._id.categoryId) ?? { categoryId: r._id.categoryId, spentPaise: 0, count: 0 };
      categories.set(r._id.categoryId, { ...c, spentPaise: c.spentPaise + spent, count: c.count + (refund ? 0 : r.count) });
    }
    const byCategory = [...categories.values()];
    const sum = async (filter: Filter<TransactionDoc>) =>
      (await this.c.transactions.aggregate<{ totalPaise: number; count: number }>([{ $match: filter }, { $group: { _id: null, totalPaise: { $sum: '$amountPaise' }, count: { $sum: 1 } } }]).toArray())[0] ?? { totalPaise: 0, count: 0 };
    const [transfers, waiting] = await Promise.all([
      sum({ ...all, direction: 'debit', 'link.kind': 'self_transfer' }),
      sum({ ...period, status: 'needs_review', direction: 'debit' }),
    ]);
    byCategory.sort((a, b) => b.spentPaise - a.spentPaise);
    const foreign = foreignRows.map((r) => ({ ...r._id, amountMinor: r.amountMinor, count: r.count }));
    return {
      spentPaise, receivedPaise, count, byCategory, foreign, refundedPaise, transferredPaise: transfers.totalPaise,
      waitingPaise: waiting.totalPaise, waitingCount: waiting.count,
    };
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
