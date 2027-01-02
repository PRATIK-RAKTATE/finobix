import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Copy,
  EyeOff,
  Inbox,
  Mail,
  Plus,
  RefreshCw,
  type LucideIcon,
} from 'lucide-react';
import { EmailsSection } from '../components/EmailsSection';
import { FullMailbox, useMailStats } from '../components/mail/FullMailbox';
import { useToast } from '../components/Toast';
import { LazyTransactionDrawer } from '../components/LazyTransactionDrawer';
import {
  EmptyState,
  ErrorBanner,
  FINOBIX_PRIMARY_BTN_CLASS,
  FINOBIX_SECONDARY_BTN_CLASS,
  PageHeader,
  Skeleton,
  SkeletonCard,
  SkeletonRows,
  SkeletonTiles,
} from '../components/ui';
import { api, ApiClientError, type ApiEmailAccount, type ApiTransaction } from '../lib/api';
import { formatIstDate, formatIstDateTime, formatRelativeTime } from '../lib/date';
import { invalidateFinanceQueries, queryKeys } from '../lib/queries';
import { lazyPart } from '../lib/pages';

const nf = new Intl.NumberFormat('en-IN');
const AiCallDrawer = lazyPart('ai-call', () => import('./AiActivityPage').then((m) => m.DetailDrawer));

const DAY_MS = 24 * 60 * 60 * 1000;

function StatTile({
  icon: Icon,
  label,
  value,
  hint,
  tone = 'neutral',
}: {
  icon: LucideIcon;
  label: string;
  value: number | null;
  hint: string;
  tone?: 'neutral' | 'positive' | 'warning' | 'danger';
}) {
  const valueClass =
    tone === 'positive'
      ? 'text-[var(--color-positive-text)]'
      : tone === 'danger' && value
        ? 'text-[var(--color-danger-text)]'
        : tone === 'warning' && value
          ? 'text-[var(--color-warning-text)]'
          : 'text-[var(--color-ink-primary)]';
  return (
    <div className="finobix-card p-4">
      <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{label}</span>
      </div>
      {value === null ? (
        <Skeleton className="mt-2.5 h-7 w-16" />
      ) : (
        <p className={`font-num mt-2.5 text-[22px] font-medium ${valueClass}`}>{nf.format(value)}</p>
      )}
      <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">{hint}</p>
    </div>
  );
}

/** Share of the time from the sync floor to now that has been read, 0–100. */
function syncPercent(acc: ApiEmailAccount): number | null {
  const p = acc.syncProgress;
  if (!p) return null;
  const from = Date.parse(p.from);
  if (!p.syncedThrough) return 0;
  const through = Date.parse(p.syncedThrough);
  const span = Date.now() - from;
  if (span <= 0) return 100;
  // Within a day of now counts as caught up: the 2-minute worker keeps it there.
  if (Date.now() - through < DAY_MS) return 100;
  return Math.max(0, Math.min(100, Math.round(((through - from) / span) * 100)));
}

