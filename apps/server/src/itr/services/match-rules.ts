import {
  AUTO_MATCH_LEAD, AUTO_MATCH_SCORE, HIGH_CONFIDENCE, LOCKED_MATCH_STATUSES, MEDIUM_CONFIDENCE, SUGGEST_SCORE, TIE_MARGIN,
  type BankStatement, type ExpensePayment, type MatchReason, type MatchStatus, type StatementTxn,
} from '../statement.types.js';
import { formatPaise } from './money.js';

export const WEIGHTS = { amount: 0.45, date: 0.2, merchant: 0.3, payment: 0.05 } as const;
export const WINDOW = { before: -5, after: 45 } as const;
const REF_SCORE = 0.95;
const SUM_SCORE = 0.7;
export const MAX_TIEBREAKS = 20;

const DAY_MS = 86_400_000;
const REFUND_WINDOW_DAYS = 90;
const FX_FEE = /MARKUP|\bDCC\b|CROSS\s*CURRENCY|FOREX|FX\s*FEE|GST\s*ON/i;

// ---------------------------------------------------------------------------
// Merchant aliases (narration spelling → bill vendor / sender domain)
// ---------------------------------------------------------------------------

export const MERCHANT_ALIASES: { key: string; narration: RegExp; bill: RegExp }[] = [
  { key: 'aws', narration: /\bAWS\b|AMAZON\s*WEB\s*SERVICES|AMAZONAWS/i, bill: /\baws\b|amazon web services|amazonaws/i },
  { key: 'amazon', narration: /AMZN|AMAZON(?!\s*WEB)|AMZ\*|AMAZON\s*PAY/i, bill: /amazon(?!\s*web|aws)|amzn/i },
  { key: 'google', narration: /GOOGLE|\bGOOG\b|G\.CO|YOUTUBE/i, bill: /google|youtube/i },
  { key: 'microsoft', narration: /MICROSOFT|\bMSFT\b|AZURE|OFFICE\s*365|XBOX/i, bill: /microsoft|azure/i },
  { key: 'apple', narration: /APPLE\.COM|\bAPPLE\b|ITUNES/i, bill: /\bapple\b/i },
  { key: 'flipkart', narration: /FLIPKART|\bFKRT\b|EKART/i, bill: /flipkart/i },
  { key: 'swiggy', narration: /SWIGGY|BUNDL/i, bill: /swiggy|bundl/i },
  { key: 'zomato', narration: /ZOMATO|BLINKIT/i, bill: /zomato|blinkit/i },
  { key: 'uber', narration: /\bUBER\b/i, bill: /\buber\b/i },
  { key: 'ola', narration: /\bOLA\b|OLACABS|ANI\s*TECHNOLOGIES/i, bill: /\bola\b|olacabs|ani technologies/i },
  { key: 'airtel', narration: /AIRTEL|BHARTI/i, bill: /airtel|bharti/i },
  { key: 'jio', narration: /\bJIO\b|RELIANCE\s*JIO/i, bill: /\bjio\b/i },
  { key: 'netflix', narration: /NETFLIX/i, bill: /netflix/i },
  { key: 'spotify', narration: /SPOTIFY/i, bill: /spotify/i },
  { key: 'github', narration: /GITHUB/i, bill: /github/i },
  { key: 'openai', narration: /OPENAI|CHATGPT/i, bill: /openai|chatgpt/i },
  { key: 'anthropic', narration: /ANTHROPIC|CLAUDE/i, bill: /anthropic|claude/i },
  { key: 'openrouter', narration: /OPENROUTER/i, bill: /openrouter/i },
  { key: 'digitalocean', narration: /DIGITALOCEAN|DIGITAL\s*OCEAN/i, bill: /digitalocean|digital ocean/i },
  { key: 'cloudflare', narration: /CLOUDFLARE/i, bill: /cloudflare/i },
  { key: 'irctc', narration: /IRCTC/i, bill: /irctc/i },
  { key: 'makemytrip', narration: /MAKEMYTRIP|\bMMT\b/i, bill: /makemytrip/i },
  { key: 'bookmyshow', narration: /BOOKMYSHOW|BIGTREE|\bBMS\b/i, bill: /bookmyshow|bigtree/i },
  { key: 'lic', narration: /\bLIC\b|LIFE\s*INSURANCE\s*CORP/i, bill: /\blic\b|licindia|life insurance corporation/i },
  { key: 'starhealth', narration: /STAR\s*HEALTH/i, bill: /star\s*health|starhealth/i },
  { key: 'hdfcergo', narration: /HDFC\s*ERGO/i, bill: /hdfc\s*ergo|hdfcergo/i },
  { key: 'icicilombard', narration: /ICICI\s*LOMBARD/i, bill: /icici\s*lombard|icicilombard/i },
  { key: 'zerodha', narration: /ZERODHA/i, bill: /zerodha/i },
  { key: 'groww', narration: /GROWW|NEXTBILLION/i, bill: /groww|nextbillion/i },
  { key: 'paytm', narration: /PAYTM|ONE97/i, bill: /paytm|one97/i },
  { key: 'phonepe', narration: /PHONEPE/i, bill: /phonepe/i },
];

