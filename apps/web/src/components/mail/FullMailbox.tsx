import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Database,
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
import { FoundInPdf, SearchBox } from '../search';
import { useToast } from '../Toast';
import { MailContent } from './MailContent';
import { ProtectedPdfs } from './ProtectedPdfs';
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
  SkeletonRows,
} from '../ui';
import { ApiClientError } from '../../lib/api';
import { formatIstDate, formatIstDateTime, formatRelativeTime } from '../../lib/date';
import {
  MAIL_TYPE_LABELS,
  MAIL_TYPES,
  NON_FINANCE_TYPES,
  formatBytes,
  formatMailAmount,
  isBeingRead,
  mailApi,
  mailRecordStatus,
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
            <span className="text-[var(--color-ink-secondary)]">Sorted by AI</span>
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
        <div className="flex items-start gap-2 rounded-[10px] border finobix-tint-danger border-[var(--color-danger-border)] p-3 text-xs text-[var(--color-danger-text)]">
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
  const q = useQuery({ queryKey: ['mail', 'message', id], queryFn: () => mailApi.get(id!), enabled: !!id });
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
                {d.summary ? (
                  <p className="text-sm text-[var(--color-ink-primary)]">{d.summary}</p>
                ) : !isBeingRead(d) ? (
                  d.snippet ? <p className="text-sm text-[var(--color-ink-primary)]">{d.snippet}</p> : null
                ) : (
                  <p className="text-xs text-[var(--color-ink-secondary)]">{d.stage === 'stored' ? 'Waiting to be sorted.' : 'Reading the payment details.'}</p>
                )}
                {d.error ? <p className="text-xs text-[var(--color-danger-text)]">{d.error}</p> : null}
                <div className="flex flex-wrap gap-2 pt-1">
                  <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={correct.isPending} onClick={() => correct.mutate(!d.isFinance)}>
                    {d.isFinance ? 'Not finance' : 'This is finance'}
                  </button>
                  <button
                    type="button"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate()}
                    className="inline-flex h-[38px] items-center gap-1.5 rounded-[8px] border finobix-tint-danger border-[var(--color-danger-border)] px-3 text-xs font-semibold uppercase tracking-[0.04em] text-[var(--color-danger-text)] hover:opacity-85"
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
                    {d.extract.summary !== d.summary ? <p className="text-xs text-[var(--color-ink-secondary)]">{d.extract.summary}</p> : null}
                    {d.extract.fromImages ? (
                      <p className="text-xs text-[var(--color-warning-text)]">Read from a scanned page or photo. Check the amount against the attachment.</p>
                    ) : null}
                    {d.extract.lockedAttachments?.length ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-2.5 text-xs text-[var(--color-ink-primary)]">
                        <span>
                          Password-protected PDF: {d.extract.lockedAttachments.join(', ')}.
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
                      <p>
                        {d.posting.transaction === 'created' ? (
                          <>New transaction added. {d.posting.note} See <Link to="/transactions" className="font-semibold underline">Transactions</Link>.</>
                        ) : d.posting.transaction === 'linked' ? (
                          <>Matched to a transaction already in Finobix (from SMS, email or a manual entry). See <Link to="/transactions" className="font-semibold underline">Transactions</Link>.</>
                        ) : (
                          <span className="text-[var(--color-ink-secondary)]">No transaction added. {d.posting.note}</span>
                        )}
                      </p>
                    )}
                  </div>
                </section>
              ) : null}

              <MailContent key={d.id} mail={d} />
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
        className="inline-flex h-[38px] items-center gap-1.5 rounded-[8px] border finobix-tint-danger border-[var(--color-danger-border)] px-3 text-xs font-semibold uppercase tracking-[0.04em] text-[var(--color-danger-text)] hover:opacity-85 disabled:opacity-50"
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

/** The AI summary, else the first line of the mail. */
function MailSummary({ m }: { m: MailMessage }) {
  if (m.stage === 'failed') return <span className="text-[var(--color-danger-text)]">{m.error ?? 'Could not be read.'}</span>;
  if (m.summary) return m.summary;
  if (isBeingRead(m)) return <span className="italic">Being read…</span>;
  return m.snippet || 'No text in this email.';
}

const RECORD_TONE = {
  'In transactions': 'text-[var(--color-positive-text)]',
  'Not paid yet': 'text-[var(--color-warning-text)]',
  'Being added': 'text-[var(--color-ink-secondary)]',
  'Not added': 'text-[var(--color-ink-secondary)]',
} as const;

