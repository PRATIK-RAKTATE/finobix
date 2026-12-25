/** Merchant words in statement narrations, counterparties and mail senders, and whether two of them name the same merchant. */
const GATEWAYS = /\b(?:raz|razorpay|payu|ebz|cybs|ccavenue|billdesk|paytm|phonepe|gpay|pg|www|com|in|india|pvt|ltd|private|limited|emi|upi|pos|ecom|retail|acc|the|and|si|auto)\b/gi;
const CITIES = /\b(?:mumbai|delhi|new delhi|gurgaon|gurugram|bangalore|bengaluru|pune|nashik|hyderabad|chennai|kolkata|noida|ahmedabad|san francisco|singapore|dublin|london)\b/gi;

/** Merchant words from a statement narration, without gateways, cities, numbers and tax noise. */
export function merchantTokens(narration: string): string[] {
  return narration
    .replace(/\(ref#?[^)]*\)/gi, ' ')
    .replace(/[*/_.,:#()-]+/g, ' ')
    .replace(GATEWAYS, ' ').replace(CITIES, ' ')
    .split(/\s+/)
    .map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter((w) => w.length >= 4 && !/^\d+$/.test(w) && !['igst', 'cgst', 'sgst', 'rate', 'transaction', 'payment', 'charges', 'charge', 'fee', 'marketing', 'misc', 'store', 'services', 'utilities', 'miscellaneous', 'auto', 'autopay', 'standing', 'instruction'].includes(w))
    .slice(0, 4);
}

/** Words of a sender that can name a merchant ("bsnl" in ebill@bsnl.co.in); generic mailbox words are left out. */
const GENERIC_SENDER = new Set(['noreply', 'reply', 'mail', 'mailer', 'info', 'alert', 'alerts', 'india', 'service', 'services', 'support', 'team', 'billing',
  'bill', 'ebill', 'order', 'orders', 'notification', 'notifications', 'account', 'accounts', 'update', 'updates', 'customer', 'care', 'online', 'invoice', 'receipts']);
function senderWords(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !GENERIC_SENDER.has(w));
}

/**
 * The merchant word of the row this mail's sender matches. Statements glue words together ("BSNLLANDLI" for BSNL
 * landline), so a sender word inside a row word counts as well as the other way round.
 */
export function merchantHit(tokens: string[], sender: string): string | undefined {
  const words = senderWords(sender);
  return tokens.find((t) => words.some((w) => w.includes(t) || t.includes(w)));
}