// ---------------------------------------------------------------------------
// Pure types and helpers
// ---------------------------------------------------------------------------

export type MatchBill = {
  _id: string;
  date: string;               // effective invoice date (or email date)
  emailDate: string;
  amountPaise: number | null;
  amountMinor: number | null;
  currency: string;
  vendor: string;
  domain: string;
  invoiceNumber: string | null;
  paymentMethod: string | null;
  text: string;               // compacted extracted text preview, for reference look-ups
};

export type MatchTxn = Pick<StatementTxn,
  '_id' | 'statementId' | 'rowIndex' | 'date' | 'narration' | 'merchant' | 'ref' | 'upiVpa' | 'cardLast4'
  | 'direction' | 'kind' | 'grounded' | 'match'> & { amountPaise: number; originalMinor?: number; originalCurrency?: string };

export type ScoredPair = { score: number; reasons: MatchReason[] };

export type MatchDecision = {
  txnId: string;
  status: MatchStatus;
  expenseIds: string[];
  score?: number;
  reasons: MatchReason[];
  candidates: { expenseId: string; score: number; reasons?: MatchReason[] }[];
  method?: 'rules' | 'ai_tiebreak';
  /** Near-equal candidates for the AI tie-break (rules pick first). */
  tie?: { expenseId: string; score: number }[];
};

function compact(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(toIso) - Date.parse(fromIso)) / DAY_MS);
}

function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * DAY_MS).toISOString().slice(0, 10);
}

const STOPWORDS = new Set([
  'pvt', 'ltd', 'private', 'limited', 'india', 'inc', 'llc', 'llp', 'technologies', 'technology', 'tech', 'services', 'service',
  'payments', 'payment', 'the', 'com', 'www', 'upi', 'pos', 'bank', 'online', 'store', 'stores', 'retail', 'solutions', 'corp',
  'corporation', 'company', 'international', 'billing', 'noreply', 'reply', 'mail', 'email', 'support', 'team', 'invoice',
  'receipts', 'receipt', 'and', 'for', 'from', 'pbc',
]);

export function merchantTokens(value: string): string[] {
  return value.toLowerCase().split(/[^a-z0-9]+/).filter(token => token.length >= 3 && !STOPWORDS.has(token) && !/^\d+$/.test(token));
}

const TLD_PARTS = new Set(['com', 'in', 'co', 'net', 'org', 'io', 'ai', 'app', 'dev', 'gov', 'edu', 'club', 'me', 'us', 'uk', 'tech', 'cloud']);

/** "billing.anthropic.com" → "anthropic", "amazon.co.in" → "amazon". */
export function domainLabel(domain: string): string {
  const parts = domain.toLowerCase().split('.').filter(Boolean);
  while (parts.length > 1 && TLD_PARTS.has(parts[parts.length - 1])) parts.pop();
  return parts[parts.length - 1] ?? '';
}

// ---------------------------------------------------------------------------
// Per-row / per-bill features, computed once (scoring is rows × bills)
// ---------------------------------------------------------------------------

type TxnFeatures = { day: number; haystack: string; refs: string[]; aliases: Set<string>; tokens: string[] };
type BillFeatures = { days: number[]; invoice: string; aliases: Set<string>; tokens: string[] };
const txnCache = new WeakMap<object, TxnFeatures>();
const billCache = new WeakMap<object, BillFeatures>();

function dayNumber(iso: string) {
  return Math.round(Date.parse(iso) / DAY_MS);
}

