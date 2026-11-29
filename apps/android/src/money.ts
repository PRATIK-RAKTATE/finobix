/**
 * Rupee text ↔ integer paise without floating point math.
 * Accepts "1,234", "1234.5", "₹ 99.99". Returns null when the text isn't a
 * positive amount with at most 2 decimals.
 */
export function parseRupeesToPaise(input: string): number | null {
  const cleaned = input.replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  const m = /^(\d{1,10})(?:\.(\d{0,2}))?$/.exec(cleaned) ?? /^()\.(\d{1,2})$/.exec(cleaned);
  if (!m) return null;
  const rupees = m[1] ? parseInt(m[1], 10) : 0;
  const fraction = parseInt((m[2] ?? '').padEnd(2, '0'), 10);
  const paise = rupees * 100 + fraction;
  return Number.isSafeInteger(paise) && paise > 0 ? paise : null;
}

/** 123456 → "1234.56", 100 → "1" — for pre-filling an amount field. */
export function paiseToRupeeInput(paise: number): string {
  const rupees = Math.trunc(paise / 100);
  const fraction = paise % 100;
  return fraction === 0 ? String(rupees) : `${rupees}.${String(fraction).padStart(2, '0')}`;
}
