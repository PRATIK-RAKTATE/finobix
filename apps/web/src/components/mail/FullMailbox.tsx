import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Database,
  Download,
  FileSearch,
  HardDrive,
  Inbox,
  Mail,
  Paperclip,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useToast } from '../Toast';
import {
  CategoryBadge,
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  FINOBIX_INPUT_CLASS,
  FINOBIX_PRIMARY_BTN_CLASS,
  FINOBIX_SECONDARY_BTN_CLASS,
  FINOBIX_SELECT_CLASS,
  Skeleton,
} from '../ui';
import { ApiClientError } from '../../lib/api';
import { formatIstDate, formatIstDateTime, formatRelativeTime } from '../../lib/date';
import {
  MAIL_TYPE_LABELS,
  MAIL_TYPES,
  NON_FINANCE_TYPES,
  formatBytes,
  formatMailAmount,
  mailApi,
  type BillMatch,
  type MailboxStats,
  type MailListFilter,
  type MailMessage,
  type MailStats,
  type MailType,
} from '../../lib/mail';

const nf = new Intl.NumberFormat('en-IN');
export const mailStatsKey = ['mail', 'stats'] as const;

/** The stats query; 404 means the server runs without the full-mailbox store. */
export function useMailStats() {
  return useQuery({
    queryKey: mailStatsKey,
    queryFn: async (): Promise<MailStats | null> => {
      try {
        return await mailApi.stats();
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) return null;
        throw err;
      }
    },
    retry: false,
    refetchInterval: (q) => {
      const d = q.state.data;
      if (!d) return false;
      const busy = d.mailboxes.some((m) => m.running || !m.listing?.done) || d.totals.waitingForAi > 0;
      return busy ? 5000 : 30_000;
    },
  });
}

