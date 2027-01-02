import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, LockOpen } from 'lucide-react';
import { useToast } from '../Toast';
import { ErrorBanner, FINOBIX_INPUT_CLASS, FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS, Skeleton } from '../ui';
import { ApiClientError } from '../../lib/api';
import { formatIstDate } from '../../lib/date';
import { formatBytes, mailApi, type ProtectedPdf } from '../../lib/mail';

function PdfRow({ pdf, onOpen }: { pdf: ProtectedPdf; onOpen: (id: string) => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [typing, setTyping] = useState(false);
  const [password, setPassword] = useState('');
  const fieldId = `pdf-password-${pdf.messageId}-${pdf.attachmentId}`;
  const unlock = useMutation({
    mutationFn: () => mailApi.unlockPdf(pdf, password),
    onSuccess: ({ opened }) => {
      setTyping(false);
      setPassword('');
      toast({ variant: 'success', title: opened > 1 ? `${opened} PDFs unlocked` : 'PDF unlocked', description: 'Finobix is reading it now. The password is saved for the next ones.' });
      void queryClient.invalidateQueries({ queryKey: ['mail'] });
    },
  });
  const Icon = pdf.locked ? Lock : LockOpen;

  return (
    <li className="space-y-2 p-4">
      <div className="flex items-start gap-3">
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${pdf.locked ? 'text-[var(--color-warning-text)]' : 'text-[var(--color-positive-text)]'}`} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold break-words text-[var(--color-ink-primary)]">{pdf.filename}</p>
          <button type="button" onClick={() => onOpen(pdf.messageId)} className="block max-w-full truncate text-left text-xs text-[var(--color-ink-primary)] underline underline-offset-2">
            {pdf.subject || 'Open mail'}
          </button>
          <p className="truncate text-xs text-[var(--color-ink-secondary)]">{formatIstDate(pdf.date)} · {pdf.fromEmail} · {formatBytes(pdf.size)}</p>
        </div>
        {!pdf.locked ? (
          <span className="shrink-0 text-xs font-semibold text-[var(--color-positive-text)]">Unlocked</span>
        ) : !typing ? (
          <button type="button" onClick={() => setTyping(true)} className={FINOBIX_SECONDARY_BTN_CLASS} aria-label={`Enter password for ${pdf.filename}`}>Unlock</button>
        ) : null}
      </div>
      {pdf.locked && pdf.passwordHint ? (
        <p className="rounded-[8px] bg-[var(--color-surface-subtle)] p-2.5 text-xs break-words text-[var(--color-ink-primary)]">
          <span className="font-semibold">From the mail:</span> {pdf.passwordHint}
        </p>
      ) : null}
      {pdf.locked && typing ? (
        <form
          className="space-y-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (password && !unlock.isPending) unlock.mutate();
          }}
        >
          <label htmlFor={fieldId} className="text-xs text-[var(--color-ink-secondary)]">PDF password</label>
          <div className="flex gap-2">
            {/* Shown as typed: PDF passwords are long, case-sensitive and easy to mistype. */}
            <input
              id={fieldId} type="text" autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={200}
              className={FINOBIX_INPUT_CLASS} value={password} onChange={(e) => setPassword(e.target.value)}
              aria-invalid={unlock.isError} aria-describedby={unlock.isError ? `${fieldId}-error` : undefined}
            />
            <button type="submit" disabled={!password || unlock.isPending} className={FINOBIX_PRIMARY_BTN_CLASS}>{unlock.isPending ? 'Opening…' : 'Open'}</button>
          </div>
          {unlock.isError ? (
            <p id={`${fieldId}-error`} role="alert" className="text-xs text-[var(--color-danger-text)]">
              {unlock.error instanceof ApiClientError ? unlock.error.detail : 'Could not open it. Please try again.'}
            </p>
          ) : null}
        </form>
      ) : null}
    </li>
  );
}

/** Every stored PDF that needs a password, next to the mail it came in. */
export function ProtectedPdfs({ onOpen }: { onOpen: (id: string) => void }) {
  const q = useQuery({
    queryKey: ['mail', 'protected-pdfs'],
    queryFn: () => mailApi.protectedPdfs(),
    refetchInterval: (query) => (query.state.data?.checking ? 10_000 : 60_000),
  });
  const items = q.data?.items ?? [];
  const locked = items.filter((i) => i.locked).length;

  return (
    <section className="min-w-0 space-y-3">
      <h2 className="text-lg font-semibold tracking-tight text-[var(--color-ink-primary)]">Password-protected PDFs</h2>
      {q.isError && !q.data ? (
        <ErrorBanner title="Could not load PDFs" message={q.error instanceof ApiClientError ? q.error.detail : 'Please try again.'} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <div className="finobix-card overflow-hidden">
          <p className="border-b border-[var(--color-border-faded)] p-4 text-xs text-[var(--color-ink-secondary)]">
            {items.length ? `${locked} locked · ${items.length - locked} unlocked. One password opens every PDF it fits.` : q.data.checking ? 'Looking for locked PDFs in your mail.' : 'No password-protected PDFs in your mail.'}
            {q.data.checking ? ` Checking ${q.data.checking.toLocaleString('en-IN')} more emails…` : ''}
          </p>
          {items.length ? (
            <ul className="max-h-[420px] divide-y divide-[var(--color-border-faded)] overflow-y-auto">
              {items.map((pdf) => <PdfRow key={`${pdf.messageId}:${pdf.attachmentId}`} pdf={pdf} onOpen={onOpen} />)}
            </ul>
          ) : null}
        </div>
      )}
    </section>
  );
}
