import type { CategoryId } from '@finobix/constants';
import type { PaymentChannel, TransactionDirection } from '@finobix/contracts';

export interface CategorizeInput {
  direction: TransactionDirection;
  channel: PaymentChannel;
  counterparty: string | null;
  /** Full message text, used as a fallback signal. */
  text: string;
}

/** Keyword rules, checked in order. First match wins. */
const DEBIT_RULES: ReadonlyArray<[CategoryId, RegExp]> = [
  ['food', /swiggy|zomato|domino|pizza|mcdonald|kfc|starbucks|cafe|restaurant|eatclub|burger/i],
  ['groceries', /bigbasket|blinkit|zepto|instamart|dmart|grofers|jiomart|more retail|reliance fresh|grocery/i],
  ['shopping', /amazon|flipkart|myntra|ajio|meesho|nykaa|tata ?cliq|croma|decathlon|ikea/i],
  ['transport', /uber|\bola\b|rapido|irctc|redbus|metro|fastag|petrol|fuel|hpcl|bpcl|iocl|indian ?oil|shell|makemytrip|indigo|air ?india/i],
  ['recharge', /recharge|jio|airtel|\bvi\b|vodafone|bsnl|tata ?play|dish ?tv/i],
  ['bills', /electricity|bescom|msedcl|tneb|tata ?power|adani|broadband|water bill|gas bill|piped gas|mahanagar|bbps|billdesk|insurance|lic\b/i],
  ['entertainment', /netflix|spotify|hotstar|prime ?video|bookmyshow|pvr|inox|youtube|sonyliv|zee5/i],
  ['health', /pharm|apollo|medplus|1mg|netmeds|hospital|clinic|diagnostic|practo|healthkart/i],
  ['emi', /\bemi\b|\bloan\b|bajaj ?fin|\bnach\b|home ?credit/i],
  ['investment', /zerodha|groww|upstox|\bsip\b|mutual ?fund|\bmf\b|kuvera|coin by|nps|ppf/i],
];

const CREDIT_RULES: ReadonlyArray<[CategoryId, RegExp]> = [
  ['salary', /salary|\bsal\b|payroll/i],
  ['shopping', /refund/i],
];

/**
 * Rule-based starter categorization (SOW module 7). This is also the
 * fallback when the LLM is unavailable.
 */
export function categorize(input: CategorizeInput): CategoryId {
  const haystack = `${input.counterparty ?? ''} ${input.text}`;
  const rules = input.direction === 'debit' ? DEBIT_RULES : CREDIT_RULES;
  for (const [category, re] of rules) {
    if (re.test(haystack)) return category;
  }
  if (input.direction === 'credit') return 'income';
  if (input.channel === 'atm') return 'cash';
  if (input.channel === 'autodebit') return 'emi';
  if (input.channel === 'neft' || input.channel === 'imps' || input.channel === 'rtgs') return 'transfer';
  // UPI to a personal VPA (phone-number style) is usually a transfer.
  if (input.channel === 'upi' && /\b\d{10}@/.test(input.counterparty ?? '')) return 'transfer';
  return 'uncategorized';
}
