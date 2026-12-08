import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Download, FileText, Loader2, Lock, UploadCloud, X } from 'lucide-react';
import { requestBlob } from '../../lib/api';
import { BAND_LABELS, downloadFile, type ItrBand } from '../../lib/itr';
import { FINOBIX_INPUT_CLASS, FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS } from '../ui';
import { useToast } from '../Toast';
import { ApiClientError } from '../../lib/api';

export type Tone = 'neutral' | 'positive' | 'warning' | 'danger' | 'info';

const TONE_CLASS: Record<Tone, string> = {
  neutral: 'border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] text-[var(--color-ink-secondary)]',
  positive: 'border-[#42C251]/35 bg-[#42C251]/12 text-[var(--color-positive-text)]',
  warning: 'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]',
  danger: 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]',
  info: 'border-[#375390]/30 bg-[#375390]/10 text-[var(--color-accent-navy)]',
};

export function Pill({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[4px] border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] ${TONE_CLASS[tone]}`}
    >
      {children}
    </span>
  );
}

export const BAND_TONE: Record<ItrBand, Tone> = { high: 'positive', medium: 'info', low: 'warning', not_found: 'neutral' };

export function BandBadge({ band }: { band: ItrBand }) {
  return <Pill tone={BAND_TONE[band]}>{BAND_LABELS[band]}</Pill>;
}

export function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiClientError ? err.detail : fallback;
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">{children}</h2>
      {action}
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] px-3.5 py-3">
      <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">{label}</p>
      <p className="font-num mt-1 text-lg font-semibold text-[var(--color-ink-primary)]">{value}</p>
      {hint ? <p className="mt-0.5 text-[11px] text-[var(--color-ink-soft)]">{hint}</p> : null}
    </div>
  );
}

/** Downloads an authenticated file (bearer token, so a plain <a href> won't work). */
export function DownloadButton({
  path,
  filename,
  children,
  className = FINOBIX_SECONDARY_BTN_CLASS,
  disabled,
}: {
  path: string;
  filename: string;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={className}
      disabled={disabled || busy}
      onClick={async () => {
        setBusy(true);
        try {
          await downloadFile(path, filename);
        } catch (err) {
          toast({ title: 'Download failed', description: errorText(err, 'Could not download the file.'), variant: 'error' });
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
      {children}
    </button>
  );
}

const SAFE_INLINE = new Set(['application/pdf', 'text/plain', 'image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** Inline preview of an authenticated original (PDF, image or text). */
export function FilePreview({ path, mimeType, filename, className = 'h-[420px]' }: { path: string; mimeType?: string; filename: string; className?: string }) {
  const [state, setState] = useState<{ url: string; type: string } | { error: string } | null>(null);

  useEffect(() => {
    let revoked: string | null = null;
    let cancelled = false;
    setState(null);
    requestBlob(path)
      .then(({ blob }) => {
        if (cancelled) return;
        // Blob URLs share our origin, so only types that can't run script are rendered inline.
        const served = (blob.type.split(';')[0] ?? '').toLowerCase();
        const declared = (mimeType?.split(';')[0] ?? '').toLowerCase();
        const type = SAFE_INLINE.has(served) ? served : SAFE_INLINE.has(declared) ? declared : 'application/octet-stream';
        const url = URL.createObjectURL(new Blob([blob], { type }));
        revoked = url;
        setState({ url, type });
      })
      .catch((err) => {
        if (!cancelled) setState({ error: errorText(err, 'Original unavailable.') });
      });
    return () => {
      cancelled = true;
      if (revoked) URL.revokeObjectURL(revoked);
    };
  }, [path, mimeType]);

  const box = `flex w-full items-center justify-center overflow-hidden rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] ${className}`;
  if (!state) {
    return (
      <div className={box}>
        <Loader2 className="h-5 w-5 animate-spin text-[var(--color-ink-soft)]" />
      </div>
    );
  }
  if ('error' in state) {
    return (
      <div className={`${box} flex-col gap-2 text-xs text-[var(--color-ink-secondary)]`}>
        <FileText className="h-6 w-6" />
        {state.error}
      </div>
    );
  }
  if (state.type.startsWith('image/')) {
    return (
      <div className={box}>
        <img src={state.url} alt={filename} className="max-h-full max-w-full object-contain" />
      </div>
    );
  }
  if (state.type === 'application/pdf' || state.type === 'text/plain') {
    return <iframe title={filename} src={state.url} className={`w-full rounded-[10px] border border-[var(--color-border-faded)] bg-white ${className}`} />;
  }
  return (
    <div className={`${box} flex-col gap-2 text-xs text-[var(--color-ink-secondary)]`}>
      <FileText className="h-6 w-6" />
      <span>No preview for this file type.</span>
      <a href={state.url} download={filename} className="font-semibold text-[var(--color-ink-primary)] underline">
        Download {filename}
      </a>
    </div>
  );
}

export function Dropzone({
  accept,
  multiple,
  disabled,
  onFiles,
  title,
  hint,
  progress,
}: {
  accept: string;
  multiple?: boolean;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
  title: string;
  hint: string;
  progress?: number | null;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      role="button"
      tabIndex={0}
      aria-disabled={disabled}
      onClick={() => !disabled && inputRef.current?.click()}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (disabled) return;
        const files = Array.from(e.dataTransfer.files);
        if (files.length) onFiles(multiple ? files : files.slice(0, 1));
      }}
      className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-[14px] border-2 border-dashed px-6 py-8 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
        over ? 'border-[var(--color-border-focus)] bg-[#375390]/8' : 'border-[var(--color-border)] bg-[var(--color-surface-subtle)] hover:border-[var(--color-border-focus)]'
      } ${disabled ? 'pointer-events-none opacity-60' : ''}`}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) onFiles(files);
        }}
      />
      {progress !== null && progress !== undefined ? (
        <>
          <Loader2 className="h-6 w-6 animate-spin text-[var(--color-ink-secondary)]" />
          <p className="text-sm font-semibold text-[var(--color-ink-primary)]">Uploading… {progress}%</p>
          <div className="h-1.5 w-48 overflow-hidden rounded-full bg-[var(--color-surface-muted)]">
            <div className="h-full rounded-full bg-[#42C251] transition-[width]" style={{ width: `${progress}%` }} />
          </div>
        </>
      ) : (
        <>
          <UploadCloud className="h-7 w-7 text-[var(--color-ink-secondary)]" />
          <p className="text-sm font-semibold text-[var(--color-ink-primary)]">{title}</p>
          <p className="max-w-md text-xs text-[var(--color-ink-secondary)]">{hint}</p>
        </>
      )}
    </div>
  );
}