function txnFeatures(txn: Pick<MatchTxn, 'date' | 'narration' | 'ref' | 'merchant' | 'upiVpa'>): TxnFeatures {
  let features = txnCache.get(txn);
  if (!features) {
    const text = `${txn.merchant ?? ''} ${txn.narration} ${txn.upiVpa?.split('@')[0] ?? ''}`;
    features = {
      day: dayNumber(txn.date),
      haystack: compact(`${text} ${txn.ref ?? ''}`),
      refs: [...new Set([...(txn.ref ? [compact(txn.ref)] : []), ...(txn.narration.match(/\d{9,}/g) ?? [])])].filter(ref => ref.length >= 9 && /\d/.test(ref)),
      aliases: aliasKeys(text, 'narration'),
      tokens: merchantTokens(text),
    };
    txnCache.set(txn, features);
  }
  return features;
}

function billFeatures(bill: Pick<MatchBill, 'date' | 'emailDate' | 'invoiceNumber' | 'vendor' | 'domain'>): BillFeatures {
  let features = billCache.get(bill);
  if (!features) {
    const invoice = bill.invoiceNumber ? compact(bill.invoiceNumber) : '';
    features = {
      days: [...new Set([dayNumber(bill.date), dayNumber(bill.emailDate)])],
      invoice: invoice.length >= 6 && /\d/.test(invoice) ? invoice : '',
      aliases: aliasKeys(`${bill.vendor} ${bill.domain}`, 'bill'),
      tokens: [...new Set([...merchantTokens(bill.vendor), domainLabel(bill.domain)].filter(token => token.length >= 3 && !STOPWORDS.has(token)))],
    };
    billCache.set(bill, features);
  }
  return features;
}

// ---------------------------------------------------------------------------
// Signals
// ---------------------------------------------------------------------------

export function refMatch(txn: Pick<MatchTxn, 'date' | 'narration' | 'ref' | 'merchant' | 'upiVpa'>, bill: MatchBill): MatchReason | undefined {
  const t = txnFeatures(txn);
  const b = billFeatures(bill);
  if (b.invoice && t.haystack.includes(b.invoice)) {
    return { code: 'ref_in_narration', detail: `Invoice ${bill.invoiceNumber} appears in the narration`, positive: true };
  }
  const ref = t.refs.find(candidate => bill.text.includes(candidate));
  return ref ? { code: 'ref_in_narration', detail: `Reference ${ref} appears in the bill`, positive: true } : undefined;
}

export function amountSignal(txn: Pick<MatchTxn, 'amountPaise' | 'originalMinor' | 'originalCurrency'>, bill: Pick<MatchBill, 'amountPaise' | 'amountMinor' | 'currency'>): { score: number; reason?: MatchReason } {
  const fmt = formatPaise;
  if (bill.amountPaise !== null) {
    const diff = Math.abs(txn.amountPaise - bill.amountPaise);
    if (diff === 0) return { score: 1, reason: { code: 'amount_exact', detail: `Amount ₹${fmt(txn.amountPaise)} matches exactly`, positive: true } };
    if (diff <= Math.max(100, bill.amountPaise * 0.005)) {
      return { score: 0.8, reason: { code: 'amount_close', detail: `Amount differs by ₹${fmt(diff)}`, positive: true } };
    }
  }
  if (bill.currency !== 'INR') {
    if (txn.originalMinor !== undefined && txn.originalCurrency === bill.currency && bill.amountMinor !== null
      && txn.originalMinor === bill.amountMinor) {
      return { score: 1, reason: { code: 'amount_fx', detail: `${bill.currency} amount matches in minor units`, positive: true } };
    }

  }
  return { score: 0 };
}

/** Best offset (bill date − txn date) inside the window, using the invoice date or the email date. */
export function dateOffset(txnDate: string, bill: Pick<MatchBill, 'date' | 'emailDate' | 'invoiceNumber' | 'vendor' | 'domain'>): number | undefined {
  const day = dayNumber(txnDate);
  let best: number | undefined;
  for (const billDay of billFeatures(bill).days) {
    const offset = billDay - day;
    if (offset < WINDOW.before || offset > WINDOW.after) continue;
    if (best === undefined || Math.abs(offset) < Math.abs(best)) best = offset;
  }
  return best;
}

