import type {
  AccountBalance,
  AccountKind,
  PaymentChannel,
  Transaction,
  TransactionDirection,
  TransactionSource,
} from '@finobix/contracts';
import { categorize } from '../categorize';
import { institutionForSender, institutionFromText, isBusinessSender, isPhoneNumberSender, isPromotionalSender, isRecognizedBankSender, looksLikeBankAlertFromPhone, senderHeader } from './sender';

/** A raw SMS as read from the device inbox. */
export interface RawSms {
  /** SMS provider row id. */
  id: string;
  /** Sender address, e.g. "VM-HDFCBK". */
  address: string;
  body: string;
  /** Received time, epoch milliseconds. */
  date: number;
}

export interface ParsedSms {
  /** Null for balance-only alerts. */
  transaction: Transaction | null;
  /** Null when the message does not report a balance. */
  balance: AccountBalance | null;
}

const AMOUNT = String.raw`(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)`;

// "Avl Bal Rs 500", "Avl bal: INR 500", "Available Bal in A/c XX1234 on 20-NOV-26 is INR 500".
const BALANCE_RE = new RegExp(String.raw`\b(?:avl\.?|avbl\.?|available|avail\.?|clear|closing|total)?\s*bal(?:ance)?\b.{0,60}?` + AMOUNT, 'i');
const AMOUNT_RE = new RegExp(AMOUNT, 'i');
/** SBI style: "A/C X9876 debited by 1,200.50" with no currency marker. */
const BARE_AMOUNT_RE = /(?:debited|credited)\s+(?:by|with|for)\s+([\d,]+(?:\.\d{1,2})?)\b/i;

const DEBIT_WORDS = /\b(debited|debit|spent|withdrawn|paid|sent|purchase|deducted|dr\.?)\b/i;
const CREDIT_WORDS = /\b(credited|credit|received|deposited|refund(?:ed)?|cr\.?)\b/i;

/** Messages that mention money but are not completed transactions. */
const NOT_A_TRANSACTION = [
  /\botp\b/i,
  /one[- ]time password/i,
  /\bverification code\b/i,
  /will be (?:debited|credited|deducted)/i,
  /\bis due\b|\bdue (?:on|by|date)\b|\bmin(?:imum)?\.? (?:amt|amount) due\b/i,
  /\bhas requested\b|\bcollect request\b|\brequesting\b/i,
  /\bdeclined\b|\bfailed\b|\bunsuccessful\b|\brejected\b/i,
  /\bpre-?approved\b|\bloan (?:of )?up ?to\b|\boffer\b|\bcashback upto\b/i,
  /\bstatement (?:for|is generated)\b/i,
  /\bmandate\b.{0,60}\b(?:created|registered|set ?up)\b/i,
  /\bhas been set ?up\b/i,
  /\breported your fund bal\b/i,
];

export function isNonTransactionNotice(body: string): boolean {
  return NOT_A_TRANSACTION.some(re => re.test(body));
}

const OTP_RE = /\botp\b|one[- ]time password|verification code/i;

export function isOtp(body: string): boolean {
  return OTP_RE.test(body);
}

function toPaise(amount: string): number {
  return Math.round(parseFloat(amount.replace(/,/g, '')) * 100);
}

function firstMatchIndex(re: RegExp, text: string): number {
  const m = re.exec(text);
  return m ? m.index : -1;
}

function detectDirection(text: string): TransactionDirection | null {
  // "Credit Card" / "Debit Card" name the instrument, not the direction.
  const body = text.replace(/\b(?:credit|debit)\s+card\b/gi, 'card');
  const d = firstMatchIndex(DEBIT_WORDS, body);
  const c = firstMatchIndex(CREDIT_WORDS, body);
  if (d === -1 && c === -1) return null;
  if (d === -1) return 'credit';
  if (c === -1) return 'debit';
  // "debited from A/c ... credited to VPA" — the account's own verb comes first.
  return d < c ? 'debit' : 'credit';
}

