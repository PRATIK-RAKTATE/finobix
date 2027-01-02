import type { ReactNode } from 'react';
import { FINOBIX_INPUT_CLASS, FINOBIX_SELECT_CLASS, FINOBIX_TEXTAREA_CLASS } from '../../components/ui';

// 16px text on phones: iOS zooms the page when a smaller field gets focus.
export const INPUT_CLASS = `max-sm:text-base ${FINOBIX_INPUT_CLASS}`;
export const SELECT_CLASS = `max-sm:text-base ${FINOBIX_SELECT_CLASS}`;
export const TEXTAREA_CLASS = `max-sm:text-base ${FINOBIX_TEXTAREA_CLASS}`;
export const INVALID_CLASS = 'aria-invalid:border-[var(--color-danger-text)]';

export const LABEL_CLASS =
  'block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]';

interface ControlProps {
  id: string;
  'aria-invalid': true | undefined;
  'aria-describedby': string | undefined;
}

/** A labelled control whose hint and error are announced with it. */
export function Field({
  id,
  label,
  optional = false,
  hint,
  error,
  className = '',
  children,
}: {
  id: string;
  label: string;
  optional?: boolean;
  hint?: ReactNode;
  error?: string;
  className?: string;
  children: (props: ControlProps) => ReactNode;
}) {
  const describedBy = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ');
  return (
    <div className={`min-w-0 ${className}`}>
      <label className={LABEL_CLASS} htmlFor={id}>
        {label}
        {optional ? (
          <span className="font-normal normal-case tracking-normal text-[var(--color-ink-soft)]"> (optional)</span>
        ) : null}
      </label>
      <div className="mt-1.5">
        {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy || undefined })}
      </div>
      {error ? (
        <p id={`${id}-error`} className="mt-1.5 text-xs font-medium text-[var(--color-danger-text)]">
          {error}
        </p>
      ) : null}
      {hint ? (
        <div id={`${id}-hint`} className="mt-1.5 text-xs text-[var(--color-ink-secondary)]">
          {hint}
        </div>
      ) : null}
    </div>
  );
}

export function FormError({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="rounded-[10px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-4 py-3 text-sm text-[var(--color-danger-text)]"
    >
      {message}
    </div>
  );
}