export function dateSignal(offset: number): { score: number; reason: MatchReason } {
  // Receipts issued after the payment are penalised less than bills dated before it.
  const score = offset <= 0 ? Math.max(0, 1 - Math.abs(offset) / 7) : Math.max(0, 1 - offset / 30);
  if (offset === 0) return { score, reason: { code: 'date_same', detail: 'Same day as the bill', positive: true } };
  const detail = `${Math.abs(offset)} day${Math.abs(offset) === 1 ? '' : 's'} ${offset > 0 ? 'before' : 'after'} the bill date`;
  return { score, reason: { code: score >= 0.5 ? 'date_near' : 'date_far', detail, positive: score >= 0.5 } };
}

export function aliasKeys(text: string, side: 'narration' | 'bill'): Set<string> {
  return new Set(MERCHANT_ALIASES.filter(alias => alias[side].test(text)).map(alias => alias.key));
}

export function merchantSignal(
  txn: Pick<MatchTxn, 'narration' | 'merchant' | 'upiVpa'> & Partial<Pick<MatchTxn, 'date' | 'ref'>>,
  bill: Pick<MatchBill, 'vendor' | 'domain'> & Partial<Pick<MatchBill, 'date' | 'emailDate' | 'invoiceNumber'>>
): { score: number; reason: MatchReason } {
  // Full rows/bills hit the feature cache; partial ones (tests, previews) are filled in.
  const t = txnFeatures(txn.date ? txn as MatchTxn : { date: '1970-01-01', ...txn });
  const b = billFeatures(bill.date && bill.emailDate ? bill as MatchBill : { date: '1970-01-01', emailDate: '1970-01-01', invoiceNumber: null, ...bill });
  const label = bill.vendor || bill.domain;
  if ([...t.aliases].some(key => b.aliases.has(key))) {
    return { score: 1, reason: { code: 'merchant_alias', detail: `Narration is a known spelling of ${label}`, positive: true } };
  }
  if (b.tokens.some(token => (token.length >= 4 || t.tokens.includes(token)) && t.haystack.includes(token))) {
    return { score: 1, reason: { code: 'merchant_match', detail: `Narration names ${label}`, positive: true } };
  }
  if (b.tokens.some(token => token.length >= 5 && t.haystack.includes(token.slice(0, 5)))) {
    return { score: 0.6, reason: { code: 'merchant_weak', detail: `Narration partly matches ${label}`, positive: true } };
  }
  return { score: 0, reason: { code: 'merchant_weak', detail: `Narration does not mention ${label || 'the vendor'}`, positive: false } };
}

export function paymentSignal(txn: Pick<MatchTxn, 'cardLast4' | 'upiVpa'>, bill: Pick<MatchBill, 'paymentMethod'>): { score: number; reason?: MatchReason } {
  const method = bill.paymentMethod?.toLowerCase() ?? '';
  if (!method) return { score: 0 };
  if ((txn.cardLast4 && method.includes(txn.cardLast4)) || (txn.upiVpa && method.includes(txn.upiVpa))) {
    return { score: 1, reason: { code: 'payment_method', detail: `Bill was paid with ${bill.paymentMethod}`, positive: true } };
  }
  if ((txn.cardLast4 && /card|visa|master|rupay|amex/.test(method)) || (txn.upiVpa && /upi/.test(method))) {
    return { score: 0.5, reason: { code: 'payment_method', detail: `Bill says it was paid by ${bill.paymentMethod}`, positive: true } };
  }
  return { score: 0 };
}

/** Score one (debit, bill) pair; undefined when the bill is outside the date window or no amount/reference ties them. */
export function scorePair(txn: MatchTxn, bill: MatchBill): ScoredPair | undefined {
  if (txn.direction !== 'debit') return undefined;
  const offset = dateOffset(txn.date, bill);
  if (offset === undefined) return undefined;
  const amount = amountSignal(txn, bill);
  const ref = refMatch(txn, bill);
  if (!ref && amount.score === 0) return undefined;
  const date = dateSignal(offset);
  const merchant = merchantSignal(txn, bill);
  const payment = paymentSignal(txn, bill);
  const base = WEIGHTS.amount * amount.score + WEIGHTS.date * date.score + WEIGHTS.merchant * merchant.score + WEIGHTS.payment * payment.score;
  const reasons = [ref, amount.reason, date.reason, merchant.reason, payment.reason].filter((reason): reason is MatchReason => !!reason);
  return { score: round3(ref && amount.score > 0 ? Math.max(REF_SCORE, base) : ref ? Math.max(SUGGEST_SCORE, base) : base), reasons };
}

// ---------------------------------------------------------------------------
// Assignment
// ---------------------------------------------------------------------------

