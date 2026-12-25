import { INSTITUTIONS } from '@finobix/constants';
import type { AccountKind, FinanceAccountKind, StatementAccountLink } from '@finobix/contracts';
import { institutionFromText } from '@finobix/parsers';
import type { FinanceAccountDoc } from './models.js';

/** Bank code for a code or a printed name ("HDFC Bank Ltd"); null when it is no bank we know. */
export function bankCode(value: string | null | undefined): string | null {
  if (!value) return null;
  const upper = value.trim().toUpperCase();
  return INSTITUTIONS.find((i) => i.code === upper)?.code ?? institutionFromText(value);
}

type Known = Pick<FinanceAccountDoc, '_id' | 'institution' | 'kind' | 'last4' | 'olderLast4' | 'parentAccountId'>;
type Kind = AccountKind | FinanceAccountKind;

const kindFits = (kind: Kind, account: FinanceAccountKind) =>
  kind === 'unknown' || kind === 'wallet' || kind === account || (kind === 'card' && account !== 'bank');

/** Saved accounts that agree with everything a message or statement states. */
export function matchingAccounts<T extends Known>(accounts: T[], q: { institution: string | null; kind: Kind; last4: string }): T[] {
  const bank = bankCode(q.institution);
  return accounts.filter((a) => (a.last4 === q.last4 || a.olderLast4.includes(q.last4))
    && kindFits(q.kind, a.kind) && (!bank || !a.institution || bank === a.institution));
}

/** The one account a transaction belongs to (a debit card counts as its bank account); null when none or several fit. */
export function accountForTransaction(
  accounts: Known[],
  tx: { institution: string | null; accountKind: AccountKind; accountLast4: string | null; cardLast4?: string | null },
): string | null {
  const tries = [
    ...(tx.accountLast4 ? [{ kind: tx.accountKind, last4: tx.accountLast4 }] : []),
    ...(tx.cardLast4 ? [{ kind: 'card' as const, last4: tx.cardLast4 }] : []),
  ];
  for (const t of tries) {
    const ids = new Set(matchingAccounts(accounts, { institution: tx.institution, ...t }).map((a) => a.parentAccountId ?? a._id));
    if (ids.size === 1) return [...ids][0];
    if (ids.size) return null;
  }
  return null;
}

/** Links a statement to an account only on an exact match; otherwise says what the user has to decide. */
export function accountForStatement(
  accounts: Known[],
  meta: { institution: string | null; kind: 'bank' | 'credit_card' | 'other'; accountLast4: string | null },
  chosenId: string | null,
): StatementAccountLink {
  if (chosenId && accounts.some((a) => a._id === chosenId)) return { state: 'linked', financeAccountId: chosenId, decidedBy: 'user' };
  const bank = bankCode(meta.institution);
  const kind = meta.kind === 'other' ? null : meta.kind;
  if (!meta.accountLast4) {
    return { state: 'choose', options: accounts.filter((a) => a.kind !== 'debit_card' && (!bank || a.institution === bank) && (!kind || a.kind === kind)).map((a) => a._id) };
  }
  const sameDigits = matchingAccounts(accounts, { institution: null, kind: 'unknown', last4: meta.accountLast4 });
  if (!sameDigits.length) return { state: 'new', proposed: { institution: bank, kind, last4: meta.accountLast4 } };
  const exact = sameDigits.filter((a) => bank && a.institution === bank && a.kind === kind);
  return exact.length === 1
    ? { state: 'linked', financeAccountId: exact[0]._id, decidedBy: 'match' }
    : { state: 'choose', options: sameDigits.map((a) => a._id) };
}
