const inr = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});

export function formatINR(paise: number): string {
  return inr.format(paise / 100);
}

const SYMBOLS: Record<string, string> = { USD: '$', EUR: '€', GBP: '£', JPY: '¥' };

/** "$6.45", "AED 20.00". Never converted to rupees. */
export function formatForeign(f: { currency: string; amountMinor: number; decimals: number }): string {
  const digits = String(f.amountMinor).padStart(f.decimals + 1, '0');
  const whole = f.decimals ? digits.slice(0, -f.decimals) : digits;
  const text = whole.replace(/\B(?=(\d{3})+$)/g, ',') + (f.decimals ? `.${digits.slice(-f.decimals)}` : '');
  const symbol = SYMBOLS[f.currency];
  return symbol ? `${symbol}${text}` : `${f.currency} ${text}`;
}

/** Rupees, or the original currency while a foreign payment has no rupee amount. */
export function formatTxAmount(tx: { amountPaise: number; foreignAmount?: { currency: string; amountMinor: number; decimals: number } | null }): string {
  return tx.foreignAmount && tx.amountPaise === 0 ? formatForeign(tx.foreignAmount) : formatINR(tx.amountPaise);
}

const dayFormat = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' });
const timeFormat = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });

/** "Today, 4:05 pm", "Yesterday, 9:10 am", "12 Nov, 6:30 pm". */
export function formatWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const time = timeFormat.format(d);
  if (d.getTime() >= startOfToday) return `Today, ${time}`;
  if (d.getTime() >= startOfToday - 86_400_000) return `Yesterday, ${time}`;
  return `${dayFormat.format(d)}, ${time}`;
}

export function maskAccount(last4: string | null): string {
  return last4 ? `•• ${last4}` : '';
}

const fullFormat = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/** "12 Nov 2026, 6:30 pm". */
export function formatDateTime(iso: string): string {
  return fullFormat.format(new Date(iso));
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Local calendar date "YYYY-MM-DD" for a date input. */
export function toDateInput(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Parses a "YYYY-MM-DD" input as a local date, keeping the time of day from
 * `timeFrom` (default: now). Returns null for invalid or future dates.
 */
export function fromDateInput(text: string, timeFrom: Date = new Date()): Date | null {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d, timeFrom.getHours(), timeFrom.getMinutes(), timeFrom.getSeconds());
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  if (date.getTime() > Date.now()) {
    // A past time-of-day carried onto today may still be fine; only reject future days.
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    if (date.getTime() > endOfToday.getTime()) return null;
    return new Date(Math.min(date.getTime(), Date.now()));
  }
  return date;
}

export type Period = 'all' | 'thisMonth' | 'lastMonth' | 'last3Months';

export const PERIOD_LABELS: Record<Period, string> = {
  all: 'All time',
  thisMonth: 'This month',
  lastMonth: 'Last month',
  last3Months: 'Last 3 months',
};

/** [from, to) as ISO strings for a period, in local time. */
export function periodRange(p: Period, now = new Date()): { from?: string; to?: string } {
  const month = (offset: number) => new Date(now.getFullYear(), now.getMonth() + offset, 1).toISOString();
  switch (p) {
    case 'thisMonth':
      return { from: month(0), to: month(1) };
    case 'lastMonth':
      return { from: month(-1), to: month(0) };
    case 'last3Months':
      return { from: month(-2), to: month(1) };
    default:
      return {};
  }
}
