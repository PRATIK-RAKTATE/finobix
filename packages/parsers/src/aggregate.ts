import type { AccountBalance, Transaction } from '@finobix/contracts';

const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

type DedupeFields = Pick<Transaction, 'amountPaise' | 'direction' | 'accountLast4' | 'reference' | 'occurredAt'>;

/**
 * Removes the same transaction reported twice (e.g. bank SMS plus a UPI app
 * SMS, or later the same spend from SMS and email). Two records are treated
 * as duplicates when they share a reference number, or when amount,
 * direction and account match within a 10 minute window.
 * Input order does not matter; output is newest first.
 */
export function dedupeTransactions<T extends DedupeFields>(transactions: readonly T[]): T[] {
  const sorted = [...transactions].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  const kept: T[] = [];
  const seenRefs = new Set<string>();

  for (const tx of sorted) {
    if (tx.reference && seenRefs.has(tx.reference)) continue;
    const time = Date.parse(tx.occurredAt);
    const near = kept.some(
      (k) =>
        k.amountPaise === tx.amountPaise &&
        k.direction === tx.direction &&
        (k.accountLast4 === null || tx.accountLast4 === null || k.accountLast4 === tx.accountLast4) &&
        Math.abs(Date.parse(k.occurredAt) - time) <= DUPLICATE_WINDOW_MS,
    );
    if (near) continue;
    if (tx.reference) seenRefs.add(tx.reference);
    kept.push(tx);
  }
  return kept;
}

function accountKey(b: Pick<AccountBalance, 'institution' | 'accountLast4'>): string {
  return `${b.institution}:${b.accountLast4 ?? '????'}`;
}

/** The most recently reported balance for each account. */
export function latestBalances(balances: readonly AccountBalance[]): AccountBalance[] {
  const byAccount = new Map<string, AccountBalance>();
  for (const b of balances) {
    const key = accountKey(b);
    const current = byAccount.get(key);
    if (!current || b.reportedAt > current.reportedAt) byAccount.set(key, b);
  }
  return [...byAccount.values()].sort((a, b) => b.reportedAt.localeCompare(a.reportedAt));
}

export interface PeriodSummary {
  spentPaise: number;
  receivedPaise: number;
  count: number;
}

export function summarize(transactions: readonly Transaction[]): PeriodSummary {
  let spentPaise = 0;
  let receivedPaise = 0;
  for (const tx of transactions) {
    if (tx.direction === 'debit') spentPaise += tx.amountPaise;
    else receivedPaise += tx.amountPaise;
  }
  return { spentPaise, receivedPaise, count: transactions.length };
}
