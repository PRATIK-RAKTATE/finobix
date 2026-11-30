export type BankId =
  | 'summit'
  | 'crest'
  | 'horizon-a'
  | 'horizon-b'
  | 'vertex'
  | 'metro';

export interface BalanceSeriesPoint {
  date: string;
  label: string;
  balance: number;
}

export interface BankAccount {
  id: BankId;
  name: string;
  shortName: string;
  balance: number;
  maskedBalance: number;
  accountNumber: string;
  ifscCode: string;
  swiftBic: string;
  holderName: string;
  badgeBg: string;
  badgeText: string;
  badgeGlyph: 'circle' | 'triangle' | 'ring' | 'bolt' | 'grid';
  series: BalanceSeriesPoint[];
}

export type TransactionType = 'INCOMING' | 'OUTGOING';

export interface Transaction {
  id: string;
  bankId: BankId;
  creditCardId?: string;
  type: TransactionType;
  amount: number;
  maskedAmount: number;
  merchant: string;
  maskedMerchant: string;
  tag: string | null;
  subTag?: string | null;
  timestamp: string; // ISO string
  displayDate: string;
  displayTime?: string;
  monthKey: string; // e.g. '2026-11'
  monthHeading: string; // e.g. 'November 2026'
  fullDateLabel: string;
  bookmarked: boolean;
  excludedFromCashFlow: boolean;
  notes: string;
  referenceId: string;
  narration: string;
  accountMask: string;
}

export interface CashFlowMonth {
  key: string;
  label: string;
  incoming: number;
  outgoing: number;
  invested: number;
  left: number;
  avgIncoming: number;
  avgOutgoing: number;
}

export interface SpendingSubCategory {
  name: string;
  amount: number;
  icon: 'scissors' | 'dashed' | 'monitor' | 'coffee' | 'utensils' | 'bag' | 'car' | 'handshake';
  percentage: number;
}

export interface SpendingCategory {
  id: string;
  name: string;
  label: string;
  total: number;
  subCategories: SpendingSubCategory[];
}

export interface SpendingMonth {
  key: string;
  label: string;
  untaggedCount: number;
  categories: SpendingCategory[];
}

export interface CreditCard {
  id: string;
  name: string;
  last4: string;
  issuer: string;
  badgeGlyph: 'ring' | 'grid' | 'circle';
  badgeColor: string;
  activeBg: string;
  activeBorder: string;
  dueBadge?: string;
  limit: number;
  unbilled: number;
  unbilledSince: string;
  billed: number;
  outstanding: number;
  left: number;
  statementStatus: string;
  statementStatusTone: 'arrived' | 'pending';
  nextStatementDate: string;
  progressRatio: number;
}

export interface TagCategoryGroup {
  name: string;
  description: string;
  items: { label: string; iconKey: string }[];
}

export interface TransactionFilters {
  query: string;
  sort: 'newest' | 'oldest';
  timeRange: 'all' | 'week' | 'month' | 'year';
  bankId: 'all' | BankId;
  incomingOnly: boolean;
  outgoingOnly: boolean;
  bookmarkedOnly: boolean;
  excludedOnly: boolean;
  untaggedOnly: boolean;
  noMerchantOnly: boolean;
}