function Tile({ icon: Icon, label, value, hint, tone }: { icon: LucideIcon; label: string; value: string; hint?: string; tone?: 'positive' | 'danger' | 'warning' }) {
  const color =
    tone === 'positive' ? 'text-[var(--color-positive-text)]' : tone === 'danger' ? 'text-[var(--color-danger-text)]' : tone === 'warning' ? 'text-[var(--color-warning-text)]' : 'text-[var(--color-ink-primary)]';
  return (
    <div className="finobix-card p-4">
      <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{label}</span>
      </div>
      <p className={`font-num mt-2.5 text-[22px] font-medium ${color}`}>{value}</p>
      {hint ? <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">{hint}</p> : null}
    </div>
  );
}

function Bar({ value, total, pulse }: { value: number; total: number; pulse?: boolean }) {
  const pct = total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;
  return (
    <div className="h-2 overflow-hidden rounded-full bg-[var(--color-surface-pill)]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <div className={`h-full rounded-full bg-[#42C251] transition-all ${pulse ? 'animate-pulse' : ''}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

function MailboxCard({ m, onSync, syncing }: { m: MailboxStats; onSync: () => void; syncing: boolean }) {
  const listing = m.listing;
  const total = Math.max(listing?.estimatedTotal ?? 0, listing?.listed ?? 0, m.stored);
  const downloaded = listing?.done ? total : m.stored;
  return (
    <li className="finobix-card space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Mail className="h-4 w-4 text-[#42C251]" aria-hidden="true" />
            <span className="truncate font-semibold text-[var(--color-ink-primary)]">{m.email}</span>
            {m.running ? (
              <span className="inline-flex items-center gap-1 rounded-[4px] bg-[var(--color-surface-pill)] px-2 py-0.5 text-[10px] font-semibold uppercase text-[var(--color-ink-primary)]">
                <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" /> Downloading
              </span>
            ) : m.live ? (
              <span className="rounded-[4px] bg-[#42C251]/15 px-2 py-0.5 text-[10px] font-semibold uppercase text-[var(--color-positive-text)]">Live</span>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
            Last run: {m.lastRunAt ? <span title={formatIstDateTime(m.lastRunAt)}>{formatRelativeTime(m.lastRunAt)}</span> : 'not yet'}
          </p>
        </div>
        <button type="button" disabled={m.running || syncing} onClick={onSync} className={FINOBIX_SECONDARY_BTN_CLASS}>
          <RefreshCw className={`h-3.5 w-3.5 ${m.running ? 'animate-spin' : ''}`} aria-hidden="true" />
          Download now
        </button>
      </div>

      <div className="space-y-3">
        <div className="space-y-1.5">
          <div className="flex justify-between text-xs">
            <span className="text-[var(--color-ink-secondary)]">Downloaded from Gmail</span>
            <span className="font-num font-semibold text-[var(--color-ink-primary)]">
              {listing?.done ? `All ${nf.format(m.stored)}` : `${nf.format(m.stored)} of ~${nf.format(total)}`}
            </span>
          </div>
          <Bar value={downloaded} total={total || 1} pulse={m.running} />
        </div>
        <div className="space-y-1.5">
          <div className="flex justify-between text-xs">
            <span className="text-[var(--color-ink-secondary)]">Summarized by AI</span>
            <span className="font-num font-semibold text-[var(--color-ink-primary)]">
              {nf.format(m.classified)} of {nf.format(m.stored)}
            </span>
          </div>
          <Bar value={m.classified} total={m.stored || 1} pulse={m.waitingForAi > 0} />
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
        {[
          ['Finance', nf.format(m.finance)],
          ['Payment read', `${nf.format(m.extracted)} · ${nf.format(m.transactionsCreated + m.transactionsLinked)} in records`],
          ['Attachments', `${nf.format(m.attachments)} · ${formatBytes(m.attachmentBytes)}`],
          ['Failed', nf.format(m.failedDownloads + m.aiFailed)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3">
            <dt className="text-[var(--color-ink-secondary)]">{label}</dt>
            <dd className="font-num mt-1 text-sm font-semibold text-[var(--color-ink-primary)]">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-[var(--color-ink-secondary)]">
        Stored: {formatBytes(m.mongoBytes)} in the database, {formatBytes(m.r2Bytes + m.attachmentBytes)} in R2 (large bodies and attachments).
      </p>
      {m.lastError ? (
        <div className="flex items-start gap-2 rounded-[10px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 text-xs text-[var(--color-danger-text)]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{m.lastError}</span>
        </div>
      ) : null}
    </li>
  );
}

function TypePill({ type, isFinance }: { type: MailType | null; isFinance: boolean | null }) {
  if (!type) {
    return <span className="rounded-[4px] bg-[var(--color-surface-pill)] px-2 py-0.5 text-[10px] font-semibold uppercase text-[var(--color-ink-secondary)]">Not read yet</span>;
  }
  return (
    <span
      className={`rounded-[4px] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] ${
        isFinance ? 'bg-[#42C251]/15 text-[var(--color-positive-text)]' : 'bg-[var(--color-surface-subtle)] text-[var(--color-ink-secondary)]'
      }`}
    >
      {MAIL_TYPE_LABELS[type]}
    </span>
  );
}

function MailDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showHtml, setShowHtml] = useState(false);
  const q = useQuery({ queryKey: ['mail', 'message', id], queryFn: () => mailApi.get(id!), enabled: !!id });
  const html = useQuery({ queryKey: ['mail', 'html', id], queryFn: () => mailApi.html(id!), enabled: !!id && showHtml });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['mail'] });
  };
  const correct = useMutation({
    mutationFn: (isFinance: boolean) => mailApi.correct(id!, { isFinance }),
    onSuccess: () => {
      refresh();
      toast({ title: 'Saved', variant: 'success' });
    },
  });
  const readAgain = useMutation({
    mutationFn: () => mailApi.reprocess(id!, 'extract'),
    onSuccess: () => {
      refresh();
      toast({ title: 'Reading it again', description: 'The payment details update in a minute.', variant: 'info' });
    },
    onError: (err) => toast({ title: 'Could not start', description: err instanceof Error ? err.message : undefined, variant: 'error' }),
  });
  const remove = useMutation({
    mutationFn: () => mailApi.remove(id!),
    onSuccess: () => {
      refresh();
      onClose();
      toast({ title: 'Email deleted from Finobix', description: 'It stays in your Gmail.', variant: 'info' });
    },
  });

  useEffect(() => setShowHtml(false), [id]);
  useEffect(() => {
    if (!id) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [id, onClose]);

  if (!id) return null;
  const d = q.data;
  const amount = d?.extract ? formatMailAmount(d.extract) : null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-[#20294C]/35 backdrop-blur-xs" onClick={onClose} />
      <aside role="dialog" aria-modal="true" aria-labelledby="mail-drawer-title" className="relative flex h-dvh w-full max-w-2xl flex-col overflow-hidden border-l border-[var(--color-border-faded)] bg-[var(--color-surface)] shadow-card">
        <header className="flex items-start justify-between gap-3 border-b border-[var(--color-border-faded)] p-5">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">Stored email</p>
            <h2 id="mail-drawer-title" className="mt-0.5 truncate text-lg font-semibold text-[var(--color-ink-primary)]">
              {d ? d.subject || '(No subject)' : 'Loading…'}
            </h2>
            {d ? <p className="mt-0.5 truncate text-xs text-[var(--color-ink-secondary)]">{d.from} · {formatIstDateTime(d.date)} IST</p> : null}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5 text-[var(--color-ink-secondary)] shadow-subtle hover:text-[var(--color-ink-primary)]">
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {q.isLoading ? (
            <Skeleton className="h-64" />
          ) : q.isError ? (
            <ErrorBanner message={q.error instanceof Error ? q.error.message : 'Could not load this email.'} onRetry={() => void q.refetch()} />
          ) : d ? (
            <>
              <section className="space-y-2 rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <TypePill type={d.type} isFinance={d.isFinance} />
                  {d.categoryId && d.isFinance ? <CategoryBadge categoryId={d.categoryId} /> : null}
                  {d.confidence !== null ? <span className="text-[11px] text-[var(--color-ink-secondary)]">{Math.round(d.confidence * 100)}% sure</span> : null}
                  {d.deletedInGmail ? <span className="text-[11px] text-[var(--color-warning-text)]">Deleted in Gmail</span> : null}
                </div>
                {d.summary ? <p className="text-sm text-[var(--color-ink-primary)]">{d.summary}</p> : <p className="text-xs text-[var(--color-ink-secondary)]">Waiting for the AI summary.</p>}
                {d.error ? <p className="text-xs text-[var(--color-danger-text)]">{d.error}</p> : null}
                <div className="flex flex-wrap gap-2 pt-1">
                  <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={correct.isPending} onClick={() => correct.mutate(!d.isFinance)}>
                    {d.isFinance ? 'Not finance' : 'This is finance'}
                  </button>
                  <button
                    type="button"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate()}
                    className="inline-flex h-[38px] items-center gap-1.5 rounded-[8px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 text-xs font-semibold uppercase tracking-[0.04em] text-[var(--color-danger-text)] hover:opacity-85"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete from Finobix
                  </button>
                </div>
              </section>

              {d.extract ? (
                <section className="space-y-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">Payment</h3>
                  <div className="space-y-2 rounded-[10px] border border-[var(--color-border-faded)] p-3.5 text-sm">
                    <p className="font-semibold text-[var(--color-ink-primary)]">{d.extract.title}</p>
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                      {[
                        ['Amount', amount ? `${amount}${d.extract.amountGrounded ? '' : ' (not found in the text, check it)'}` : '—'],
                        ['Date', formatIstDate(`${d.extract.txnDate}T00:00:00+05:30`)],
                        ['Merchant', d.extract.merchant],
                        ['Invoice / order', d.extract.invoiceNo],
                        ['Reference', d.extract.reference],
                        ['Account / card', d.extract.accountLast4 ? `••${d.extract.accountLast4}` : null],
                        ['UPI', d.extract.upiVpa],
                        ['GST', d.extract.gstPaise !== null ? `₹${(d.extract.gstPaise / 100).toFixed(2)}` : null],
                        ['ITR hint', d.extract.itrSectionHint],
                      ]
                        .filter(([, v]) => v)
                        .map(([k, v]) => (
                          <div key={k as string} className="contents">
                            <dt className="text-[var(--color-ink-secondary)]">{k}</dt>
                            <dd className="text-[var(--color-ink-primary)]">{v}</dd>
                          </div>
                        ))}
                    </dl>
                    <p className="text-xs text-[var(--color-ink-secondary)]">{d.extract.summary}</p>
                    {d.extract.fromImages ? (
                      <p className="text-xs text-[var(--color-warning-text)]">Read from a scanned page or photo. Check the amount against the attachment.</p>
                    ) : null}
                    {d.extract.lockedAttachments?.length ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-2.5 text-xs text-[var(--color-ink-primary)]">
                        <span>
                          Locked PDF: {d.extract.lockedAttachments.join(', ')}. Add its password in{' '}
                          <Link to="/itr" className="font-semibold underline">ITR Help → Settings</Link>, then read it again.
                        </span>
                        <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={readAgain.isPending} onClick={() => readAgain.mutate()}>
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Read again
                        </button>
                      </div>
                    ) : null}
                  </div>
                </section>
              ) : null}

              {d.extract ? (
                <section className="space-y-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">Added to your records</h3>
                  <div className="space-y-1.5 rounded-[10px] border border-[var(--color-border-faded)] p-3.5 text-xs text-[var(--color-ink-primary)]">
                    {!d.posting ? (
                      <p className="text-[var(--color-ink-secondary)]">Adding it now…</p>
                    ) : (
                      <>
                        <p>
                          {d.posting.transaction === 'created' ? (
                            <>New transaction, waiting for you to confirm it in <Link to="/review" className="font-semibold underline">Review</Link>.</>
                          ) : d.posting.transaction === 'linked' ? (
                            <>Matched to a transaction already in Finobix (from SMS, email or a manual entry). See <Link to="/transactions" className="font-semibold underline">Transactions</Link>.</>
                          ) : (
                            <span className="text-[var(--color-ink-secondary)]">No transaction added. {d.posting.note}</span>
                          )}
                        </p>
                        {d.posting.billIds.length ? (
                          <p>
                            {d.posting.billIds.length === 1 ? 'Its bill was' : `${d.posting.billIds.length} bills were`} sent to{' '}
                            <Link to="/itr" className="font-semibold underline">ITR Help</Link> to be read and matched to your payments.
                          </p>
                        ) : null}
                      </>
                    )}
                  </div>
                </section>
              ) : null}

              {d.attachments.length ? (
                <section className="space-y-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">Attachments</h3>
                  <ul className="space-y-1.5">
                    {d.attachments.map((a) => (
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
                            onClick={() => void mailApi.downloadAttachment(d.id, a).catch(() => toast({ title: 'Download failed', variant: 'error' }))}
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" /> Download
                          </button>
                        ) : (
                          <span className="text-[var(--color-warning-text)]">{a.status === 'too_large' ? 'Too large to keep' : 'Not copied'}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                    {showHtml ? 'Original (HTML)' : 'Text'} · {formatBytes(d.textBytes + d.htmlBytes)}{d.bodyInR2 ? ' · in R2' : ''}
                  </h3>
                  {d.hasHtml ? (
                    <button type="button" className="text-xs font-semibold text-[var(--color-ink-primary)] hover:underline" onClick={() => setShowHtml((v) => !v)}>
                      {showHtml ? 'Show text' : 'Show original'}
                    </button>
                  ) : null}
                </div>
                {showHtml ? (
                  html.isLoading ? (
                    <Skeleton className="h-64" />
                  ) : (
                    // Sanitized on the server; the sandbox blocks scripts, forms and navigation as well.
                    <iframe title="Email" sandbox="" srcDoc={html.data ?? ''} className="h-[60vh] w-full rounded-[10px] border border-[var(--color-border-faded)] bg-white" />
                  )
                ) : (
                  <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3.5 text-[12px] leading-relaxed text-[var(--color-ink-primary)]">
                    {d.text || '(empty body)'}
                  </pre>
                )}
              </section>
            </>
          ) : null}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

function BillFinder({ onOpen }: { onOpen: (id: string) => void }) {
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [text, setText] = useState('');
  const search = useMutation({
    mutationFn: () => mailApi.findBills({ amount: amount ? Number(amount) : undefined, date: date || undefined, q: text || undefined }),
  });
  const results: BillMatch[] = search.data ?? [];
  return (
    <section className="finobix-card space-y-3 p-5">
      <div>
        <h3 className="flex items-center gap-2 text-base font-semibold text-[var(--color-ink-primary)]">
          <FileSearch className="h-4 w-4 text-[#42C251]" aria-hidden="true" /> Find the bill for a statement line
        </h3>
        <p className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">Searches your stored mail by amount, date (7 days before to 3 after) and narration text.</p>
      </div>
      <form
        className="grid gap-2 sm:grid-cols-[140px_160px_1fr_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          if (amount || date || text) search.mutate();
        }}
      >
        <input className={FINOBIX_INPUT_CLASS} inputMode="decimal" placeholder="Amount ₹" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} aria-label="Amount in rupees" />
        <input className={FINOBIX_INPUT_CLASS} type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Statement date" />
        <input className={FINOBIX_INPUT_CLASS} placeholder="Narration, e.g. UPI/RAILWAY/…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Narration" />
        <button type="submit" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={search.isPending}>
          <Search className="h-4 w-4" aria-hidden="true" /> {search.isPending ? 'Searching…' : 'Find'}
        </button>
      </form>
      {search.isError ? <ErrorBanner message={search.error instanceof Error ? search.error.message : 'Search failed.'} /> : null}
      {search.isSuccess && !results.length ? <p className="text-xs text-[var(--color-ink-secondary)]">No stored bill matches.</p> : null}
      {results.length ? (
        <ul className="divide-y divide-[var(--color-border-faded)] rounded-[10px] border border-[var(--color-border-faded)]">
          {results.map((r) => (
            <li key={r.message.id}>
              <button type="button" onClick={() => onOpen(r.message.id)} className="flex w-full flex-wrap items-center justify-between gap-2 p-3 text-left hover:bg-[var(--color-surface-subtle)]">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-[var(--color-ink-primary)]">{r.message.extract?.title ?? r.message.subject}</span>
                  <span className="block text-xs text-[var(--color-ink-secondary)]">{r.reasons.join(' · ')}</span>
                </span>
                <span className="font-num text-sm font-semibold text-[var(--color-ink-primary)]">
                  {r.message.extract ? formatMailAmount(r.message.extract) : '—'} <span className="text-xs text-[var(--color-ink-secondary)]">{Math.round(r.score * 100)}%</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function PurgeButton({ stats }: { stats: MailStats }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const preview = useQuery({ queryKey: ['mail', 'purge-preview'], queryFn: () => mailApi.purgePreview(), enabled: open });
  const purge = useMutation({
    mutationFn: async () => {
      let total = 0;
      for (;;) {
        const r = await mailApi.purge({});
        total += r.purged;
        if (!r.remaining || !r.purged) return total;
      }
    },
    onSuccess: (n) => {
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['mail'] });
      toast({ title: `Deleted ${nf.format(n)} non-financial emails`, description: 'Removed from the database and R2. Your Gmail is unchanged.', variant: 'success' });
    },
    onError: (err) => toast({ title: 'Delete failed', description: err instanceof Error ? err.message : undefined, variant: 'error' }),
  });
  const nonFinance = stats.types.filter((t) => t.type && NON_FINANCE_TYPES.includes(t.type)).reduce((n, t) => n + t.count - t.finance, 0);
  const p = preview.data;
  return (
    <>
      <button
        type="button"
        disabled={!nonFinance}
        onClick={() => setOpen(true)}
        className="inline-flex h-[38px] items-center gap-1.5 rounded-[8px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 text-xs font-semibold uppercase tracking-[0.04em] text-[var(--color-danger-text)] hover:opacity-85 disabled:opacity-50"
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete non-financial mail
      </button>
      <ConfirmDialog
        open={open}
        title="Delete non-financial mail from Finobix?"
        description={
          p
            ? `${nf.format(p.total)} emails (${formatBytes(p.types.reduce((n, t) => n + t.bytes, 0))}) will be removed from the database and R2: ${p.types.map((t) => `${MAIL_TYPE_LABELS[t.type]} ${nf.format(t.count)}`).join(', ')}. They stay in your Gmail and won't be downloaded again. Finance mail is kept.`
            : 'Counting…'
        }
        confirmLabel="Delete"
        destructive
        isPending={purge.isPending}
        onConfirm={() => purge.mutate()}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}

function AllMail({ stats, onOpen }: { stats: MailStats; onOpen: (id: string) => void }) {
  const [filter, setFilter] = useState<MailListFilter>({});
  const [search, setSearch] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['mail', 'list', filter],
    queryFn: ({ pageParam }) => mailApi.list({ ...filter, cursor: pageParam, limit: 50 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.pagination.hasMore ? (last.pagination.nextCursor ?? undefined) : undefined),
    refetchInterval: 30_000,
  });
  const items: MailMessage[] = list.data?.pages.flatMap((p) => p.items) ?? [];
  const typeCounts = new Map(stats.types.map((t) => [t.type, t.count]));
  const chip = (active: boolean) =>
    `inline-flex h-[32px] items-center gap-1.5 rounded-[8px] border px-3 text-xs font-semibold transition ${
      active
        ? 'border-[#20294C] bg-[#20294C] text-white dark:border-white dark:bg-white dark:text-[#20294C]'
        : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-ink-primary)] hover:border-[var(--color-border-focus)]'
    }`;

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-[var(--color-ink-primary)]">All mail</h2>
          <p className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">Every stored email with its AI summary. Click one to read it, see its payment or download attachments.</p>
        </div>
        <PurgeButton stats={stats} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={chip(filter.finance === undefined && !filter.type && !filter.stage)} onClick={() => setFilter({ q: filter.q })}>
          All <span className="font-num opacity-80">{nf.format(stats.totals.stored)}</span>
        </button>
        <button type="button" className={chip(filter.finance === true)} onClick={() => setFilter({ q: filter.q, finance: true })}>
          Finance <span className="font-num opacity-80">{nf.format(stats.totals.finance)}</span>
        </button>
        <button type="button" className={chip(filter.finance === false)} onClick={() => setFilter({ q: filter.q, finance: false })}>
          Not finance
        </button>
        <button type="button" className={chip(filter.stage === 'failed')} onClick={() => setFilter({ q: filter.q, stage: 'failed' })}>
          AI failed <span className="font-num opacity-80">{nf.format(stats.totals.aiFailed)}</span>
        </button>
        <select
          className={`${FINOBIX_SELECT_CLASS} h-[32px] w-44 text-xs`}
          value={filter.type ?? ''}
          onChange={(e) => setFilter({ q: filter.q, type: (e.target.value || undefined) as MailType | undefined })}
          aria-label="Type"
        >
          <option value="">Any type</option>
          {MAIL_TYPES.filter((t) => typeCounts.has(t)).map((t) => (
            <option key={t} value={t}>
              {MAIL_TYPE_LABELS[t]} ({nf.format(typeCounts.get(t) ?? 0)})
            </option>
          ))}
        </select>
        <form
          className="flex flex-1 gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setFilter({ ...filter, q: search.trim().length >= 2 ? search.trim() : undefined });
          }}
        >
          <input className={`${FINOBIX_INPUT_CLASS} h-[32px] min-w-[160px] flex-1 text-xs`} placeholder="Search subject, sender, summary…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search mail" />
        </form>
      </div>

      {list.isError ? (
        <ErrorBanner message={list.error instanceof Error ? list.error.message : 'Could not load mail.'} onRetry={() => void list.refetch()} />
      ) : list.isLoading ? (
        <Skeleton className="h-64" />
      ) : !items.length ? (
        <EmptyState icon={<Inbox className="h-5 w-5" />} title="No emails here" description="Nothing matches this filter yet." />
      ) : (
        <div className="finobix-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                <tr>
                  <th className="px-4 py-3">Received</th>
                  <th className="px-4 py-3">From / subject</th>
                  <th className="hidden px-4 py-3 lg:table-cell">Summary</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border-faded)]">
                {items.map((m) => (
                  <tr
                    key={m.id}
                    tabIndex={0}
                    onClick={() => onOpen(m.id)}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onOpen(m.id)}
                    className="cursor-pointer hover:bg-[var(--color-surface-subtle)] focus:bg-[var(--color-surface-subtle)] focus:outline-none"
                  >
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-[var(--color-ink-secondary)]" title={formatIstDateTime(m.date)}>
                      {formatIstDate(m.date)}
                    </td>
                    <td className="max-w-[280px] px-4 py-3">
                      <p className="truncate text-xs text-[var(--color-ink-secondary)]">{m.fromEmail}</p>
                      <p className="flex items-center gap-1 truncate font-medium text-[var(--color-ink-primary)]">
                        {m.attachments.length ? <Paperclip className="h-3 w-3 shrink-0" aria-label="Has attachments" /> : null}
                        <span className="truncate">{m.subject || '(No subject)'}</span>
                      </p>
                    </td>
                    <td className="hidden max-w-[360px] px-4 py-3 text-xs text-[var(--color-ink-secondary)] lg:table-cell">
                      <p className="line-clamp-2">{m.stage === 'failed' ? <span className="text-[var(--color-danger-text)]">{m.error}</span> : (m.summary ?? '…')}</p>
                    </td>
                    <td className="px-4 py-3">
                      <TypePill type={m.type} isFinance={m.isFinance} />
                    </td>
                    <td className="font-num whitespace-nowrap px-4 py-3 text-right font-semibold text-[var(--color-ink-primary)]">
                      {m.extract ? (formatMailAmount(m.extract) ?? '—') : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {list.hasNextPage ? (
            <div className="border-t border-[var(--color-border-faded)] p-3 text-center">
              <button type="button" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage} className={FINOBIX_SECONDARY_BTN_CLASS}>
                {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

/** Totals, mailboxes, bill finder and the list of every stored email. */
export function FullMailbox({ stats }: { stats: MailStats }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [openId, setOpenId] = useState<string | null>(null);
  const t = stats.totals;
  const sync = useMutation({
    mutationFn: (accountId: string) => mailApi.sync(accountId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: mailStatsKey });
      toast({ title: 'Download started', variant: 'info' });
    },
    onError: (err) => toast({ title: 'Could not start the download', description: err instanceof Error ? err.message : undefined, variant: 'error' }),
  });

  return (
    <div className="space-y-6">
      <section aria-label="Mail totals" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Tile icon={Inbox} label="Downloaded" value={nf.format(t.stored)} hint="Every email since 1 Mar 2025" />
        <Tile icon={Sparkles} label="Summarized" value={nf.format(t.classified)} hint={`${nf.format(t.waitingForAi)} waiting for AI`} />
        <Tile
          icon={CheckCircle2}
          label="Finance"
          value={nf.format(t.finance)}
          hint={`${nf.format(t.extracted)} read · ${nf.format(t.transactionsCreated)} new txns · ${nf.format(t.transactionsLinked)} matched · ${nf.format(t.bills)} bills`}
          tone="positive"
        />
        <Tile icon={Bot} label="Failed" value={nf.format(t.aiFailed + t.failedDownloads)} hint={`${nf.format(t.failedDownloads)} download · ${nf.format(t.aiFailed)} AI`} tone={t.aiFailed + t.failedDownloads ? 'danger' : undefined} />
        <Tile icon={Database} label="Database" value={formatBytes(t.mongoBytes)} hint="Bodies up to 8 KB" />
        <Tile icon={HardDrive} label="R2" value={formatBytes(t.r2Bytes + t.attachmentBytes)} hint={`${nf.format(t.attachments)} attachments`} />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold tracking-tight text-[var(--color-ink-primary)]">Mailboxes</h2>
        {stats.mailboxes.length ? (
          <ul className="grid gap-3 lg:grid-cols-2">
            {stats.mailboxes.map((m) => (
              <MailboxCard key={m.accountId} m={m} syncing={sync.isPending} onSync={() => sync.mutate(m.accountId)} />
            ))}
          </ul>
        ) : (
          <EmptyState icon={<Mail className="h-5 w-5" />} title="No Gmail connected" description="Connect a Gmail account to start downloading your mail." />
        )}
      </section>

      <BillFinder onOpen={setOpenId} />
      <AllMail stats={stats} onOpen={setOpenId} />
      <MailDrawer id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
