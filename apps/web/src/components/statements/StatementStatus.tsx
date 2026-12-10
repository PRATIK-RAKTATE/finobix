import type { StatementExtraction } from '@finobix/contracts';
import { STATUS_LABELS } from '../../lib/statements';

const TONE: Record<StatementExtraction['status'], string> = {
  queued: 'border-[var(--color-border)] bg-[var(--color-surface-muted)] text-[var(--color-ink-secondary)]',
  reading: 'border-[var(--color-border)] bg-[var(--color-surface-muted)] text-[var(--color-ink-primary)]',
  verified: 'border-[#42C251]/35 bg-[#42C251]/12 text-[var(--color-positive-text)]',
  needs_review: 'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]',
  needs_password: 'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]',
  failed: 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]',
};

export function StatementStatus({ extraction }: { extraction: StatementExtraction }) {
  const { status, pagesRead, pagesTotal } = extraction;
  const label = status === 'reading' && pagesTotal ? `Reading ${pagesRead}/${pagesTotal} pages` : STATUS_LABELS[status];
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-[4px] border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] ${TONE[status]}`}>
      {label}
    </span>
  );
}

/** "HDFC · card ··1234 · 1 Oct – 31 Oct 2026 · 32 rows" */
export function statementSummary(e: StatementExtraction): string {
  const parts: string[] = [];
  if (e.institution) parts.push(e.institution);
  if (e.accountLast4) parts.push(`${e.kind === 'credit_card' ? 'card' : 'a/c'} ··${e.accountLast4}`);
  if (e.periodFrom && e.periodTo) parts.push(`${formatDay(e.periodFrom)} – ${formatDay(e.periodTo)}`);
  if (e.rowCount) parts.push(`${e.rowCount} transaction${e.rowCount === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

const dayFormat = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export function formatDay(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? isoDate : dayFormat.format(d);
}