function detectAccount(body: string): { kind: AccountKind; last4: string | null; cardLast4?: string } {
  const card = /(?:credit|debit)?\s*card\s*(?:no\.?)?\s*(?:ending\s*(?:with|in)?)?\s*[x*.\s]*(\d{4})\b/i.exec(body);
  const acct =
    /(?:a\/c|acct|account|ac)\s*(?:no\.?)?\s*(?:ending\s*(?:with|in)?)?\s*[x*.\s]*(\d{3,6})\b/i.exec(body);
  // "Debit Card XX1111 linked to A/c XX2222": the money leaves the bank account; the card belongs to it.
  if (card && acct && /\bdebit\s+card\b|\blinked to\b/i.test(body) && !/\bcredit\s+card\b/i.test(body)) {
    return { kind: 'bank', last4: acct[1]!.slice(-4), cardLast4: card[1]! };
  }
  if (card) return { kind: 'card', last4: card[1]! };
  if (acct) return { kind: 'bank', last4: acct[1]!.slice(-4) };
  const masked = /\b[x*]{2,}(\d{3,6})\b/i.exec(body);
  if (masked) return { kind: /card/i.test(body) ? 'card' : 'bank', last4: masked[1]!.slice(-4) };
  return { kind: /card/i.test(body) ? 'card' : 'unknown', last4: null };
}

function detectChannel(body: string): PaymentChannel {
  if (/\bupi\b|\bvpa\b|@[a-z]{2,}\b/i.test(body)) return 'upi';
  if (/\batm\b|withdrawn/i.test(body)) return 'atm';
  if (/\bnach\b|auto[- ]?debit|auto ?pay\b|\bmandate\b|\bsi\b|standing instruction/i.test(body)) return 'autodebit';
  if (/\bneft\b/i.test(body)) return 'neft';
  if (/\bimps\b/i.test(body)) return 'imps';
  if (/\brtgs\b/i.test(body)) return 'rtgs';
  if (/card/i.test(body)) return 'card';
  if (/net ?banking|\bnetbk\b/i.test(body)) return 'netbanking';
  return 'other';
}

function clean(s: string): string {
  return s.replace(/\s+/g, ' ').replace(/[.,;:-]+$/, '').trim();
}

