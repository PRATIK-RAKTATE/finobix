export type FinanceAccountKind = 'bank' | 'credit_card' | 'debit_card';

/** A Gmail mailbox that seems to receive, or was confirmed to receive, an account's mail. */
export interface FinanceAccountMailbox {
  mailboxId: string;
  email: string;
  status: 'suggested' | 'confirmed' | 'rejected';
  /** Why it is suggested, e.g. "14 HDFC alerts for ··1234 in abc@gmail.com". */
  reason: string | null;
}

/** A bank account or card the user saved. Only the last 4 digits are ever stored. */
export interface FinanceAccount {
  id: string;
  institution: string | null;
  kind: FinanceAccountKind;
  last4: string;
  name: string | null;
  /** The bank account a debit card belongs to. */
  parentAccountId: string | null;
  /** Last 4 digits of replaced cards; their history stays on this account. */
  olderLast4: string[];
  upiIds: string[];
  hasStatementPassword: boolean;
  mailboxes: FinanceAccountMailbox[];
}

/** An account seen in the user's messages or statements that is not saved yet. */
export interface FinanceAccountSuggestion {
  institution: string | null;
  /** null: a card whose type the messages do not tell; the user chooses. */
  kind: FinanceAccountKind | null;
  last4: string;
  parentLast4: string | null;
  transactions: number;
}

/** What is missing for complete results; `action` says which screen fixes it. */
export type FinanceAccountGap =
  | { type: 'missing_statement'; action: 'upload_statement'; financeAccountId: string; month: string }
  | { type: 'no_mailbox'; action: 'link_mailbox'; financeAccountId: string }
  | { type: 'locked_bills'; action: 'enter_password'; count: number }
  | { type: 'locked_statement'; action: 'enter_password'; statementId: string; filename: string }
  | { type: 'mailbox_disconnected'; action: 'reconnect_mailbox'; mailboxId: string; email: string };

/** Which saved account a statement belongs to, or what the user has to decide. */
export type StatementAccountLink =
  | { state: 'linked'; financeAccountId: string; decidedBy: 'match' | 'user' }
  | { state: 'new'; proposed: { institution: string | null; kind: FinanceAccountKind | null; last4: string } }
  | { state: 'choose'; options: string[] };

/** Between two reported balances the recorded payments do not explain the change; negative: money left that is not recorded. */
export interface FinanceAccountBalanceGap {
  financeAccountId: string;
  from: string;
  to: string;
  differencePaise: number;
}