export type MatchContext = {
  txns: MatchTxn[];
  bills: MatchBill[];
  /** Bills already held by transactions outside this pass (or confirmed ones inside it). */
  takenBillIds: Set<string>;
  /** Statements whose balance checks failed: their rows are never auto-matched. */
  unverifiedStatementIds: Set<string>;
};

function isFxFee(txn: MatchTxn) {
  return txn.direction === 'debit' && txn.kind === 'fee' && FX_FEE.test(txn.narration);
}

function subsetsSummingTo(bills: MatchBill[], target: number): MatchBill[] | undefined {
  const pool = bills.slice(0, 12);
  for (let size = 2; size <= 3; size++) {
    const pick = (start: number, chosen: MatchBill[]): MatchBill[] | undefined => {
      if (chosen.length === size) {
        const sum = chosen.reduce((total, bill) => total + (bill.amountPaise ?? 0), 0);
        const dates = chosen.map(bill => bill.date).sort();
        return Math.abs(sum - target) <= 100 && daysBetween(dates[0], dates[dates.length - 1]) <= 7 ? chosen : undefined;
      }
      for (let i = start; i < pool.length; i++) {
        const found = pick(i + 1, [...chosen, pool[i]]);
        if (found) return found;
      }
      return undefined;
    };
    const found = pick(0, []);
    if (found) return found;
  }
  return undefined;
}

/**
 * Greedy one-to-one assignment (highest score first). Locked transactions (confirmed / rejected / ignored) are left alone
 * and their bills stay taken; rejected pairs are never proposed again. Returns a decision for every unlocked transaction.
 */
