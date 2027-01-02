import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Paperclip } from 'lucide-react';
import { useToast } from '../Toast';
import { ErrorBanner, Skeleton } from '../ui';
import { formatBytes, mailApi, type MailMessageDetail } from '../../lib/mail';

const NOT_STORED_TEXT = {
  too_large: 'Too large to keep',
  gone: 'No longer in Gmail',
  failed: 'Not copied yet, trying again',
} as const;

/** A stored email's attachments and body, as text or as the original HTML. */
export function MailContent({ mail, original = false }: { mail: MailMessageDetail; original?: boolean }) {
  const { toast } = useToast();
  const [showHtml, setShowHtml] = useState(original && mail.hasHtml);
  const html = useQuery({ queryKey: ['mail', 'html', mail.id], queryFn: () => mailApi.html(mail.id), enabled: showHtml });

  return (
    <>
      {mail.attachments.length ? (
        <section className="space-y-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">Attachments</h3>
          <ul className="space-y-1.5">
            {mail.attachments.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--color-border-faded)] px-3 py-2 text-xs">
                <span className="inline-flex min-w-0 items-center gap-2">
                  <Paperclip className="h-3.5 w-3.5 shrink-0 text-[var(--color-ink-secondary)]" aria-hidden="true" />
                  <span className="truncate text-[var(--color-ink-primary)]">{a.filename}</span>
                  <span className="text-[var(--color-ink-secondary)]">{formatBytes(a.size)}</span>
                </span>
                {a.status === 'stored' ? (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-semibold text-[var(--color-ink-primary)] hover:underline"
                    onClick={() => void mailApi.downloadAttachment(mail.id, a).catch(() => toast({ title: 'Download failed', variant: 'error' }))}
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" /> Download
                  </button>
                ) : (
                  <span className="shrink-0 text-right text-[var(--color-warning-text)]">{NOT_STORED_TEXT[a.status]}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
            {showHtml ? 'Original (HTML)' : 'Text'} · {formatBytes(mail.textBytes + mail.htmlBytes)}{mail.bodyInR2 ? ' · in R2' : ''}
          </h3>
          {mail.hasHtml ? (
            <button type="button" className="text-xs font-semibold text-[var(--color-ink-primary)] hover:underline" onClick={() => setShowHtml((v) => !v)}>
              {showHtml ? 'Show text' : 'Show original'}
            </button>
          ) : null}
        </div>
        {showHtml ? (
          html.isError ? (
            <ErrorBanner message="Could not load the original email." onRetry={() => void html.refetch()} />
          ) : html.isLoading ? (
            <Skeleton className="h-64" />
          ) : (
            // Sanitized on the server; the sandbox blocks scripts, forms and navigation as well.
            <iframe title="Email" sandbox="" srcDoc={html.data ?? ''} className="h-[60vh] w-full rounded-[10px] border border-[var(--color-border-faded)] bg-white" />
          )
        ) : (
          <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3.5 text-[12px] leading-relaxed text-[var(--color-ink-primary)]">
            {mail.text || '(empty body)'}
          </pre>
        )}
      </section>
    </>
  );
}
