import { useEffect, useRef, useState } from 'react';
import { FileText, Loader2, Search, X } from 'lucide-react';
import type { ApiTransaction } from '../lib/api';
import { formatSignedTxAmount } from '../lib/money';
import type { SearchMarks } from '../lib/search';
import { FINOBIX_INPUT_CLASS } from './ui';

/** Search field with a clear button, and examples to tap while it is focused and empty. */
export function SearchBox({
  value,
  onChange,
  label,
  placeholder,
  maxLength,
  busy = false,
  examples = [],
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
  /** The longest text the server accepts. */
  maxLength: number;
  busy?: boolean;
  examples?: readonly string[];
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const closing = useRef(0);
  useEffect(() => () => window.clearTimeout(closing.current), []);
  const showExamples = focused && !value && examples.length > 0;
  return (
    <div
      className="relative"
      onFocus={() => {
        window.clearTimeout(closing.current);
        setFocused(true);
      }}
      // A moment later: on small screens the examples push the page down, and a tap below must land before it moves back.
      onBlur={() => {
        closing.current = window.setTimeout(() => setFocused(false), 250);
      }}
    >
      <div className="relative">
      <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--color-ink-soft)]" aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        enterKeyHint="search"
        autoComplete="off"
        aria-label={label}
                value={value}
        maxLength={maxLength}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`${FINOBIX_INPUT_CLASS} finobix-search`}
      />
      {busy ? (
        <Loader2 className="pointer-events-none absolute top-1/2 right-12 h-4 w-4 -translate-y-1/2 animate-spin text-[var(--color-ink-soft)]" aria-hidden="true" />
      ) : null}
      {value ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            onChange('');
            inputRef.current?.focus();
          }}
          className="absolute top-1/2 right-1 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-[6px] text-[var(--color-ink-secondary)] transition hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-ink-primary)]"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
      </div>
      {showExamples ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 lg:absolute lg:inset-y-0 lg:right-1.5 lg:mt-0">
          <span className="text-xs text-[var(--color-ink-secondary)]">Try</span>
          {examples.map((example) => (
            <button
              key={example}
              type="button"
              // Keeps the focus in the field, so the examples do not close before the tap counts.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange(example);
                inputRef.current?.focus();
              }}
              aria-label={`Search for ${example}`}
              className="font-num h-[32px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3 text-xs font-semibold text-[var(--color-ink-primary)] transition hover:border-[var(--color-border-focus)]"
            >
              {example}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text with the searched words marked. Made of text nodes only, never of HTML. */
export function Highlight({ text, marks }: { text: string; marks: SearchMarks | null }) {
  if (!marks?.words.length) return text;
  const pattern = [...marks.words].sort((a, b) => b.length - a.length).map(escapeRegex).join('|');
  // With one group, split() puts the matches at the odd places.
  return text.split(new RegExp(`(${pattern})`, 'gi')).map((part, i) => (i % 2 ? <mark key={i} className="finobix-mark">{part}</mark> : part));
}

export function isExactAmount(tx: ApiTransaction, marks: SearchMarks | null): boolean {
  return Boolean(marks?.amounts.some((a) => tx.amountPaise === a.paise || tx.foreignAmount?.amountMinor === a.paise));
}

/** The amount: fully marked when it is the one searched for, else the first digits that are the same. */
export function HighlightAmount({ tx, marks }: { tx: ApiTransaction; marks: SearchMarks | null }) {
  const text = formatSignedTxAmount(tx);
  if (!marks?.amounts.length) return text;
  if (isExactAmount(tx, marks)) return <mark className="finobix-mark finobix-mark-exact">{text}</mark>;
  const start = text.search(/\d/);
  for (const { digits } of marks.amounts) {
    const same = start < 0 ? null : new RegExp(`^${digits.split('').join(',?')}`).exec(text.slice(start));
    if (same) {
      const end = start + same[0].length;
      return <>{text.slice(0, start)}<mark className="finobix-mark">{text.slice(start, end)}</mark>{text.slice(end)}</>;
    }
  }
  return text;
}

export function FoundInPdf() {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--color-ink-primary)]">
      <FileText className="h-3 w-3" aria-hidden="true" />
      Found in PDF
    </span>
  );
}
