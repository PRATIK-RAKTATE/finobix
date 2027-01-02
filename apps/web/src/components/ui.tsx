import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Sparkles } from 'lucide-react';
import type { ApiTransactionSource } from '../lib/api';
import { getCategoryMeta, SOURCE_LABELS, useCategoryList } from '../lib/categories';

export const FINOBIX_INPUT_CLASS =
  'w-full h-[42px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm text-[var(--color-ink-primary)] placeholder:text-[var(--color-ink-soft)] transition-[border-color,box-shadow] focus:border-[var(--color-border-focus)] focus:ring-3 focus:ring-[#375390]/15 focus:outline-none';

export const FINOBIX_TEXTAREA_CLASS =
  'w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5 text-sm text-[var(--color-ink-primary)] placeholder:text-[var(--color-ink-soft)] transition-[border-color,box-shadow] focus:border-[var(--color-border-focus)] focus:ring-3 focus:ring-[#375390]/15 focus:outline-none';

export const FINOBIX_SELECT_CLASS =
  'finobix-select w-full h-[42px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] pl-3 text-sm font-medium text-[var(--color-ink-primary)] transition-[border-color,box-shadow] focus:border-[var(--color-border-focus)] focus:ring-3 focus:ring-[#375390]/15 focus:outline-none';

export const FINOBIX_PRIMARY_BTN_CLASS =
  'inline-flex h-[40px] items-center justify-center gap-2 rounded-[8px] bg-[#20294C] px-4 text-[12px] font-semibold uppercase tracking-[0.04em] text-white shadow-control transition hover:bg-[#0A2D67] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 dark:bg-white dark:text-[#20294C] dark:hover:bg-[#E6E7EE]';

export const FINOBIX_SECONDARY_BTN_CLASS =
  'inline-flex h-[38px] items-center justify-center gap-1.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 text-[12px] font-semibold uppercase tracking-[0.04em] text-[var(--color-ink-primary)] shadow-subtle transition hover:border-[var(--color-border-focus)] hover:bg-[var(--color-surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] disabled:pointer-events-none disabled:opacity-50';

export function PageHeader({
  title,
  subtitle,
  eyebrow,
  action,
}: {
  title: string;
  subtitle?: string;
  eyebrow?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow ? (
          <p className="finobix-on-dots mb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
            {eyebrow}
          </p>
        ) : null}
        <h1 className="finobix-on-dots break-words text-[22px] font-semibold tracking-tight text-[var(--color-ink-primary)] sm:text-[24px]">
          {title}
        </h1>
        {subtitle ? (
          <p className="finobix-on-dots mt-1 text-sm text-[var(--color-ink-secondary)]">{subtitle}</p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

export function SourceChip({ source }: { source: ApiTransactionSource }) {
  return (
    <span className="inline-flex items-center rounded-[4px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--color-ink-secondary)]">
      {SOURCE_LABELS[source] ?? source}
    </span>
  );
}

export function AiChip() {
  return (
    <span
      title="Categorized by AI"
      className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--color-ink-primary)]"
    >
      <Sparkles className="h-3 w-3 text-[#42C251]" aria-hidden="true" />
      AI
    </span>
  );
}

export function CategoryBadge({ categoryId }: { categoryId: string }) {
  useCategoryList(); // Names can arrive after the payments.
  const meta = getCategoryMeta(categoryId);
  return (
    <span className="inline-flex items-center gap-1.5 rounded-[4px] bg-[var(--color-canvas)] px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--color-ink-primary)]">
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: meta.color }} aria-hidden="true" />
      {meta.label}
    </span>
  );
}