/** The amount, and whether it reached Transactions. */
function MailAmount({ m }: { m: MailMessage }) {
  const amount = m.extract ? formatMailAmount(m.extract) : null;
  const status = mailRecordStatus(m);
  if (!amount) return <span className="text-[var(--color-ink-secondary)]"><span aria-hidden="true">—</span><span className="sr-only">No amount</span></span>;
  return (
    <span className="block shrink-0 text-right">
      <span className="font-num block text-sm font-semibold text-[var(--color-ink-primary)]">{amount}</span>
      {status ? (
        <span title={status.reason ?? undefined} className={`mt-0.5 block text-[11px] font-semibold ${RECORD_TONE[status.label]}`}>
          {status.label}
          {status.reason ? <span className="sr-only">. {status.reason}</span> : null}
        </span>
      ) : null}
    </span>
  );
}

/** The server needs at least this many characters. */
const MIN_SEARCH = 2;

function AllMail({ stats, onOpen }: { stats: MailStats; onOpen: (id: string) => void }) {
  const [chosen, setFilter] = useState<MailListFilter>({});
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const typed = search.trim();
  useEffect(() => {
    const t = window.setTimeout(() => setQ(typed.length >= MIN_SEARCH ? typed : ''), 300);
    return () => window.clearTimeout(t);
  }, [typed]);
  const filter: MailListFilter = { ...chosen, q: q || undefined };
  const list = useInfiniteQuery({
    queryKey: ['mail', 'list', filter],
    queryFn: async ({ pageParam, signal }) => ({ ...(await mailApi.list({ ...filter, cursor: pageParam, limit: 50 }, signal)), q: filter.q }),
    // Another search text keeps the last results on screen until the new ones arrive; another filter does not.
    placeholderData: (previous, previousQuery) => {
      const last = previousQuery?.queryKey[2] as MailListFilter | undefined;
      return last && last.finance === filter.finance && last.type === filter.type && last.stage === filter.stage ? previous : undefined;
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.pagination.hasMore ? (last.pagination.nextCursor ?? undefined) : undefined),
    refetchInterval: 30_000,
  });
  const found = list.data?.pages[0];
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
          <p className="finobix-on-dots mt-0.5 text-xs text-[var(--color-ink-secondary)]">Every stored email. Finance mail has an AI summary; other mail shows its first line. Under an amount you see if it is in your transactions. Click a mail for the reason.</p>
        </div>
        <PurgeButton stats={stats} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={chip(filter.finance === undefined && !filter.type && !filter.stage)} onClick={() => setFilter({})}>
          All <span className="font-num opacity-80">{nf.format(stats.totals.stored)}</span>
        </button>
        <button type="button" className={chip(filter.finance === true)} onClick={() => setFilter({ finance: true })}>
          Finance <span className="font-num opacity-80">{nf.format(stats.totals.finance)}</span>
        </button>
        <button type="button" className={chip(filter.finance === false)} onClick={() => setFilter({ finance: false })}>
          Not finance
        </button>
        <button type="button" className={chip(filter.stage === 'failed')} onClick={() => setFilter({ stage: 'failed' })}>
          AI failed <span className="font-num opacity-80">{nf.format(stats.totals.aiFailed)}</span>
        </button>
        <div className="w-full sm:w-48">
        <select
          className={`${FINOBIX_SELECT_CLASS} text-xs`}
          value={filter.type ?? ''}
          onChange={(e) => setFilter({ type: (e.target.value || undefined) as MailType | undefined })}
          aria-label="Type"
        >
          <option value="">Any type</option>
          {MAIL_TYPES.filter((t) => typeCounts.has(t)).map((t) => (
            <option key={t} value={t}>
              {MAIL_TYPE_LABELS[t]} ({nf.format(typeCounts.get(t) ?? 0)})
            </option>
          ))}
        </select>
        </div>
      </div>

      <SearchBox
        value={search}
        onChange={setSearch}
        label="Search mail"
        placeholder="Search subject, sender, amount, email or PDF text"
        maxLength={200}
        busy={typed.length >= MIN_SEARCH && (typed !== q || list.isPlaceholderData)}
      />
      {typed.length === 1 ? (
        <p className="finobix-on-dots px-1 text-xs text-[var(--color-ink-secondary)]" role="status">Type at least 2 characters to search.</p>
      ) : found?.q && items.length && found.pagination.total !== undefined ? (
        <p className="finobix-on-dots px-1 text-xs font-semibold text-[var(--color-ink-primary)]" role="status">
          {nf.format(found.pagination.total)} {found.pagination.total === 1 ? 'result' : 'results'}
        </p>
      ) : null}

      {list.isError ? (
        <ErrorBanner title="Could not load mail" message={list.error instanceof Error ? list.error.message : 'Something went wrong. Please try again.'} onRetry={() => void list.refetch()} />
      ) : list.isLoading ? (
        <SkeletonRows rows={8} />
      ) : !items.length ? (
        <EmptyState icon={<Inbox className="h-5 w-5" />} title={found?.q ? `No mail found for “${found.q}”` : 'No emails here'}
          description={found?.q ? 'Try fewer words, another spelling, or only the amount.' : 'Nothing matches this filter yet.'}
          action={
            found?.q && (chosen.finance !== undefined || chosen.type || chosen.stage) ? (
              <button type="button" onClick={() => setFilter({})} className={FINOBIX_SECONDARY_BTN_CLASS}>Search all mail</button>
            ) : undefined
          }
        />
      ) : (
        <div className={`finobix-card overflow-hidden transition-opacity ${list.isPlaceholderData ? 'opacity-60' : ''}`} aria-busy={list.isPlaceholderData}>
          {/* Phone: one block per mail, so the amount and its status are always on screen. */}
          <ul className="divide-y divide-[var(--color-border-faded)] md:hidden">
            {items.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => onOpen(m.id)}
                  className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left transition hover:bg-[var(--color-surface-subtle)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:outline-none focus-visible:ring-inset"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs text-[var(--color-ink-secondary)]">{formatIstDate(m.date)} · {m.fromEmail}</span>
                    <span className="mt-0.5 flex items-center gap-1 text-sm font-medium text-[var(--color-ink-primary)]">
                      {m.attachments.length ? <Paperclip className="h-3 w-3 shrink-0" aria-label="Has attachments" /> : null}
                      <span className="truncate">{m.subject || '(No subject)'}</span>
                    </span>
                    <span className="mt-0.5 line-clamp-2 text-xs text-[var(--color-ink-secondary)]"><MailSummary m={m} /></span>
                    <span className="mt-1.5 flex flex-wrap gap-1.5"><TypePill type={m.type} isFinance={m.isFinance} />{m.foundInPdf ? <FoundInPdf /> : null}</span>
                  </span>
                  <MailAmount m={m} />
                </button>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto md:block">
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
                    className="cursor-pointer hover:bg-[var(--color-surface-subtle)] focus-visible:bg-[var(--color-surface-subtle)] focus-visible:-outline-offset-2"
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
                      <p className="line-clamp-2"><MailSummary m={m} /></p>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        <TypePill type={m.type} isFinance={m.isFinance} />
                        {m.foundInPdf ? <FoundInPdf /> : null}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <MailAmount m={m} />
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
export function FullMailbox({ stats, mailFrom }: { stats: MailStats; /** Start date of the Gmail download, from the server. */ mailFrom?: string }) {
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
        <Tile icon={Inbox} label="Downloaded" value={nf.format(t.stored)} hint={mailFrom ? `Reads Gmail from ${formatIstDate(mailFrom)}` : 'Emails saved in Finobix'} />
        <Tile icon={Sparkles} label="Sorted" value={nf.format(t.classified)} hint={`${nf.format(t.waitingForAi)} waiting for AI`} />
        <Tile
          icon={CheckCircle2}
          label="Finance"
          value={nf.format(t.finance)}
          hint={`${nf.format(t.extracted)} read · ${nf.format(t.transactionsCreated)} new txns · ${nf.format(t.transactionsLinked)} matched`}
          tone="positive"
        />
        <Tile icon={Bot} label="Failed" value={nf.format(t.aiFailed + t.failedDownloads)} hint={`${nf.format(t.failedDownloads)} download · ${nf.format(t.aiFailed)} AI`} tone={t.aiFailed + t.failedDownloads ? 'danger' : undefined} />
        <Tile icon={Database} label="Database" value={formatBytes(t.mongoBytes)} hint="Bodies up to 8 KB" />
        <Tile icon={HardDrive} label="R2" value={formatBytes(t.r2Bytes + t.attachmentBytes)} hint={`${nf.format(t.attachments)} attachments`} />
      </section>

      <div className="grid items-start gap-6 lg:grid-cols-2 lg:gap-3">
        <section className="space-y-3">
          <h2 className="text-lg font-semibold tracking-tight text-[var(--color-ink-primary)]">Mailboxes</h2>
          {stats.mailboxes.length ? (
            <ul className="grid gap-3">
              {stats.mailboxes.map((m) => (
                <MailboxCard key={m.accountId} m={m} syncing={sync.isPending} onSync={() => sync.mutate(m.accountId)} />
              ))}
            </ul>
          ) : (
            <EmptyState icon={<Mail className="h-5 w-5" />} title="No Gmail connected" description="Connect a Gmail account to start downloading your mail." />
          )}
        </section>
        {t.stored ? <ProtectedPdfs onOpen={setOpenId} /> : null}
      </div>

      <BillFinder onOpen={setOpenId} />
      <AllMail stats={stats} onOpen={setOpenId} />
      <MailDrawer id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
