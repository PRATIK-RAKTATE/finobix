import type { AccountBalance, Transaction } from '@finobix/contracts';

const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

type DedupeFields = Pick<Transaction, 'amountPaise' | 'direction' | 'accountLast4' | 'cardLast4' | 'reference' | 'occurredAt'>;

/** One of them names no account, or both name the same account or card. */
const accountsAgree = (a: DedupeFields, b: DedupeFields) => a.accountLast4 === null || b.accountLast4 === null
  || [a.accountLast4, a.cardLast4].some((d) => !!d && (d === b.accountLast4 || d === b.cardLast4));

/** 12-digit UPI reference / RRN: every bank message about one payment carries the same one. */
const isUpiReference = (reference: string) => /^\d{12}$/.test(reference);

/**
 * True when two references prove two different payments: both are UPI/RRN numbers and they differ. Other kinds
 * are not compared, because an SMS (UTR) and a receipt (order number) of one payment carry different references.
 */
export function referencesConflict(a: string | null, b: string | null): boolean {
  return !!a && !!b && a !== b && isUpiReference(a) && isUpiReference(b);
}

/**
 * Removes the same transaction reported twice (e.g. bank SMS plus a UPI app
 * SMS, or later the same spend from SMS and email). Two records are treated
 * as duplicates when they share a reference number and direction (both sides of a
 * self-transfer share one reference), or when amount, direction and account match
 * within a 10 minute window and their references do not conflict.
 * Input order does not matter; output is newest first.
 */
export function dedupeTransactions<T extends DedupeFields>(transactions: readonly T[]): T[] {
  const sorted = [...transactions].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  const kept: T[] = [];
  const seenRefs = new Set<string>();

  for (const tx of sorted) {
    const refKey = tx.reference && `${tx.direction}:${tx.reference}`;
    if (refKey && seenRefs.has(refKey)) continue;
    const time = Date.parse(tx.occurredAt);
    const near = kept.some(
      (k) =>
        k.amountPaise === tx.amountPaise &&
        k.direction === tx.direction &&
        !referencesConflict(k.reference, tx.reference) &&
        accountsAgree(k, tx) &&
        Math.abs(Date.parse(k.occurredAt) - time) <= DUPLICATE_WINDOW_MS,
    );
    if (near) continue;
    if (refKey) seenRefs.add(refKey);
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
