import { z } from 'zod';

/** Where a transaction record came from. */
export const TransactionSource = z.enum(['sms', 'email', 'csv', 'manual', 'text', 'image']);
export type TransactionSource = z.infer<typeof TransactionSource>;

/** Money moving out of (debit) or into (credit) the account. */
export const TransactionDirection = z.enum(['debit', 'credit']);
export type TransactionDirection = z.infer<typeof TransactionDirection>;

export const AccountKind = z.enum(['bank', 'card', 'wallet', 'unknown']);
export type AccountKind = z.infer<typeof AccountKind>;

export const PaymentChannel = z.enum([
  'upi',
  'card',
  'netbanking',
  'neft',
  'imps',
  'rtgs',
  'atm',
  'autodebit',
  'other',
]);
export type PaymentChannel = z.infer<typeof PaymentChannel>;

/**
 * A normalized transaction, the same shape regardless of whether it was
 * parsed from an SMS, an email or a CSV row. Amounts are in paise (integer)
 * to avoid floating point errors.
 */
export const Transaction = z.object({
  /** Stable id derived from the source message, used for de-duplication. */
  id: z.string(),
  source: TransactionSource,
  /** Id of the raw message on the source (SMS row id, Gmail message id). */
  sourceRef: z.string(),
  direction: TransactionDirection,
  amountPaise: z.number().int().nonnegative(),
  currency: z.literal('INR'),
  /** When the transaction happened, ISO 8601. */
  occurredAt: z.string(),
  /** Bank / issuer code, e.g. "HDFC". */
  institution: z.string(),
  accountKind: AccountKind,
  /** Last 4 digits of the account or card, when the message includes them. */
  accountLast4: z.string().nullable(),
  /** The debit card used, when the message names both the card and its bank account. */
  cardLast4: z.string().nullable().optional(),
  channel: PaymentChannel,
  /** Merchant, payee name or VPA, when the message includes it. */
  counterparty: z.string().nullable(),
  /** UPI / bank reference number, when present. */
  reference: z.string().nullable(),
  /** Available balance after this transaction, when the message reports it. */
  balancePaise: z.number().int().nullable(),
  categoryId: z.string(),
  /** Money back for an earlier purchase, when the message says so. */
  refund: z.boolean().optional(),
});
export type Transaction = z.infer<typeof Transaction>;

/** Latest known balance for one account. */
export const AccountBalance = z.object({
  institution: z.string(),
  accountKind: AccountKind,
  accountLast4: z.string().nullable(),
  balancePaise: z.number().int(),
  /** When the message that reported this balance was received, ISO 8601. */
  reportedAt: z.string(),
  source: TransactionSource,
});
export type AccountBalance = z.infer<typeof AccountBalance>;

export * from './itr.js';

export * from './finance-account.js';
export * from './statement-upload.js';
