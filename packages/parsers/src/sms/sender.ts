import { INSTITUTIONS } from '@finobix/constants';

/**
 * Extracts the 6-ish character header from an Indian commercial SMS sender.
 * "VM-HDFCBK" -> "HDFCBK", "AX-ICICIT-S" -> "ICICIT", "HDFCBK" -> "HDFCBK".
 * Returns null for normal phone numbers, which are never bank senders.
 */
export function senderHeader(address: string): string | null {
  const cleaned = address.trim().toUpperCase();
  if (/^\+?\d[\d\s-]*$/.test(cleaned)) return null;
  const parts = cleaned.split('-').filter(Boolean);
  if (parts.length === 0) return null;
  // Drop a 2-letter operator prefix and a 1-letter TRAI suffix if present.
  let core = parts;
  if (core.length > 1 && core[0]!.length === 2) core = core.slice(1);
  if (core.length > 1 && core[core.length - 1]!.length === 1) core = core.slice(0, -1);
  return core.join('') || null;
}

/** Institution code for a sender address, or null if it is not a known bank. */
export function institutionForSender(address: string): string | null {
  const header = senderHeader(address);
  if (!header) return null;
  const match = INSTITUTIONS.find((inst) =>
    inst.senderHeaders.some((h) => header.startsWith(h) || header.includes(h)),
  );
  return match?.code ?? null;
}

/** Only configured bank sender IDs qualify for the historical cloud upload. */
export function isRecognizedBankSender(address: string): boolean {
  const header = /^(?:[A-Z]{2}-)?([A-Z0-9]+)(?:-[ST])?$/.exec(address.trim().toUpperCase())?.[1];
  return !!header && INSTITUTIONS.some(inst => inst.senderHeaders.includes(header));
}

/** True if the sender is an alphanumeric business header (not a person). */
export function isBusinessSender(address: string): boolean {
  return senderHeader(address) !== null;
}

/**
 * TRAI header suffix: -P promotional, -G government, -S service, -T transactional.
 * Promotional and government senders never carry account transactions.
 */
export function isPromotionalSender(address: string): boolean {
  return /-[PG]$/i.test(address.trim());
}

/** A plain mobile number such as "+919512345678" or "9512345678" (not a business header). */
export function isPhoneNumberSender(address: string): boolean {
  return /^\+?\d[\d\s-]*$/.test(address.trim());
}

/** Bank named in the message text, e.g. "-Bank of Maharashtra" → "BOM". Longest name wins. */
export function institutionFromText(body: string): string | null {
  const text = body.toLowerCase();
  const match = [...INSTITUTIONS]
    .sort((a, b) => b.name.length - a.name.length)
    .find((inst) => text.includes(inst.name.toLowerCase()));
  return match?.code ?? null;
}

/**
 * Some banks occasionally send alerts from a plain mobile number. Such a message
 * is treated as a bank alert only when it has all of: a masked account number,
 * "debited"/"credited", a rupee amount, and a known bank's name. Anything else
 * from a phone number is a personal message and is never read.
 *
 * Mirrored in modules/sms-reader (Kotlin) so personal chats never reach JavaScript.
 */
export function looksLikeBankAlertFromPhone(body: string): boolean {
  return (
    /\b(?:a\/c|acct|account)\s*(?:no\.?)?\s*[x*]+\s*\d{3,6}\b/i.test(body) &&
    /\b(?:debited|credited)\b/i.test(body) &&
    /(?:rs\.?|inr|₹)\s*[\d,]+/i.test(body) &&
    institutionFromText(body) !== null
  );
}
