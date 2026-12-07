import { randomUUID } from 'node:crypto';
import { ApiError } from '../shared/http.js';
import type { CategoryRuleDoc, FinanceCollections } from './models.js';

const matchKey = (value: string) => value.trim().toLowerCase();

export function categoryRuleToApi(doc: CategoryRuleDoc) {
  return {
    id: doc._id,
    matchValue: doc.matchValue,
    categoryId: doc.categoryId,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export class CategoryRulesService {
  constructor(private readonly c: FinanceCollections) {}

  list(userId: string) {
    return this.c.categoryRules.find({ userId }).sort({ createdAt: 1, _id: 1 }).toArray();
  }

  async upsert(userId: string, matchValue: string, categoryId: string) {
    const now = new Date();
    const doc = await this.c.categoryRules.findOneAndUpdate(
      { userId, matchKey: matchKey(matchValue) },
      { $setOnInsert: { _id: randomUUID(), createdAt: now }, $set: { matchValue: matchValue.trim(), categoryId, updatedAt: now } },
      { upsert: true, returnDocument: 'after' },
    );
    if (!doc) throw new Error('Category rule upsert returned no document');
    return doc;
  }

  async remove(userId: string, id: string) {
    const result = await this.c.categoryRules.deleteOne({ userId, _id: id });
    if (!result.deletedCount) throw new ApiError('NOT_FOUND', 'Category rule not found.');
  }

  async applyToExisting(userId: string, rule: CategoryRuleDoc) {
    // Normalize historical and new counterparties the same way, including Unicode.
    const eligible = { userId, deletedAt: null, categorySource: { $ne: 'user' as const } };
    const cursor = this.c.transactions.find(
      { ...eligible, counterparty: { $type: 'string' } },
      { projection: { counterparty: 1 } },
    );
    let count = 0;
    for await (const tx of cursor) {
      if (matchKey(tx.counterparty!) !== rule.matchKey) continue;
      const result = await this.c.transactions.updateOne(
        { ...eligible, _id: tx._id, counterparty: tx.counterparty },
        { $set: { categoryId: rule.categoryId, categorySource: 'rule', categoryRuleId: rule._id, updatedAt: new Date() } },
      );
      count += result.modifiedCount;
    }
    return count;
  }

  match(userId: string, counterparty: string | null) {
    const key = counterparty && matchKey(counterparty);
    return key ? this.c.categoryRules.findOne({ userId, matchKey: key }) : null;
  }
}
