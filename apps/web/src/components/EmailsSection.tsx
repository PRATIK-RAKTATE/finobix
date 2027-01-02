import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Bot, ExternalLink, Mail, RefreshCw, X } from 'lucide-react';
import {
  api,
  ApiClientError,
  type ApiEmail,
  type ApiEmailAccount,
  type ApiEmailDetail,
  type EmailCounts,
  type EmailStatus,
} from '../lib/api';
import { formatIstDateTime, formatRelativeTime } from '../lib/date';
import { formatSignedTxAmount } from '../lib/money';
import { queryKeys } from '../lib/queries';
import {
  CategoryBadge,
  EmptyState,
  ErrorBanner,
  FINOBIX_SECONDARY_BTN_CLASS,
  Skeleton,
  SkeletonRows,
  StatusBadge,
} from './ui';

const EMAIL_STATUS_ORDER: readonly EmailStatus[] = [
  'pending_ai',
  'ai_done',
  'parsed',
  'duplicate',
  'ignored',
  'failed',
];

const EMAIL_STATUS_LABELS: Record<EmailStatus, string> = {
  pending_ai: 'Waiting for AI',
  ai_done: 'Read by AI',
  parsed: 'Read by rules',
  duplicate: 'Already recorded',
  ignored: 'Not saved',
  failed: 'Failed',
};

const EMAIL_STATUS_BADGE_CLASS: Record<EmailStatus, string> = {
  pending_ai: 'bg-[var(--color-surface-pill)] text-[var(--color-ink-primary)]',
  ai_done: 'bg-[#42C251]/15 text-[var(--color-positive-text)]',
  parsed: 'bg-[#42C251]/15 text-[var(--color-positive-text)]',
  duplicate: 'bg-[var(--color-surface-subtle)] text-[var(--color-ink-secondary)]',
  ignored: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]',
  failed: 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]',
};