const COUNTERPARTY_RE =
  /\b(?:to|at|from|by|towards|trf to|transfer to|info:?)\s+(?!a\/c|ac\b|acct|account|your|you)([A-Za-z][A-Za-z0-9&'. _*-]{1,40}?)(?=\s+(?:on|ref|refno|upi|avl|avbl|is|for|via|dated|date|thru|through|has|was|bal|rrn|utr|txn)\b|[.,;(]|\s*$)/gi;

function detectCounterparty(body: string): string | null {
  const vpa = /\b([\w.-]{2,}@[a-z][a-z0-9]{1,})\b/i.exec(body);
  if (vpa) return vpa[1]!.toLowerCase();
  // Try every candidate: "debited by Rs. 10 for UPI payment to SHOP" must skip "by Rs".
  for (const m of body.matchAll(COUNTERPARTY_RE)) {
    const name = clean(m[1]!);
    if (name.length < 2) continue;
    if (/^(?:rs|inr)\b|^x+\d*$|^\d/i.test(name)) continue;
    return name;
  }
  return null;
}

/** A reference always has a digit: "UPI txn successful" and "Txn details" name no reference. */
function detectReference(body: string): string | null {
  const m =
    /(?:upi\s*ref(?:erence)?|ref(?:erence)?|rrn|txn\s*(?:id|no)?|utr)\.?\s*(?:no\.?|number|id)?\s*[:#-]?\s*((?=[A-Za-z]*\d)[A-Za-z0-9]{6,})/i.exec(
      body,
    );
  return m ? m[1]! : null;
}

export interface TextParseInput {
  /** Stable id of the source item (SMS row id, Gmail message id, capture id). */
  sourceRef: string;
  source: TransactionSource;
  text: string;
  /** When the message was received, epoch milliseconds. */
  date: number;
  /** Bank / issuer code when the sender is known, e.g. "HDFC". */
  institution: string | null;
  /** Label to use when the institution is unknown (sender header, email domain). */
  fallbackInstitution?: string;
}

/**
 * Rule-based parser shared by SMS, bank alert emails and pasted text.
 * Returns null for OTPs, promos, reminders and anything that is not a
 * completed transaction or a balance alert.
 */
export function parseTransactionText(input: TextParseInput): ParsedSms | null {
  const body = input.text.replace(/\s+/g, ' ').trim();
  if (!body || isNonTransactionNotice(body)) return null;

  const known = input.institution;
  const institution = known ?? input.fallbackInstitution ?? 'UNKNOWN';
  const account = detectAccount(body);
  const occurredAt = new Date(input.date).toISOString();

  const balanceMatch = BALANCE_RE.exec(body);
  // "Bal is Rs. 540.39 DR" means overdrawn: a negative balance.
  const overdrawn = balanceMatch ? /^\s*(?:dr\b|debit\b)/i.test(body.slice(balanceMatch.index + balanceMatch[0].length)) : false;
  const balancePaise = balanceMatch ? toPaise(balanceMatch[1]!) * (overdrawn ? -1 : 1) : null;
  // Remove the balance phrase so its amount is not taken as the transaction amount.
  const withoutBalance = balanceMatch ? body.replace(balanceMatch[0], ' ') : body;

  const direction = detectDirection(withoutBalance);
  const amountMatch = AMOUNT_RE.exec(withoutBalance) ?? BARE_AMOUNT_RE.exec(withoutBalance);

  // Unknown senders must look strongly transactional to avoid parsing promos.
  if (!known && !(direction && amountMatch && account.last4)) {
    return null;
  }

  let transaction: Transaction | null = null;
  if (direction && amountMatch) {
    const counterparty = detectCounterparty(withoutBalance);
    const channel = detectChannel(body);
    transaction = {
      id: `${input.source}:${input.sourceRef}`,
      source: input.source,
      sourceRef: input.sourceRef,
      direction,
      amountPaise: toPaise(amountMatch[1]!),
      currency: 'INR',
      occurredAt,
      institution,
      accountKind: account.kind,
      accountLast4: account.last4,
      ...(account.cardLast4 ? { cardLast4: account.cardLast4 } : {}),
      channel,
      counterparty,
      reference: detectReference(body),
      balancePaise,
      categoryId: categorize({ direction, channel, counterparty, text: body }),
      ...(direction === 'credit' && /\brefund(?:ed)?\b|\brevers(?:al|ed)\b/i.test(body) ? { refund: true } : {}),
    };
  }

  const balance: AccountBalance | null =
    balancePaise !== null
      ? {
          institution,
          accountKind: account.kind,
          accountLast4: account.last4,
          balancePaise,
          reportedAt: occurredAt,
          source: input.source,
        }
      : null;

  if (!transaction && !balance) return null;
  return { transaction, balance };
}

/** Parses one bank / card SMS. Personal numbers are never parsed. */
export function parseSms(sms: RawSms): ParsedSms | null {
  if (isPhoneNumberSender(sms.address)) {
    // Only strict bank alerts from a phone number; never personal messages.
    if (!looksLikeBankAlertFromPhone(sms.body)) return null;
    return parseTransactionText({ source: 'sms', sourceRef: sms.id, text: sms.body, date: sms.date, institution: institutionFromText(sms.body) });
  }
  if (!isBusinessSender(sms.address) || isPromotionalSender(sms.address)) return null;
  return parseTransactionText({
    source: 'sms',
    sourceRef: sms.id,
    text: sms.body,
    date: sms.date,
    institution: institutionForSender(sms.address),
    fallbackInstitution: senderHeader(sms.address) ?? undefined,
  });
}

/** Financial sender and content checks before uploading. No transaction parsing here. */
export function isFinancialSmsCandidate(sms: RawSms): boolean {
  if (!isRecognizedBankSender(sms.address)) return false;
  const body = sms.body.replace(/\s+/g, ' ');
  if (isOtp(body) || /\b(?:passcode|auth(?:entication)? code|security code|verification pin|one[- ]time (?:code|pin))\b/i.test(body)) return false;
  if (/\b(?:pre-?approved|exclusive offer|limited[- ]time offer|shop now|cashback up ?to|loan (?:of )?up ?to)\b/i.test(body)) return false;
  if (/\b(?:debited|credited|mandate|repayment|instalments?|installments?|statements?)\b/i.test(body)) return true;
  return MONEY_HINT.test(body) && /\b(?:a\/c|acct|account|card|bal(?:ance)?|limit|paid|sent|received|spent|withdrawal|withdrawn|transfer(?:red)?|deposit(?:ed)?|payment|purchase|refund(?:ed)?|txn|transaction|upi|bill|due)\b/i.test(body);
}

const MONEY_HINT = /(?:rs\.?|inr|₹)\s*[\d,]+/i;

/**
 * Whether a bank SMS is worth storing: it parses as a transaction, or it isn't
 * an OTP and mentions a money amount (so AI can try to read it). The phone
 * uses this to decide what to upload and the server re-checks with it.
 */
export function shouldIngestSms(sms: RawSms, parsed: ParsedSms | null = parseSms(sms)): boolean {
  if (parsed) return true;
  // Phone-number senders: only fully parsed bank alerts, never AI fallback.
  if (isPromotionalSender(sms.address) || isPhoneNumberSender(sms.address)) return false;
  const body = sms.body.replace(/\s+/g, ' ');
  if (isOtp(body) || isNonTransactionNotice(body)) return false;
  return MONEY_HINT.test(body);
}