function MailboxCard({
  acc,
  onSync,
  syncDisabled,
}: {
  acc: ApiEmailAccount;
  onSync: () => void;
  syncDisabled: boolean;
}) {
  const isSyncing = acc.syncStatus === 'syncing';
  const isError = acc.syncStatus === 'error' || acc.status === 'error';
  const pct = syncPercent(acc);
  const failedFetch = acc.syncProgress?.failedMessages ?? 0;
  const last = acc.lastSyncResult;
  const caughtUp = pct === 100;

  return (
    <li className="finobix-card space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Mail className="h-4 w-4 text-[#42C251]" aria-hidden="true" />
            <span className="truncate font-semibold text-[var(--color-ink-primary)]">{acc.email}</span>
            <span
              className={`inline-flex items-center gap-1 rounded-[4px] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] ${
                isSyncing
                  ? 'bg-[var(--color-surface-pill)] text-[var(--color-ink-primary)]'
                  : isError
                    ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
                    : 'bg-[#42C251]/15 text-[var(--color-positive-text)]'
              }`}
            >
              {isSyncing ? <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" /> : null}
              {isSyncing ? 'Syncing…' : isError ? 'Sync error' : acc.status}
            </span>
          </div>
          <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
            Connected {formatIstDate(acc.createdAt)} · Last sync:{' '}
            {acc.lastSyncedAt ? (
              <span title={formatIstDateTime(acc.lastSyncedAt)}>{formatRelativeTime(acc.lastSyncedAt)}</span>
            ) : (
              'never'
            )}
          </p>
        </div>
        <button
          type="button"
          disabled={isSyncing || syncDisabled}
          onClick={onSync}
          className={FINOBIX_SECONDARY_BTN_CLASS}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} aria-hidden="true" />
          Sync now
        </button>
      </div>

      {acc.syncProgress ? (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
            <span className="text-[var(--color-ink-secondary)]">
              Reading mail from{' '}
              <span className="font-semibold text-[var(--color-ink-primary)]">
                {formatIstDate(acc.syncProgress.from)}
              </span>{' '}
              →{' '}
              <span className="font-semibold text-[var(--color-ink-primary)]">
                {acc.syncProgress.syncedThrough
                  ? caughtUp
                    ? 'today'
                    : formatIstDate(acc.syncProgress.syncedThrough)
                  : 'not started'}
              </span>
            </span>
            <span className="font-num font-semibold text-[var(--color-ink-primary)]">
              {caughtUp ? 'Up to date' : `${pct}% read`}
            </span>
          </div>
          <div
            className="h-2 overflow-hidden rounded-full bg-[var(--color-surface-pill)]"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct ?? 0}
            aria-label={`Mailbox history read for ${acc.email}`}
          >
            <div
              className={`h-full rounded-full transition-all ${isSyncing ? 'animate-pulse' : ''} bg-[#42C251]`}
              style={{ width: `${pct ?? 0}%` }}
            />
          </div>
        </div>
      ) : null}

      <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
        <div className="rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3">
          <dt className="text-[var(--color-ink-secondary)]">New in last sync</dt>
          <dd className="font-num mt-1 text-base font-semibold text-[var(--color-ink-primary)]">
            {last?.scanned !== undefined ? nf.format(last.scanned) : '—'}
          </dd>
        </div>
        <div className="rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3">
          <dt className="text-[var(--color-ink-secondary)]">Saved by rules</dt>
          <dd className="font-num mt-1 text-base font-semibold text-[var(--color-ink-primary)]">
            {last?.transactions !== undefined ? nf.format(last.transactions) : '—'}
          </dd>
        </div>
        <div className="rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3">
          <dt className="text-[var(--color-ink-secondary)]">Sent to AI</dt>
          <dd className="font-num mt-1 text-base font-semibold text-[var(--color-ink-primary)]">
            {last?.queuedForAi !== undefined ? nf.format(last.queuedForAi) : '—'}
          </dd>
        </div>
        <div
          className={`rounded-[10px] border p-3 ${
            failedFetch
              ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)]'
              : 'border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)]'
          }`}
        >
          <dt className={failedFetch ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-ink-secondary)]'}>
            Couldn&apos;t fetch
          </dt>
          <dd
            className={`font-num mt-1 text-base font-semibold ${
              failedFetch ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-ink-primary)]'
            }`}
            title="Messages Gmail would not return. They are retried on every sync."
          >
            {acc.syncProgress ? nf.format(failedFetch) : '—'}
          </dd>
        </div>
      </dl>

      {acc.lastSyncError ? (
        <div className="flex items-start gap-2 rounded-[10px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 text-xs text-[var(--color-danger-text)]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{acc.lastSyncError}</span>
        </div>
      ) : null}
    </li>
  );
}

