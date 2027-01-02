import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Clock, FileText, Loader2, ReceiptText } from 'lucide-react';
import { LazyTransactionDrawer } from '../../components/LazyTransactionDrawer';
import { useToast } from '../../components/Toast';
import { EmptyState, ErrorBanner, FINOBIX_SECONDARY_BTN_CLASS, SkeletonRows } from '../../components/ui';
import { api, ApiClientError, type ApiCapture, type ApiTransaction } from '../../lib/api';
import { formatIstDateTime } from '../../lib/date';
import { queryKeys } from '../../lib/queries';
import { CaptureStatusPill } from './CaptureStatus';

const FIRST_ROWS = 5;

const isWaiting = (cap: ApiCapture) => cap.status === 'pending' || cap.status === 'processing';

function rowMessage(cap: ApiCapture): { text: string; className: string } | null {
  if (cap.status === 'failed') {
    return {
      text: cap.error ? `Could not read this. Reason: ${cap.error}` : 'Could not read this.',
      className: 'text-[var(--color-danger-text)]',
    };
  }
  if (cap.status === 'no_transaction') {
    return { text: cap.error || 'No payment found.', className: 'text-[var(--color-warning-text)]' };
  }
  // An error on a waiting item means it is being tried again.
  if (isWaiting(cap) && cap.error) {
    return { text: 'Taking longer than usual. We will keep trying.', className: 'text-[var(--color-ink-secondary)]' };
  }
  return null;
}

/** Receipts and messages sent from this page, newest first. */
export function RecentCaptures() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [showAll, setShowAll] = useState(false);
  const [openTx, setOpenTx] = useState<ApiTransaction | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: queryKeys.captures,
    queryFn: () => api.getCaptures(),
    refetchInterval: (q) => (q.state.data?.some(isWaiting) ? 10_000 : false),
  });
  const captures = query.data ?? [];

  const open = async (transactionId: string) => {
    setOpeningId(transactionId);
    try {
      const tx = await queryClient.fetchQuery({
        queryKey: ['transaction', transactionId],
        queryFn: () => api.getTransaction(transactionId),
        staleTime: 0,
        retry: false,
      });
      setOpenTx(tx);
    } catch (err) {
      const gone = err instanceof ApiClientError && err.status === 404;
      toast({
        title: gone ? 'This transaction was deleted' : 'Could not open the transaction',
        description: gone ? undefined : 'Please try again.',
        variant: gone ? 'info' : 'error',
      });
    } finally {
      setOpeningId(null);
    }
  };

  return (
    <section className="space-y-3" aria-labelledby="recent-captures-title">
      <h2
        id="recent-captures-title"
        className="finobix-on-dots text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
      >
        Recent receipts and messages
      </h2>
      {query.isError && !query.data ? (
        <ErrorBanner
          title="Could not load recent items"
          message={query.error instanceof ApiClientError ? query.error.detail : 'Please try again.'}
          onRetry={() => void query.refetch()}
        />
      ) : query.isLoading ? (
        <SkeletonRows rows={3} />
      ) : captures.length === 0 ? (
        <EmptyState
          icon={<Clock className="h-5 w-5" aria-hidden="true" />}
          title="Nothing here yet"
          description="Receipts you upload and messages you paste will be listed here."
        />
      ) : (
        <>
          <ul className="finobix-card divide-y divide-[var(--color-border-faded)] overflow-hidden">
            {(showAll ? captures : captures.slice(0, FIRST_ROWS)).map((cap) => {
              const Icon = cap.kind === 'image' ? ReceiptText : FileText;
              const message = rowMessage(cap);
              const excerpt = cap.note || cap.text;
              const { transactionId } = cap;
              const body = (
                <>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-[var(--color-surface-subtle)] text-[var(--color-ink-secondary)]">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-semibold text-[var(--color-ink-primary)]">
                        {cap.kind === 'image' ? 'Receipt' : 'Pasted text'}
                      </span>
                      <CaptureStatusPill status={cap.status} />
                    </span>
                    <span className="mt-0.5 block text-xs text-[var(--color-ink-secondary)]">
                      {formatIstDateTime(cap.createdAt)}
                    </span>
                    {excerpt ? (
                      <span className="mt-1 line-clamp-2 break-words text-xs text-[var(--color-ink-secondary)]">
                        {excerpt}
                      </span>
                    ) : null}
                    {message ? (
                      <span className={`mt-1 block break-words text-xs ${message.className}`}>{message.text}</span>
                    ) : null}
                  </span>
                </>
              );
              return (
                <li key={cap.id}>
                  {cap.status === 'done' && transactionId ? (
                    <button
                      type="button"
                      disabled={openingId !== null}
                      onClick={() => void open(transactionId)}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-[var(--color-surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
                    >
                      {body}
                      <span className="sr-only">View transaction</span>
                      {openingId === transactionId ? (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--color-ink-soft)]" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-4 w-4 shrink-0 text-[var(--color-ink-soft)]" aria-hidden="true" />
                      )}
                    </button>
                  ) : (
                    <div className="flex items-start gap-3 px-4 py-3">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
          {captures.length > FIRST_ROWS ? (
            <div className="text-center">
              <button type="button" onClick={() => setShowAll(!showAll)} className={FINOBIX_SECONDARY_BTN_CLASS}>
                {showAll ? 'Show fewer' : 'Show more'}
              </button>
            </div>
          ) : null}
        </>
      )}

      <LazyTransactionDrawer
        transaction={openTx}
        onClose={() => setOpenTx(null)}
        onUpdated={(tx) => {
          setOpenTx(tx);
          queryClient.setQueryData(['transaction', tx.id], tx);
        }}
        onDeleted={() => setOpenTx(null)}
      />
    </section>
  );
}