export function Drawer({ open, onClose, title, subtitle, children, footer, wide }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end bg-[#20294C]/35 backdrop-blur-xs" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        className={`flex h-full w-full flex-col border-l border-[var(--color-border)] bg-[var(--color-surface)] shadow-card ${wide ? 'max-w-5xl' : 'max-w-2xl'}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border-faded)] px-6 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-[var(--color-ink-primary)]">{title}</h2>
            {subtitle ? <div className="mt-1 text-xs text-[var(--color-ink-secondary)]">{subtitle}</div> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] p-2 text-[var(--color-ink-secondary)] shadow-subtle transition hover:text-[var(--color-ink-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer ? <div className="border-t border-[var(--color-border-faded)] px-6 py-3">{footer}</div> : null}
      </aside>
    </div>,
    document.body,
  );
}

export function UnlockForm({ onSubmit, pending, label = 'This PDF is password-protected.' }: {
  onSubmit: (password: string, remember: boolean) => void;
  pending: boolean;
  label?: string;
}) {
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  return (
    <form
      className="space-y-3 rounded-[12px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (password) onSubmit(password, remember);
      }}
    >
      <p className="flex items-center gap-2 text-sm font-semibold text-[var(--color-warning-text)]">
        <Lock className="h-4 w-4" /> {label}
      </p>
      <input
        type="password"
        autoComplete="off"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder="PDF password"
        maxLength={128}
        className={FINOBIX_INPUT_CLASS}
      />
      <label className="flex items-center gap-2 text-xs text-[var(--color-ink-secondary)]">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        Remember this password (stored encrypted) for other PDFs
      </label>
      <button type="submit" disabled={!password || pending} className={FINOBIX_PRIMARY_BTN_CLASS}>
        {pending ? 'Unlocking…' : 'Unlock'}
      </button>
    </form>
  );
}

export function ConsentDialog({ open, notice, title, confirmLabel, pending, onConfirm, onCancel, children }: {
  open: boolean;
  notice: string;
  title: string;
  confirmLabel: string;
  pending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const [agreed, setAgreed] = useState(false);
  useEffect(() => {
    if (open) setAgreed(false);
  }, [open]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#20294C]/40 p-4 backdrop-blur-xs" onClick={() => !pending && onCancel()}>
      <div role="dialog" aria-modal="true" className="finobix-card-elevated w-full max-w-lg p-6" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-base font-semibold text-[var(--color-ink-primary)]">{title}</h3>
        <p className="mt-3 rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
          {notice}
        </p>
        {children ? <div className="mt-4">{children}</div> : null}
        <label className="mt-4 flex items-start gap-2 text-sm text-[var(--color-ink-primary)]">
          <input type="checkbox" className="mt-1" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          I agree to Finobix searching my connected Gmail and reading attachments for this request.
        </label>
        <div className="mt-6 flex justify-end gap-2.5">
          <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={pending} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={!agreed || pending} onClick={onConfirm}>
            {pending ? 'Starting…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function LoadMore({ hasMore, loading, onClick }: { hasMore: boolean; loading: boolean; onClick: () => void }) {
  if (!hasMore) return null;
  return (
    <div className="flex justify-center pt-3">
      <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={loading} onClick={onClick}>
        {loading ? 'Loading…' : 'Load more'}
      </button>
    </div>
  );
}
