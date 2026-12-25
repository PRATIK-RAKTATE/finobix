import type { Collection, Db } from 'mongodb';
import type { FinanceAccountKind } from '@finobix/contracts';
import type { EncryptedSecret } from '../email/models.js';

/** A bank account or card the user confirmed. `accountId` elsewhere means a Gmail mailbox; this is `financeAccountId`. */
export interface FinanceAccountDoc {
  _id: string;
  userId: string;
  institution: string | null;
  kind: FinanceAccountKind;
  /** Last 4 digits only; the full number is never stored. */
  last4: string;
  name: string | null;
  parentAccountId: string | null;
  olderLast4: string[];
  upiIds: string[];
  /** The user's decisions; suggestions are computed from stored mail when read. */
  mailboxes: { mailboxId: string; status: 'confirmed' | 'rejected' }[];
  /** Opens this account's statement PDFs. Encrypted; never returned, logged or sent to AI. */
  statementPassword?: EncryptedSecret | null;
  createdAt: Date;
  updatedAt: Date;
}

export async function financeAccounts(db: Db): Promise<Collection<FinanceAccountDoc>> {
  const accounts = db.collection<FinanceAccountDoc>('finance_accounts');
  await accounts.createIndex({ userId: 1, institution: 1, kind: 1, last4: 1 }, { unique: true });
  return accounts;
}