function EmailStatusPill({ status }: { status: EmailStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded-[4px] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] ${EMAIL_STATUS_BADGE_CLASS[status]}`}
    >
      {EMAIL_STATUS_LABELS[status]}
    </span>
  );
}

function MailboxSyncSummary({
  accounts,
  isLoading,
  notConfigured,
  error,
  onRetry,
}: {
  accounts: ApiEmailAccount[] | undefined;
  isLoading: boolean;
  notConfigured: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  if (isLoading) {
    return <Skeleton className="h-12" />;
  }

  if (notConfigured) {
    return (
      <div className="rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] px-4 py-2.5 text-xs text-[var(--color-ink-secondary)]">
        Gmail mailbox sync isn&apos;t configured on this server.
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] finobix-tint-danger border border-[var(--color-danger-border)] px-4 py-2.5 text-xs text-[var(--color-danger-text)]">
        <span>Could not load connected mailbox status: {error}</span>
        <button type="button" onClick={onRetry} className="font-semibold underline">
          Retry
        </button>
      </div>
    );
  }

  if (!accounts || accounts.length === 0) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] px-4 py-2.5 text-xs text-[var(--color-ink-secondary)]">
        <span className="inline-flex items-center gap-2">
          <Mail className="h-3.5 w-3.5 text-[var(--color-ink-soft)]" aria-hidden="true" />
          No Gmail mailbox connected.
        </span>
        <Link to="/settings" className="font-semibold text-[var(--color-ink-primary)] hover:underline">
          Connect in Settings
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      {accounts.map((acc) => {
        const isSyncing = acc.syncStatus === 'syncing';
        const isSyncError = acc.syncStatus === 'error';
        const syncLabel = isSyncing ? 'Syncing…' : isSyncError ? 'Sync error' : 'Synced';
        return (
          <div
            key={acc.id}
            className="flex flex-wrap items-center gap-2.5 rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] px-3.5 py-2 text-xs shadow-subtle"
          >
            <Mail className="h-3.5 w-3.5 text-[#42C251]" aria-hidden="true" />
            <span className="font-semibold text-[var(--color-ink-primary)]">{acc.email}</span>
            <span
              className={`inline-flex items-center gap-1 rounded-[4px] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] ${
                isSyncing
                  ? 'bg-[var(--color-surface-pill)] text-[var(--color-ink-primary)]'
                  : isSyncError
                    ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
                    : 'bg-[#42C251]/15 text-[var(--color-positive-text)]'
              }`}
            >
              {isSyncing ? <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" /> : null}
              {syncLabel}
            </span>
            {acc.status !== 'connected' ? (
              <span className="rounded-[4px] bg-[var(--color-warning-bg)] px-2 py-0.5 text-[10px] font-semibold uppercase text-[var(--color-warning-text)]">
                {acc.status}
              </span>
            ) : null}
            <span className="text-[var(--color-ink-secondary)]">
              Last sync:{' '}
              {acc.lastSyncedAt ? (
                <span title={formatIstDateTime(acc.lastSyncedAt)}>
                  {formatRelativeTime(acc.lastSyncedAt)} ({formatIstDateTime(acc.lastSyncedAt)})
                </span>
              ) : (
                'Never'
              )}
            </span>
            {acc.lastSyncError ? (
              <span className="text-[var(--color-danger-text)]" title={acc.lastSyncError}>
                · {acc.lastSyncError}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function EmailResultCell({ email }: { email: ApiEmail }) {
  if (email.transaction) {
    return (
      <div className="min-w-0">
        <span
          className={`font-num font-semibold ${
            email.transaction.direction === 'debit'
              ? 'text-[var(--color-ink-primary)]'
              : 'text-[var(--color-positive-text)]'
          }`}
        >
          {formatSignedTxAmount(email.transaction)}
        </span>
        {email.transaction.counterparty ? (
          <span className="ml-1.5 text-xs text-[var(--color-ink-secondary)]">
            · {email.transaction.counterparty}
          </span>
        ) : null}
      </div>
    );
  }
  if (email.error) {
    return (
      <p
        className={`max-w-[280px] truncate text-xs ${
          email.status === 'failed'
            ? 'text-[var(--color-danger-text)]'
            : 'text-[var(--color-warning-text)]'
        }`}
        title={email.error}
      >
        {email.error}
      </p>
    );
  }
  return <span className="text-[var(--color-ink-soft)]">—</span>;
}

function EmailDrawer({
  id,
  hasOverlay,
  onClose,
  onOpenAiCall,
  onOpenTransaction,
}: {
  id: string | null;
  hasOverlay: boolean;
  onClose: () => void;
  onOpenAiCall: (aiCallId: string) => void;
  onOpenTransaction: (txId: string) => void;
}) {
  const q = useQuery({
    queryKey: ['email', id],
    queryFn: () => api.getEmail(id!),
    enabled: !!id,
  });

  useEffect(() => {
    if (!id || hasOverlay) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [id, hasOverlay, onClose]);

  if (!id) return null;
  const d: ApiEmailDetail | undefined = q.data;

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 bg-[#20294C]/35 backdrop-blur-xs"
        onClick={onClose}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="email-drawer-title"
        className="relative flex h-dvh w-full max-w-2xl flex-col overflow-hidden border-l border-[var(--color-border-faded)] bg-[var(--color-surface)] shadow-card"
      >
        <header className="flex items-start justify-between gap-3 border-b border-[var(--color-border-faded)] p-5">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
              Captured email
            </p>
            <h2
              id="email-drawer-title"
              className="mt-0.5 truncate text-lg font-semibold text-[var(--color-ink-primary)]"
            >
              {d ? d.subject || '(No subject)' : 'Loading…'}
            </h2>
            {d ? (
              <p className="mt-0.5 truncate text-xs text-[var(--color-ink-secondary)]">
                {d.sender} · {formatIstDateTime(d.receivedAt)} IST
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5 text-[var(--color-ink-secondary)] shadow-subtle hover:text-[var(--color-ink-primary)]"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="flex-1 space-y-6 overflow-y-auto p-5">
          {q.isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-20" />
              <Skeleton className="h-48" />
            </div>
          ) : q.isError ? (
            <ErrorBanner
              message={q.error instanceof Error ? q.error.message : 'Could not load this email.'}
              onRetry={() => void q.refetch()}
            />
          ) : d ? (
            <>
              <section className="space-y-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                  Status
                </h3>
                <div className="space-y-3 rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <EmailStatusPill status={d.status} />
                    {d.status === 'ai_done' && d.transaction?.status === 'needs_review' ? (
                      <StatusBadge status="needs_review" />
                    ) : null}
                  </div>

                  {d.error ? (
                    <p
                      className={`text-xs ${
                        d.status === 'failed'
                          ? 'text-[var(--color-danger-text)]'
                          : 'text-[var(--color-warning-text)]'
                      }`}
                    >
                      {d.error}
                    </p>
                  ) : null}

                  {d.transaction ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-faded)] pt-3">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span
                          className={`font-num font-semibold ${
                            d.transaction.direction === 'debit'
                              ? 'text-[var(--color-ink-primary)]'
                              : 'text-[var(--color-positive-text)]'
                          }`}
                        >
                          {formatSignedTxAmount(d.transaction)}
                        </span>
                        {d.transaction.counterparty ? (
                          <span className="text-[var(--color-ink-secondary)]">
                            {d.transaction.counterparty}
                          </span>
                        ) : null}
                        <CategoryBadge categoryId={d.transaction.categoryId} />
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenTransaction(d.transaction!.id)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-ink-primary)] hover:underline"
                      >
                        Open transaction <ExternalLink className="h-3 w-3" />
                      </button>
                    </div>
                  ) : null}

                  {d.aiCallId ? (
                    <div className="border-t border-[var(--color-border-faded)] pt-3">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenAiCall(d.aiCallId!);
                        }}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--color-ink-primary)] hover:underline"
                      >
                        <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                        Open AI call
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  ) : null}
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                  Email content (plain text)
                </h3>
                <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3.5 text-[12px] leading-relaxed text-[var(--color-ink-primary)]">
                  {d.body || '(empty body)'}
                </pre>
              </section>
            </>
          ) : null}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

export function EmailsSection({
  onOpenAiCall,
  onOpenTransaction,
  hasModalOpen = false,
  showMailboxSummary = true,
}: {
  onOpenAiCall: (aiCallId: string) => void;
  onOpenTransaction: (txId: string) => void;
  hasModalOpen?: boolean;
  /** The Mails page shows its own, fuller mailbox cards. */
  showMailboxSummary?: boolean;
}) {
  const [statusFilter, setStatusFilter] = useState<EmailStatus | ''>('');
  const [openEmailId, setOpenEmailId] = useState<string | null>(null);

  const accountsQuery = useQuery({
    queryKey: queryKeys.emailAccounts,
    queryFn: () => api.getEmailAccounts(),
    refetchInterval: 15_000,
    retry: false,
  });
  const gmailNotConfigured =
    accountsQuery.isError &&
    accountsQuery.error instanceof ApiClientError &&
    accountsQuery.error.code === 'EMAIL_NOT_CONFIGURED';

  const emailsQuery = useInfiniteQuery({
    queryKey: ['emails', statusFilter],
    queryFn: ({ pageParam }) =>
      api.getEmails({
        limit: 50,
        cursor: pageParam,
        status: statusFilter || undefined,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) =>
      last.pagination.hasMore ? (last.pagination.nextCursor ?? undefined) : undefined,
    refetchInterval: 15_000,
  });

  const items = emailsQuery.data?.pages.flatMap((p) => p.items) ?? [];
  const counts: EmailCounts | undefined = emailsQuery.data?.pages[0]?.counts;

  return (
    <section
      id="emails"
      className="space-y-4 border-t border-[var(--color-border-faded)] pt-6"
    >
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-[var(--color-ink-primary)]">Emails</h2>
        <p className="finobix-on-dots mt-0.5 text-xs text-[var(--color-ink-secondary)]">
          Every captured financial email from Gmail and how Finobix handled it.
        </p>
      </div>

      {showMailboxSummary ? <MailboxSyncSummary
        accounts={accountsQuery.data}
        isLoading={accountsQuery.isLoading}
        notConfigured={gmailNotConfigured}
        error={
          accountsQuery.isError && !gmailNotConfigured
            ? accountsQuery.error instanceof Error
              ? accountsQuery.error.message
              : 'Request failed.'
            : null
        }
        onRetry={() => void accountsQuery.refetch()}
      /> : null}

      {counts ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter emails by status">
          <button
            type="button"
            aria-pressed={statusFilter === ''}
            onClick={() => setStatusFilter('')}
            className={`inline-flex h-[32px] items-center gap-1.5 rounded-[8px] border px-3 text-xs font-semibold transition ${
              statusFilter === ''
                ? 'border-[#20294C] bg-[#20294C] text-white shadow-control dark:border-white dark:bg-white dark:text-[#20294C]'
                : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-ink-primary)] hover:border-[var(--color-border-focus)]'
            }`}
          >
            All
            <span className="font-num opacity-80">{counts.total}</span>
          </button>
          {EMAIL_STATUS_ORDER.map((status) => {
            const active = statusFilter === status;
            return (
              <button
                key={status}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter((prev) => (prev === status ? '' : status))}
                className={`inline-flex h-[32px] items-center gap-1.5 rounded-[8px] border px-3 text-xs font-semibold transition ${
                  active
                    ? 'border-[#20294C] bg-[#20294C] text-white shadow-control dark:border-white dark:bg-white dark:text-[#20294C]'
                    : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-ink-primary)] hover:border-[var(--color-border-focus)]'
                }`}
              >
                {EMAIL_STATUS_LABELS[status]}
                <span className="font-num opacity-80">{counts[status]}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {emailsQuery.isError ? (
        <ErrorBanner
          title="Could not load emails"
          message={
            emailsQuery.error instanceof Error
              ? emailsQuery.error.message
              : 'Failed to load captured emails.'
          }
          onRetry={() => void emailsQuery.refetch()}
        />
      ) : emailsQuery.isLoading ? (
        <SkeletonRows rows={6} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Mail className="h-5 w-5" />}
          title={statusFilter ? `No "${EMAIL_STATUS_LABELS[statusFilter]}" emails` : 'No captured emails yet'}
          description={
            statusFilter
              ? 'No emails match this status filter.'
              : 'Financial emails synced from your connected Gmail account will appear here with their processing status.'
          }
          action={
            statusFilter ? (
              <button type="button" onClick={() => setStatusFilter('')} className={FINOBIX_SECONDARY_BTN_CLASS}>
                Show all emails
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="finobix-card overflow-hidden">
          {/* Phone: one block per email instead of a table that scrolls sideways. */}
          <ul className="divide-y divide-[var(--color-border-faded)] md:hidden">
            {items.map((em) => (
              <li key={em.id} className="space-y-2 px-4 py-3">
                <button type="button" onClick={() => setOpenEmailId(em.id)} className="block w-full text-left">
                  <span className="block truncate text-xs text-[var(--color-ink-secondary)]">{formatIstDateTime(em.receivedAt)} · {em.sender}</span>
                  <span className="mt-0.5 line-clamp-2 text-sm font-medium text-[var(--color-ink-primary)]">{em.subject || '(No subject)'}</span>
                </button>
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <EmailStatusPill status={em.status} />
                  <EmailResultCell email={em} />
                </div>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                <tr>
                  <th className="whitespace-nowrap px-4 py-3">Received (IST)</th>
                  <th className="px-4 py-3">Sender</th>
                  <th className="px-4 py-3">Subject</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border-faded)]">
                {items.map((em) => (
                  <tr
                    key={em.id}
                    onClick={() => setOpenEmailId(em.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setOpenEmailId(em.id);
                      }
                    }}
                    tabIndex={0}
                    className="cursor-pointer transition hover:bg-[var(--color-surface-subtle)] focus-visible:bg-[var(--color-surface-subtle)] focus-visible:-outline-offset-2"
                  >
                    <td
                      className="whitespace-nowrap px-4 py-3 text-xs text-[var(--color-ink-secondary)]"
                      title={formatRelativeTime(em.receivedAt)}
                    >
                      {formatIstDateTime(em.receivedAt)}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className="block max-w-[180px] truncate font-medium text-[var(--color-ink-primary)]"
                        title={em.sender}
                      >
                        {em.sender}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className="block max-w-[240px] truncate text-[var(--color-ink-secondary)]"
                        title={em.subject ?? undefined}
                      >
                        {em.subject || (
                          <span className="italic text-[var(--color-ink-soft)]">(No subject)</span>
                        )}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <EmailStatusPill status={em.status} />
                        {em.status === 'ai_done' && em.transaction?.status === 'needs_review' ? (
                          <StatusBadge status="needs_review" />
                        ) : null}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <EmailResultCell email={em} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {emailsQuery.hasNextPage ? (
            <div className="border-t border-[var(--color-border-faded)] p-3 text-center">
              <button
                type="button"
                onClick={() => void emailsQuery.fetchNextPage()}
                disabled={emailsQuery.isFetchingNextPage}
                className={FINOBIX_SECONDARY_BTN_CLASS}
              >
                {emailsQuery.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </button>
            </div>
          ) : null}
        </div>
      )}

      <EmailDrawer
        id={openEmailId}
        hasOverlay={hasModalOpen}
        onClose={() => setOpenEmailId(null)}
        onOpenAiCall={onOpenAiCall}
        onOpenTransaction={onOpenTransaction}
      />
    </section>
  );
}