export function StatusBadge({ status }: { status: 'confirmed' | 'needs_review' }) {
  if (status === 'needs_review') {
    return (
      <span className="inline-flex items-center rounded-[4px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--color-warning-text)]">
        Needs review
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-[4px] border border-[#42C251]/35 bg-[#42C251]/12 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--color-positive-text)]">
      Confirmed
    </span>
  );
}

export function ErrorBanner({
  title = 'Something went wrong',
  message,
  onRetry,
  retryLabel = 'Try again',
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div
      role="alert"
      className="finobix-tint-danger flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[var(--color-danger-border)] p-4 text-[var(--color-danger-text)]"
    >
      <div className="flex min-w-0 flex-1 basis-[200px] items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div>
          <p className="text-sm font-semibold">{title}</p>
          <p className="mt-0.5 break-words text-xs">{message}</p>
        </div>
      </div>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 rounded-[8px] border border-[var(--color-danger-border)] bg-[var(--color-surface)] h-[36px] px-3.5 text-xs font-semibold uppercase tracking-[0.04em] text-[var(--color-danger-text)] transition hover:bg-[var(--color-surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
        >
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-[16px] border border-dashed border-[var(--color-border)] bg-[var(--color-surface)] px-6 py-12 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] text-[var(--color-ink-secondary)]">
        {icon}
      </div>
      <h3 className="text-sm font-semibold text-[var(--color-ink-primary)]">{title}</h3>
      <p className="mt-1 max-w-md text-xs leading-relaxed text-[var(--color-ink-secondary)]">{description}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`finobix-skeleton rounded-[8px] ${className}`} />;
}

/** Says "Loading" once to screen readers; the grey shapes inside are hidden from them. */
export function Loading({ label = 'Loading', className = '', children }: { label?: string; className?: string; children: ReactNode }) {
  return (
    <div aria-busy="true" className={className}>
      <span role="status" className="sr-only">{label}</span>
      {children}
    </div>
  );
}

/** Rows of a list or table: two lines on the left, a value on the right. */
export function SkeletonRows({ rows = 6, card = true }: { rows?: number; card?: boolean }) {
  return (
    <Loading className={`divide-y divide-[var(--color-border-faded)] ${card ? 'finobix-card overflow-hidden' : ''}`}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-[61px] items-center justify-between gap-6 px-4">
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className={`h-3.5 max-w-full ${['w-56', 'w-44', 'w-64'][i % 3]}`} />
            <Skeleton className="h-2.5 w-28" />
          </div>
          <Skeleton className="h-4 w-20 shrink-0" />
        </div>
      ))}
    </Loading>
  );
}

/** Number tiles: label, number, hint. */
export function SkeletonTiles({ count, className }: { count: number; className: string }) {
  return (
    <Loading className={className}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="finobix-card p-4">
          <Skeleton className="h-3 w-24 max-w-full" />
          <Skeleton className="mt-3.5 h-6 w-20" />
          <Skeleton className="mt-3 h-2.5 w-28 max-w-full" />
        </div>
      ))}
    </Loading>
  );
}

/** A card with a heading and some lines. */
export function SkeletonCard({ lines = 3, className = '' }: { lines?: number; className?: string }) {
  return (
    <Loading className={`finobix-card space-y-3.5 p-5 ${className}`}>
      <Skeleton className="h-4 w-40" />
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={`h-3 ${['w-full', 'w-4/5', 'w-3/5'][i % 3]}`} />
      ))}
    </Loading>
  );
}

/** Shown in the layout while a page's file is still loading. */
export function PageSkeleton() {
  return (
    <div className="space-y-6">
      <div className="space-y-2.5">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-6 w-52" />
        <Skeleton className="h-3.5 w-72 max-w-full" />
      </div>
      <SkeletonRows />
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  destructive = false,
  isPending = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  destructive?: boolean;
  isPending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isPending) onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isPending, onCancel]);

  if (!open) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-[#20294C]/40 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!isPending) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        className="finobix-card-elevated w-full max-w-md p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="confirm-dialog-title" className="text-base font-semibold text-[var(--color-ink-primary)]">
          {title}
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-[var(--color-ink-secondary)]">{description}</p>
        <div className="mt-6 flex justify-end gap-2.5">
          <button
            type="button"
            disabled={isPending}
            onClick={onCancel}
            className={FINOBIX_SECONDARY_BTN_CLASS}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isPending}
            onClick={onConfirm}
            className={`inline-flex h-[38px] items-center justify-center rounded-[8px] px-4 text-[12px] font-semibold uppercase tracking-[0.04em] text-white transition focus-visible:outline-none focus-visible:ring-2 disabled:opacity-50 ${
              destructive
                ? 'bg-[#C72E35] hover:bg-[#a62228]'
                : 'bg-[#20294C] hover:bg-[#0A2D67] dark:bg-white dark:text-[#20294C]'
            }`}
          >
            {isPending ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
