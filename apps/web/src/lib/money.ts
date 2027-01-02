const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const inrCompactFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

/**
 * Formats integer paise to INR string, e.g. 12345678 -> "₹1,23,456.78".
 * Division by 100 happens only at display time.
 */
export function formatPaise(paise: number, options?: { compact?: boolean }): string {
  // Compact drops ".00", never one digit of the paise.
  const formatter = options?.compact && paise % 100 === 0 ? inrCompactFormatter : inrFormatter;
  return formatter.format(paise / 100);
}

export function formatSignedPaise(paise: number, direction: 'debit' | 'credit'): string {
  const prefix = direction === 'debit' ? '-' : '+';
  return `${prefix}${formatPaise(Math.abs(paise))}`;
}

/**
 * Converts integer paise to an editable decimal string (no float arithmetic).
 */
export function paiseToRupeeInput(paise: number): string {
  const whole = Math.trunc(paise / 100);
  const frac = Math.abs(paise % 100);
  return `${whole}.${String(frac).padStart(2, '0')}`;
}

export type ParseRupeeResult =
  | { ok: true; paise: number }
  | { ok: false; error: string };

/**
 * Parses a user-typed rupee string (e.g. "1,234.5" or "500") into integer paise
 * using string splitting so floating-point precision errors never occur.
 */
export function parseRupeesToPaise(raw: string): ParseRupeeResult {
  const cleaned = raw.replace(/[₹,\s]/g, '').trim();
  if (!cleaned) {
    return { ok: false, error: 'Enter an amount.' };
  }
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) {
    return { ok: false, error: 'Enter a valid amount with up to 2 decimal places.' };
  }

  const [wholePart = '0', fracPart = ''] = cleaned.split('.');
  const paddedFrac = fracPart.padEnd(2, '0');
  const wholePaise = Number.parseInt(wholePart, 10) * 100;
  const fracPaise = Number.parseInt(paddedFrac, 10);
  const paise = wholePaise + fracPaise;

  if (!Number.isSafeInteger(paise) || paise <= 0) {
    return { ok: false, error: 'Amount must be greater than ₹0.00.' };
  }
  if (paise > 1e12) {
    return { ok: false, error: 'Amount cannot exceed ₹1,000 crore.' };
  }
  return { ok: true, paise };
}

type Money = { amountPaise: number; foreignAmount?: { currency: string; amountMinor: number; decimals: number } | null };

export function formatForeign({ currency, amountMinor, decimals }: NonNullable<Money['foreignAmount']>): string {
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency, minimumFractionDigits: decimals }).format(amountMinor / 10 ** decimals);
  } catch {
    return `${currency} ${(amountMinor / 10 ** decimals).toFixed(decimals)}`;
  }
}

/** Rupees, or the original currency while a foreign payment has no rupee amount. */
export function formatTxAmount(tx: Money): string {
  return tx.foreignAmount && tx.amountPaise === 0 ? formatForeign(tx.foreignAmount) : formatPaise(tx.amountPaise);
}

export function formatSignedTxAmount(tx: Money & { direction: 'debit' | 'credit' }): string {
  return `${tx.direction === 'debit' ? '-' : '+'}${formatTxAmount(tx)}`;
}
