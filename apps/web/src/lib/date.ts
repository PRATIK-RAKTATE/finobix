const IST_TZ = 'Asia/Kolkata';

const istDateTimeFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST_TZ,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

const istDateFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST_TZ,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

const istTimeFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST_TZ,
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

const istPartsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: IST_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatIstDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return istDateTimeFormatter.format(d);
}

export function formatIstDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return istDateFormatter.format(d);
}

export function formatIstTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return istTimeFormatter.format(d);
}

export function getIstParts(date: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  ymd: string;
  hm: string;
} {
  const parts = istPartsFormatter.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '00';
  const y = get('year');
  const m = get('month');
  const d = get('day');
  const rawHour = get('hour');
  const h = rawHour === '24' ? '00' : rawHour;
  const min = get('minute');
  return {
    year: Number.parseInt(y, 10),
    month: Number.parseInt(m, 10),
    day: Number.parseInt(d, 10),
    hour: Number.parseInt(h, 10),
    minute: Number.parseInt(min, 10),
    ymd: `${y}-${m}-${d}`,
    hm: `${h}:${min}`,
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const idx = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(idx / 12);
  const nextMonth = ((idx % 12) + 12) % 12 + 1;
  return { year: nextYear, month: nextMonth };
}

/**
 * Returns YYYY-MM-DD `from` (inclusive) and `to` (exclusive) for the current IST month.
 */
export function getCurrentMonthRange(): { from: string; to: string; label: string } {
  const { year, month } = getIstParts();
  const next = shiftMonth(year, month, 1);
  const label = new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TZ,
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${formatYmd(year, month, 1)}T12:00:00+05:30`));

  return {
    from: formatYmd(year, month, 1),
    to: formatYmd(next.year, next.month, 1),
    label,
  };
}

export function getLastMonthRange(): { from: string; to: string } {
  const { year, month } = getIstParts();
  const prev = shiftMonth(year, month, -1);
  return {
    from: formatYmd(prev.year, prev.month, 1),
    to: formatYmd(year, month, 1),
  };
}

export function getLast3MonthsRange(): { from: string; to: string } {
  const { year, month } = getIstParts();
  const start = shiftMonth(year, month, -2);
  const next = shiftMonth(year, month, 1);
  return {
    from: formatYmd(start.year, start.month, 1),
    to: formatYmd(next.year, next.month, 1),
  };
}

/**
 * Converts an inclusive end date YYYY-MM-DD to the server's exclusive `to` YYYY-MM-DD.
 */
export function nextDayYmd(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Builds an RFC 3339 timestamp in IST (+05:30) from date (YYYY-MM-DD) and time (HH:mm).
 */
export function istInputsToIso(dateYmd: string, timeHm: string): string {
  const safeTime = /^\d{2}:\d{2}$/.test(timeHm) ? timeHm : '00:00';
  return `${dateYmd}T${safeTime}:00+05:30`;
}

export function isoToIstInputs(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    const now = getIstParts();
    return { date: now.ymd, time: now.hm };
  }
  const parts = getIstParts(d);
  return { date: parts.ymd, time: parts.hm };
}

export function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 'unknown';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth}mo ago`;
  const diffYear = Math.floor(diffDay / 365);
  return `${diffYear}y ago`;
}

export function isStaleTimestamp(iso: string, thresholdDays = 7): boolean {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return false;
  return Date.now() - ts > thresholdDays * 24 * 60 * 60 * 1000;
}
