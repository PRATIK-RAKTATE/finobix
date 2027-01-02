/** Merchant words in statement narrations, counterparties and mail senders, and whether two of them name the same merchant. */
const GATEWAYS = /\b(?:raz|razorpay|payu|ebz|cybs|ccavenue|billdesk|paytm|phonepe|gpay|pg|www|com|in|india|pvt|ltd|private|limited|emi|upi|pos|ecom|retail|acc|the|and|si|auto)\b/gi;
const CITIES = /\b(?:mumbai|delhi|new delhi|gurgaon|gurugram|bangalore|bengaluru|pune|nashik|hyderabad|chennai|kolkata|noida|ahmedabad|san francisco|singapore|dublin|london)\b/gi;

/** Company and short names that banks print, and the brand the shop's mail uses. */
const BRANDS: [RegExp, string][] = [
  [/\bbundl(?:\s+technologies)?\b/gi, 'swiggy'],
  [/\bani\s+technologies\b|\bola\s?(?:cabs|money)\b/gi, 'ola'],
  [/\bamzn(?:\s+mktp)?\b/gi, 'amazon'],
  [/\bone97(?:\s+communications)?\b/gi, 'paytm'],
];
/** Brands too short for the 4-letter rule. They must match as a whole word ("ola" is not in "cola"). */
const SHORT_BRANDS = new Set(['ola', 'jio']);

const withBrands = (text: string) => BRANDS.reduce((t, [name, brand]) => t.replace(name, ` ${brand} `), text);

/**
 * Merchant words exactly as the statement prints them. Saved as the key of the user's confirmed senders
 * (merchantKeyOf), so a change here forgets what they confirmed; use merchantTokens to compare names.
 */
export function merchantWords(narration: string): string[] {
  return wordsOf(narration, (text) => text);
}

/** Merchant words from a statement narration, without gateways, cities, numbers and tax noise, company names as brands. */
export function merchantTokens(narration: string): string[] {
  return [...new Set(wordsOf(narration, withBrands, SHORT_BRANDS))];
}

function wordsOf(narration: string, rename: (text: string) => string, short?: Set<string>): string[] {
  const named = narration
    .replace(/\(ref#?[^)]*\)/gi, ' ')
    .replace(/[*/_.,:#()-]+/g, ' ')
    .replace(GATEWAYS, ' ').replace(CITIES, ' ');
  return rename(named)
    .split(/\s+/)
    .map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter((w) => (w.length >= 4 || short?.has(w)) && !/^\d+$/.test(w) && !['igst', 'cgst', 'sgst', 'rate', 'transaction', 'payment', 'charges', 'charge', 'fee', 'marketing', 'misc', 'store', 'services', 'utilities', 'miscellaneous', 'auto', 'autopay', 'standing', 'instruction'].includes(w))
    .slice(0, 4);
}

/** Words of a sender that can name a merchant ("bsnl" in ebill@bsnl.co.in); generic mailbox words are left out. */
const GENERIC_SENDER = new Set(['noreply', 'reply', 'mail', 'mailer', 'info', 'alert', 'alerts', 'india', 'service', 'services', 'support', 'team', 'billing',
  'bill', 'ebill', 'order', 'orders', 'notification', 'notifications', 'account', 'accounts', 'update', 'updates', 'customer', 'care', 'online', 'invoice', 'receipts']);
function senderWords(text: string): string[] {
  return withBrands(text.toLowerCase().replace(/[^a-z0-9]+/g, ' ')).split(' ').filter((w) => (w.length >= 4 || SHORT_BRANDS.has(w)) && !GENERIC_SENDER.has(w));
}

/**
 * The merchant word of the row this mail's sender matches. Statements glue words together ("BSNLLANDLI" for BSNL
 * landline), so a sender word inside a row word counts as well as the other way round.
 */
export function merchantHit(tokens: string[], sender: string): string | undefined {
  const words = senderWords(sender);
  return tokens.find((t) => words.some((w) => (Math.min(w.length, t.length) < 4 ? w === t : w.includes(t) || t.includes(w))));
}