export function assignMatches(ctx: MatchContext): MatchDecision[] {
  const taken = new Set(ctx.takenBillIds);
  const open: MatchTxn[] = [];
  for (const txn of ctx.txns) {
    if (LOCKED_MATCH_STATUSES.includes(txn.match.status)) {
      if (txn.direction === 'debit' && txn.match.status === 'confirmed') txn.match.expenseIds.forEach(id => taken.add(id));
    } else open.push(txn);
  }
  const free = ctx.bills.filter(bill => !taken.has(bill._id));

  const byDay = new Map<number, MatchBill[]>();
  for (const bill of free) for (const day of billFeatures(bill).days) {
    const group = byDay.get(day) ?? [];
    group.push(bill);
    byDay.set(day, group);
  }
  function near(date: string) {
    const day = dayNumber(date);
    const found = new Set<MatchBill>();
    for (let offset = WINDOW.before; offset <= WINDOW.after; offset++) {
      for (const bill of byDay.get(day + offset) ?? []) found.add(bill);
    }
    return [...found];
  }

  const scored = new Map<string, { bill: MatchBill; pair: ScoredPair }[]>();
  for (const txn of open) {
    if (txn.direction !== 'debit' || isFxFee(txn)) continue;
    const rejected = new Set(txn.match.rejectedExpenseIds);
    const list = near(txn.date)
      .filter(bill => !rejected.has(bill._id))
      .map(bill => ({ bill, pair: scorePair(txn, bill) }))
      .filter((entry): entry is { bill: MatchBill; pair: ScoredPair } => !!entry.pair && entry.pair.score > 0)
      .sort((a, b) => b.pair.score - a.pair.score || a.bill._id.localeCompare(b.bill._id));
    scored.set(txn._id, list);
  }

  const openById = new Map(open.map(txn => [txn._id, txn]));
  const mayAutoMatch = (txn: MatchTxn) => txn.grounded && !ctx.unverifiedStatementIds.has(txn.statementId);
  const pairs = [...scored.entries()]
    .flatMap(([txnId, list]) => list.filter(entry => entry.pair.score >=
      (openById.get(txnId)!.statementId === 'finance' ? SUGGEST_SCORE : MEDIUM_CONFIDENCE)).map(entry => ({ txnId, ...entry })))
    .sort((a, b) => Number(mayAutoMatch(openById.get(b.txnId)!)) - Number(mayAutoMatch(openById.get(a.txnId)!)) || b.pair.score - a.pair.score || a.txnId.localeCompare(b.txnId) || a.bill._id.localeCompare(b.bill._id));
  const bestForBill = new Map<string, { txnId: string; score: number }[]>();
  for (const pair of pairs) {
    const list = bestForBill.get(pair.bill._id) ?? [];
    list.push({ txnId: pair.txnId, score: pair.pair.score });
    bestForBill.set(pair.bill._id, list);
  }

  const decisions = new Map<string, MatchDecision>();
  const used = new Set<string>();
  const candidatesOf = (txnId: string) => (scored.get(txnId) ?? []).slice(0, 5).map(entry => ({ expenseId: entry.bill._id, score: entry.pair.score, reasons: entry.pair.reasons }));

  for (const pair of pairs) {
    if (decisions.has(pair.txnId) || used.has(pair.bill._id)) continue;
    const txn = openById.get(pair.txnId)!;
    const verified = mayAutoMatch(txn);
    if (verified) used.add(pair.bill._id);
    const others = (scored.get(pair.txnId) ?? []).filter(entry => entry.bill._id !== pair.bill._id);
    const rivalTxn = (bestForBill.get(pair.bill._id) ?? []).find(entry => entry.txnId !== pair.txnId && mayAutoMatch(openById.get(entry.txnId)!))?.score ?? 0;
    const runnerUp = Math.max(others[0]?.pair.score ?? 0, rivalTxn);
    const lead = pair.pair.score - runnerUp;
    const threshold = txn.statementId === 'finance' ? AUTO_MATCH_SCORE : HIGH_CONFIDENCE;
    const requiredLead = txn.statementId === 'finance' ? AUTO_MATCH_LEAD : TIE_MARGIN;
    const reasons = [...pair.pair.reasons];
    if (!verified && pair.pair.score >= threshold) {
      reasons.push({ code: 'statement_unverified', detail: 'Review the statement checks or payment conflict before confirming', positive: false });
    }
    const auto = pair.pair.score >= threshold && lead >= requiredLead && verified;
    const decision: MatchDecision = {
      txnId: pair.txnId,
      status: auto ? 'auto_matched' : 'suggested',
      expenseIds: [pair.bill._id],
      score: pair.pair.score,
      reasons,
      candidates: candidatesOf(pair.txnId),
      method: 'rules',
    };
    if (lead < TIE_MARGIN) {
      decision.tie = (scored.get(pair.txnId) ?? [])
        .filter(entry => pair.pair.score - entry.pair.score < TIE_MARGIN)
        .slice(0, 3)
        .map(entry => ({ expenseId: entry.bill._id, score: entry.pair.score }));
    }
    decisions.set(pair.txnId, decision);
  }

  // One payment covering 2–3 bills from the same vendor.
  for (const txn of open) {
    if (decisions.has(txn._id) || txn.direction !== 'debit' || isFxFee(txn)) continue;
    const rejected = new Set(txn.match.rejectedExpenseIds);
    const pool = near(txn.date)
      .filter(bill => !used.has(bill._id) && !rejected.has(bill._id) && bill.amountPaise !== null && bill.amountPaise < txn.amountPaise)
      .filter(bill => dateOffset(txn.date, bill) !== undefined && merchantSignal(txn, bill).score >= 0.6)
      .sort((a, b) => Math.abs(daysBetween(txn.date, a.date)) - Math.abs(daysBetween(txn.date, b.date)));
    const subset = pool.length >= 2 ? subsetsSummingTo(pool, txn.amountPaise) : undefined;
    if (!subset) continue;
    if (mayAutoMatch(txn)) subset.forEach(bill => used.add(bill._id));
    decisions.set(txn._id, {
      txnId: txn._id,
      status: 'suggested',
      expenseIds: subset.map(bill => bill._id),
      score: SUM_SCORE,
      reasons: [
        { code: 'amount_sum', detail: `Pays ${subset.length} bills that add up to ₹${formatPaise(txn.amountPaise)}`, positive: true },
        merchantSignal(txn, subset[0]).reason,
      ],
      candidates: candidatesOf(txn._id),
      method: 'rules',
    });
  }

  const byStatementRow = new Map(ctx.txns.map(txn => [`${txn.statementId}:${txn.rowIndex}`, txn]));
  const billById = new Map(ctx.bills.map(bill => [bill._id, bill]));
  const currentOf = (txn: MatchTxn) => decisions.get(txn._id) ?? (LOCKED_MATCH_STATUSES.includes(txn.match.status) ? { status: txn.match.status, expenseIds: txn.match.expenseIds } : undefined);

  for (const txn of open) {
    if (decisions.has(txn._id)) continue;

    // Forex markup / GST-on-markup rows belong to the foreign purchase printed just before them.
    if (isFxFee(txn)) {
      for (let back = 1; back <= 3; back++) {
        const parent = byStatementRow.get(`${txn.statementId}:${txn.rowIndex - back}`);
        const current = parent && currentOf(parent);
        if (!parent || parent.direction !== 'debit' || !current?.expenseIds.length) continue;
        const foreign = !!parent.originalCurrency || current.expenseIds.some(id => (billById.get(id)?.currency ?? 'INR') !== 'INR');
        if (!foreign) continue;
        const parentFirm = current.status === 'auto_matched' || current.status === 'confirmed';
        decisions.set(txn._id, {
          txnId: txn._id,
          status: parentFirm && mayAutoMatch(txn) ? 'auto_matched' : 'suggested',
          ...(parentFirm ? { score: HIGH_CONFIDENCE } : {}),
          expenseIds: [...current.expenseIds],
          reasons: [{ code: 'fx_fee_of', detail: `Forex fee for the ${parent.date} purchase of ₹${formatPaise(parent.amountPaise)}`, positive: true }],
          candidates: [],
          method: 'rules',
        });
        break;
      }
    }

    // Refunds: a credit that reverses an earlier debit at the same merchant.
    if (!decisions.has(txn._id) && txn.direction === 'credit' && (txn.kind === 'refund' || txn.kind === 'other')) {
      const merchant = merchantTokens(`${txn.merchant ?? ''} ${txn.narration}`);
      const original = ctx.txns
        .filter(other => other.direction === 'debit' && Math.abs(other.amountPaise - txn.amountPaise) <= 100)
        .filter(other => { const days = daysBetween(other.date, txn.date); return days >= 0 && days <= REFUND_WINDOW_DAYS; })
        .filter(other => (txn.kind === 'refund' && other.statementId === txn.statementId && txn.statementId !== 'finance') || merchantTokens(`${other.merchant ?? ''} ${other.narration}`).some(token => token.length >= 4 && merchant.includes(token)))
        .sort((a, b) => b.date.localeCompare(a.date))[0];
      if (original) {
        const current = currentOf(original);
        const expenseIds = current && current.status !== 'rejected' && current.status !== 'ignored' ? [...current.expenseIds] : [];
        decisions.set(txn._id, {
          txnId: txn._id,
          status: expenseIds.length ? 'suggested' : 'unmatched',
          expenseIds,
          reasons: [{ code: 'refund_of', detail: `Refund of the ${original.date} payment of ₹${formatPaise(original.amountPaise)}`, positive: true }],
          candidates: [],
          method: 'rules',
        });
      }
    }

    if (!decisions.has(txn._id)) {
      decisions.set(txn._id, { txnId: txn._id, status: 'unmatched', expenseIds: [], reasons: [], candidates: candidatesOf(txn._id) });
    }
  }

  return open.map(txn => decisions.get(txn._id)!);
}

