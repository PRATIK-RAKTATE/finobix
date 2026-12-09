import type { Db, Document } from 'mongodb';
import type { User } from '../auth/index.js';
import type { AiCallDoc } from '../finance/models.js';

/** AI calls are kept 90 days (TTL on ai_calls), so cost can be shown for at most that long. */
export const AI_COST_MAX_DAYS = 90;
const TZ = 'Asia/Kolkata';
const IST_MS = 5.5 * 3_600_000;
/** Mail is classified in batches of up to this many messages per AI call. */
const CLASSIFY_BATCH = 15;

type Sum = { calls: number; errors: number; costUsd: number; unpriced: number; inputTokens: number; outputTokens: number };

const sums = {
  calls: { $sum: 1 },
  errors: { $sum: { $cond: [{ $eq: ['$status', 'error'] }, 1, 0] } },
  costUsd: { $sum: { $ifNull: ['$costUsd', 0] } },
  unpriced: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'success'] }, { $eq: [{ $ifNull: ['$costUsd', null] }, null] }] }, 1, 0] } },
  inputTokens: { $sum: { $ifNull: ['$inputTokens', 0] } },
  outputTokens: { $sum: { $ifNull: ['$outputTokens', 0] } },
};

const empty = (): Sum => ({ calls: 0, errors: 0, costUsd: 0, unpriced: 0, inputTokens: 0, outputTokens: 0 });
const clean = ({ calls, errors, costUsd, unpriced, inputTokens, outputTokens }: Sum): Sum =>
  ({ calls, errors, costUsd: Math.round(costUsd * 1e6) / 1e6, unpriced, inputTokens, outputTokens });

/** Midnight in India time, `daysAgo` days back. */
function istMidnight(now: number, daysAgo = 0) {
  const ist = new Date(now + IST_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() - daysAgo) - IST_MS);
}

function istMonthStart(now: number) {
  const ist = new Date(now + IST_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_MS);
}

/**
 * What the AI has cost, from the per-user AI call log: totals for today, the
 * last 7 and 30 days and this month (India time), a projection for the month,
 * and, for the chosen period, cost per day, per user, per kind of work and per model.
 */
export async function aiCostReport(db: Db, days: number) {
  const calls = db.collection<AiCallDoc>('ai_calls');
  const now = Date.now();
  const options = { maxTimeMS: 30_000, allowDiskUse: true };
  const today = istMidnight(now);
  const week = istMidnight(now, 6);
  const month = istMonthStart(now);
  const thirty = istMidnight(now, 29);
  const since = istMidnight(now, days - 1);
  const oldest = new Date(Math.min(month.getTime(), thirty.getTime(), since.getTime()));
  const period = (from: Date) => ({ $gte: ['$createdAt', from] });
  const inPeriod = (from: Date, field: string) => ({ $sum: { $cond: [period(from), field === 'calls' ? 1 : { $ifNull: [`$${field}`, 0] }, 0] } });

  const totalsPipeline: Document[] = [
    { $match: { createdAt: { $gte: oldest } } },
    {
      $group: {
        _id: null,
        todayCalls: inPeriod(today, 'calls'), todayCost: inPeriod(today, 'costUsd'),
        weekCalls: inPeriod(week, 'calls'), weekCost: inPeriod(week, 'costUsd'),
        monthCalls: inPeriod(month, 'calls'), monthCost: inPeriod(month, 'costUsd'),
        thirtyCalls: inPeriod(thirty, 'calls'), thirtyCost: inPeriod(thirty, 'costUsd'),
      },
    },
  ];
  const match = { $match: { createdAt: { $gte: since } } };
  const [totalsRow, period$, byDay, byKind, byModel, byUser] = await Promise.all([
    calls.aggregate<Record<string, number>>(totalsPipeline, options).next(),
    calls.aggregate<Sum>([match, { $group: { _id: null, ...sums } }], options).next(),
    calls.aggregate<Sum & { _id: string }>([
      match,
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: TZ } }, ...sums } },
      { $sort: { _id: 1 } },
    ], options).toArray(),
    calls.aggregate<Sum & { _id: string }>([match, { $group: { _id: '$kind', ...sums } }, { $sort: { costUsd: -1 } }], options).toArray(),
    calls.aggregate<Sum & { _id: { model: string | null; provider: string | null } }>([
      match,
      { $group: { _id: { model: '$model', provider: '$provider' }, ...sums } },
      { $sort: { costUsd: -1 } },
    ], options).toArray(),
    calls.aggregate<Sum & { _id: string; todayCost: number }>([
      match,
      { $group: { _id: '$userId', ...sums, todayCost: inPeriod(today, 'costUsd') } },
      { $sort: { costUsd: -1 } },
    ], options).toArray(),
  ]);

  const users = new Map(
    (await db.collection<User>('users')
      .find({ _id: { $in: byUser.map((u) => u._id) } }, { projection: { _id: 1, email: 1, name: 1 }, maxTimeMS: 10_000 })
      .toArray()).map((u) => [u._id, u]),
  );

  // Every day of the period, including days without calls.
  const dayRows = new Map(byDay.map((d) => [d._id, d]));
  const dailyCost = Array.from({ length: days }, (_, i) => {
    const date = new Date(istMidnight(now, days - 1 - i).getTime() + IST_MS).toISOString().slice(0, 10);
    return { date, ...clean(dayRows.get(date) ?? empty()) };
  });

  const t = totalsRow ?? {};
  const weekCost = t.weekCost ?? 0;
  const ist = new Date(now + IST_MS);
  const daysInMonth = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + 1, 0)).getUTCDate();
  const classify = byKind.find((k) => k._id === 'mail_classify');
  const classifyPerCall = classify && classify.calls - classify.errors > 0 ? classify.costUsd / (classify.calls - classify.errors) : null;
  const round = (n: number) => Math.round(n * 1e6) / 1e6;

  return {
    asOf: new Date(now).toISOString(),
    timeZone: TZ,
    days,
    keptDays: AI_COST_MAX_DAYS,
    totals: {
      today: { calls: t.todayCalls ?? 0, costUsd: round(t.todayCost ?? 0) },
      last7Days: { calls: t.weekCalls ?? 0, costUsd: round(weekCost) },
      thisMonth: { calls: t.monthCalls ?? 0, costUsd: round(t.monthCost ?? 0) },
      last30Days: { calls: t.thirtyCalls ?? 0, costUsd: round(t.thirtyCost ?? 0) },
      // At the last 7 days' daily rate.
      projectedMonthUsd: round((weekCost / 7) * daysInMonth),
    },
    period: clean(period$ ?? empty()),
    dailyCost,
    byKind: byKind.map((k) => ({ kind: k._id, ...clean(k), avgCostUsd: k.calls ? round(k.costUsd / k.calls) : 0 })),
    byModel: byModel.map((m) => ({ model: m._id.model, provider: m._id.provider, ...clean(m) })),
    byUser: byUser.map((u) => ({
      userId: u._id,
      email: users.get(u._id)?.email ?? null,
      name: users.get(u._id)?.name ?? null,
      ...clean(u),
      todayCostUsd: round(u.todayCost),
    })),
    mail: {
      classifyCostPerCallUsd: classifyPerCall === null ? null : round(classifyPerCall),
      // A full batch is 15 mails; smaller batches cost more per mail, so this is the lowest it can be.
      classifyCostPer1000MailsUsd: classifyPerCall === null ? null : round((classifyPerCall / CLASSIFY_BATCH) * 1000),
    },
  };
}