export function MailsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [openAiCallId, setOpenAiCallId] = useState<string | null>(null);
  const [openTx, setOpenTx] = useState<ApiTransaction | null>(null);

  // Return from Google OAuth (?gmail=connected | ?gmail=error).
  useEffect(() => {
    const gmailParam = searchParams.get('gmail');
    if (!gmailParam) return;
    if (gmailParam === 'connected') {
      toast({ title: 'Gmail connected', description: 'Sync started in the background.', variant: 'success' });
      void queryClient.invalidateQueries({ queryKey: queryKeys.emailAccounts });
      void invalidateFinanceQueries(queryClient);
    } else if (gmailParam === 'error') {
      toast({
        title: 'Gmail connection failed',
        description: searchParams.get('reason') || 'Authorization was cancelled or failed.',
        variant: 'error',
      });
    }
    const next = new URLSearchParams(searchParams);
    next.delete('gmail');
    next.delete('reason');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, toast, queryClient]);

  const accountsQuery = useQuery({
    queryKey: queryKeys.emailAccounts,
    queryFn: () => api.getEmailAccounts(),
    retry: false,
    refetchInterval: (query) => (query.state.data?.some((a) => a.syncStatus === 'syncing') ? 3000 : 15_000),
  });
  const notConfigured =
    accountsQuery.error instanceof ApiClientError && accountsQuery.error.code === 'EMAIL_NOT_CONFIGURED';
  const accounts = accountsQuery.data ?? [];

  // Counts over every captured email; one row is enough to get them.
  const countsQuery = useQuery({
    queryKey: ['emails', 'counts'],
    queryFn: () => api.getEmails({ limit: 1 }),
    refetchInterval: 15_000,
  });
  const c = countsQuery.data?.counts;

  const connectMutation = useMutation({
    mutationFn: () => api.createGmailOauthUrl('/mails'),
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (err) => {
      toast({
        title:
          err instanceof ApiClientError && err.code === 'EMAIL_NOT_CONFIGURED'
            ? "Gmail connection isn't set up on this server"
            : 'Could not start Gmail sign-in',
        description: err instanceof ApiClientError ? err.detail : 'Request failed.',
        variant: 'error',
      });
    },
  });

  const syncMutation = useMutation({
    mutationFn: (id: string) => api.syncEmailAccount(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.emailAccounts });
      toast({ title: 'Sync started', variant: 'info' });
    },
    onError: (err) => {
      toast({
        title: 'Sync failed',
        description: err instanceof ApiClientError ? err.detail : 'Could not start a sync.',
        variant: 'error',
      });
    },
  });

  const openTransaction = async (txId: string) => {
    try {
      setOpenTx(await api.getTransaction(txId));
    } catch {
      toast({ title: 'Transaction not found', description: 'It may have been deleted.', variant: 'info' });
    }
  };

  // The full-mailbox store, when the server runs it (404 otherwise).
  const fullStats = useMailStats();

  const failedFetchTotal = accounts.reduce((n, a) => n + (a.syncProgress?.failedMessages ?? 0), 0);
  const v = (n: number | undefined) => (c ? (n ?? 0) : null);

  return (
    <div className="finobix-page-in space-y-6">
      <PageHeader
        eyebrow="Gmail sync"
        title="Mails"
        subtitle="How much of your mail Finobix has read, what it saved, and what failed."
        action={
          notConfigured ? null : (
            <button
              type="button"
              disabled={connectMutation.isPending}
              onClick={() => connectMutation.mutate()}
              className={FINOBIX_PRIMARY_BTN_CLASS}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {connectMutation.isPending
                ? 'Opening Google…'
                : accounts.length > 0
                  ? 'Connect another Gmail'
                  : 'Connect Gmail'}
            </button>
          )
        }
      />

      {fullStats.isError ? (
        <ErrorBanner
          title="Could not load your stored mail"
          message={fullStats.error instanceof ApiClientError ? fullStats.error.detail : 'Something went wrong. Please try again.'}
          onRetry={() => void fullStats.refetch()}
        />
      ) : null}

      {fullStats.isLoading ? (
        // Which of the two layouts below is right is not known yet.
        <div className="space-y-6">
          <SkeletonTiles count={6} className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" />
          <div className="space-y-3">
            <Skeleton className="h-5 w-28" />
            <div className="grid gap-3 lg:grid-cols-2"><SkeletonCard lines={6} /></div>
          </div>
          <SkeletonRows rows={6} />
        </div>
      ) : fullStats.data ? (
        <>
          <FullMailbox stats={fullStats.data} mailFrom={accounts[0]?.syncProgress?.from} />
          <details className="finobix-card group p-5">
            <summary className="cursor-pointer list-none text-base font-semibold text-[var(--color-ink-primary)]">
              Bank &amp; receipt sync <span className="text-xs font-normal text-[var(--color-ink-secondary)]">· turns finance mail into transactions · click to open</span>
            </summary>
            <div className="mt-5 space-y-6">
            {countsQuery.isError ? (
              <ErrorBanner
                title="Could not load email totals"
                message={countsQuery.error instanceof Error ? countsQuery.error.message : 'Could not load email counts.'}
                onRetry={() => void countsQuery.refetch()}
              />
            ) : (
              <section aria-label="Email totals to date" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
                <StatTile icon={Inbox} label="Captured" value={v(c?.total)} hint="Financial emails read to date" />
                <StatTile
                  icon={CheckCircle2}
                  label="Saved"
                  value={c ? c.parsed + c.ai_done : null}
                  hint={c ? `${nf.format(c.parsed)} by rules · ${nf.format(c.ai_done)} by AI` : 'Turned into transactions'}
                  tone="positive"
                />
                <StatTile icon={Bot} label="Waiting for AI" value={v(c?.pending_ai)} hint="Queued, read soon" />
                <StatTile icon={Copy} label="Duplicates" value={v(c?.duplicate)} hint="Already recorded from SMS or another mail" />
                <StatTile icon={EyeOff} label="Not saved" value={v(c?.ignored)} hint="No transaction in the mail" tone="warning" />
                <StatTile
                  icon={AlertTriangle}
                  label="Failed"
                  value={c ? c.failed + failedFetchTotal : null}
                  hint={
                    c
                      ? `${nf.format(c.failed)} couldn't be read · ${nf.format(failedFetchTotal)} couldn't be fetched`
                      : 'Could not be read or fetched'
                  }
                  tone="danger"
                />
              </section>
            )}

            <section className="space-y-3">
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-[var(--color-ink-primary)]">Mailboxes</h2>
                <p className="finobix-on-dots mt-0.5 text-xs text-[var(--color-ink-secondary)]">
                  Read-only. Each mailbox is synced every 2 minutes. To add another, use “Connect another Gmail” and pick
                  the other Google account; disconnect a mailbox in Settings.
                </p>
              </div>
              {notConfigured ? (
                <div className="flex items-start gap-2.5 rounded-[10px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-3.5 text-xs text-[var(--color-warning-text)]">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Gmail connection isn&apos;t set up on this server.</span>
                </div>
              ) : accountsQuery.isError ? (
                <ErrorBanner
                  title="Could not load mailboxes"
                  message={accountsQuery.error instanceof ApiClientError ? accountsQuery.error.detail : 'Request failed.'}
                  onRetry={() => void accountsQuery.refetch()}
                />
              ) : accountsQuery.isLoading ? (
                <div className="grid gap-3 lg:grid-cols-2"><SkeletonCard lines={5} /></div>
              ) : accounts.length === 0 ? (
                <EmptyState
                  icon={<Mail className="h-5 w-5" />}
                  title="No Gmail connected"
                  description="Connect a Gmail account to import bank alerts, card statements and receipts."
                />
              ) : (
                <ul className="grid gap-3 lg:grid-cols-2">
                  {accounts.map((acc) => (
                    <MailboxCard
                      key={acc.id}
                      acc={acc}
                      syncDisabled={syncMutation.isPending}
                      onSync={() => syncMutation.mutate(acc.id)}
                    />
                  ))}
                </ul>
              )}
            </section>

            <EmailsSection
              showMailboxSummary={false}
              onOpenAiCall={(id) => setOpenAiCallId(id)}
              onOpenTransaction={(txId) => void openTransaction(txId)}
              hasModalOpen={Boolean(openTx || openAiCallId)}
            />
            </div>
          </details>
        </>
      ) : (
        <>
        {countsQuery.isError ? (
          <ErrorBanner
            title="Could not load email totals"
            message={countsQuery.error instanceof Error ? countsQuery.error.message : 'Could not load email counts.'}
            onRetry={() => void countsQuery.refetch()}
          />
        ) : (
          <section aria-label="Email totals to date" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <StatTile icon={Inbox} label="Captured" value={v(c?.total)} hint="Financial emails read to date" />
            <StatTile
              icon={CheckCircle2}
              label="Saved"
              value={c ? c.parsed + c.ai_done : null}
              hint={c ? `${nf.format(c.parsed)} by rules · ${nf.format(c.ai_done)} by AI` : 'Turned into transactions'}
              tone="positive"
            />
            <StatTile icon={Bot} label="Waiting for AI" value={v(c?.pending_ai)} hint="Queued, read soon" />
            <StatTile icon={Copy} label="Duplicates" value={v(c?.duplicate)} hint="Already recorded from SMS or another mail" />
            <StatTile icon={EyeOff} label="Not saved" value={v(c?.ignored)} hint="No transaction in the mail" tone="warning" />
            <StatTile
              icon={AlertTriangle}
              label="Failed"
              value={c ? c.failed + failedFetchTotal : null}
              hint={
                c
                  ? `${nf.format(c.failed)} couldn't be read · ${nf.format(failedFetchTotal)} couldn't be fetched`
                  : 'Could not be read or fetched'
              }
              tone="danger"
            />
          </section>
        )}

        <section className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-[var(--color-ink-primary)]">Mailboxes</h2>
            <p className="finobix-on-dots mt-0.5 text-xs text-[var(--color-ink-secondary)]">
              Read-only. Each mailbox is synced every 2 minutes. To add another, use “Connect another Gmail” and pick
              the other Google account; disconnect a mailbox in Settings.
            </p>
          </div>
          {notConfigured ? (
            <div className="flex items-start gap-2.5 rounded-[10px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-3.5 text-xs text-[var(--color-warning-text)]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Gmail connection isn&apos;t set up on this server.</span>
            </div>
          ) : accountsQuery.isError ? (
            <ErrorBanner
              title="Could not load mailboxes"
              message={accountsQuery.error instanceof ApiClientError ? accountsQuery.error.detail : 'Request failed.'}
              onRetry={() => void accountsQuery.refetch()}
            />
          ) : accountsQuery.isLoading ? (
            <div className="grid gap-3 lg:grid-cols-2"><SkeletonCard lines={5} /></div>
          ) : accounts.length === 0 ? (
            <EmptyState
              icon={<Mail className="h-5 w-5" />}
              title="No Gmail connected"
              description="Connect a Gmail account to import bank alerts, card statements and receipts."
            />
          ) : (
            <ul className="grid gap-3 lg:grid-cols-2">
              {accounts.map((acc) => (
                <MailboxCard
                  key={acc.id}
                  acc={acc}
                  syncDisabled={syncMutation.isPending}
                  onSync={() => syncMutation.mutate(acc.id)}
                />
              ))}
            </ul>
          )}
        </section>

        <EmailsSection
          showMailboxSummary={false}
          onOpenAiCall={(id) => setOpenAiCallId(id)}
          onOpenTransaction={(txId) => void openTransaction(txId)}
          hasModalOpen={Boolean(openTx || openAiCallId)}
        />
        </>
      )}

      {openAiCallId ? (
        <Suspense fallback={null}>
          <AiCallDrawer.Component
            id={openAiCallId}
            onClose={() => setOpenAiCallId(null)}
            onOpenTransaction={(txId) => void openTransaction(txId)}
          />
        </Suspense>
      ) : null}
      <LazyTransactionDrawer transaction={openTx} onClose={() => setOpenTx(null)} onUpdated={setOpenTx} />
    </div>
  );
}