// ---------------------------------------------------------------------------
// Payments on bills
// ---------------------------------------------------------------------------

export function statementLabel(statement: Pick<BankStatement, 'institution' | 'accountMask' | 'kind' | 'filename'>): string {
  const kind = statement.kind === 'credit_card' ? 'Card' : statement.kind === 'upi' ? 'UPI' : statement.kind === 'wallet' ? 'Wallet' : '';
  const name = [statement.institution, statement.institution ? (statement.kind === 'credit_card' ? 'Card' : '') : kind].filter(Boolean).join(' ');
  return [name, statement.accountMask].filter(Boolean).join(' ') || statement.filename;
}

/** Payment summary for one bill from the transactions that reference it. */
export function paymentFor(txns: Pick<StatementTxn, '_id' | 'date' | 'direction' | 'match' | 'statementId'>[], labels: Map<string, string>): ExpensePayment {
  const firm = txns.filter(txn => txn.direction === 'debit' && (txn.match.status === 'auto_matched' || txn.match.status === 'confirmed'));
  const suggested = txns.filter(txn => txn.direction === 'debit' && txn.match.status === 'suggested');
  const chosen = firm.length ? firm : suggested;
  if (!chosen.length) return { status: 'none', txnIds: [] };
  const first = [...chosen].sort((a, b) => a.date.localeCompare(b.date))[0];
  const via = labels.get(first.statementId);
  return {
    status: firm.length ? 'found' : 'suggested',
    txnIds: chosen.map(txn => txn._id),
    paidOn: first.date,
    ...(via ? { via } : {}),
  };
}

