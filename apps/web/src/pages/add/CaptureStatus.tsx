import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { LazyTransactionDrawer } from '../../components/LazyTransactionDrawer';
import { ErrorBanner, FINOBIX_SECONDARY_BTN_CLASS } from '../../components/ui';
import { api, ApiClientError, type ApiCapture, type ApiTransaction } from '../../lib/api';
import { invalidateFinanceQueries, queryKeys } from '../../lib/queries';
import { SavedTransaction } from './SavedTransaction';

const TONES = {
  neutral: 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-ink-primary)] shadow-subtle',
  success: 'border-[#42C251]/45 bg-[#42C251]/10 text-[var(--color-ink-primary)]',
  warning: 'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]',
  danger: 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]',
};

function Notice({
  tone,
  icon,
  title,
  children,
  actions,
}: {
  tone: keyof typeof TONES;
  icon: ReactNode;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className={`flex items-start gap-3 rounded-[12px] border p-4 ${TONES[tone]}`}>
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{title}</p>
        <div className="mt-0.5 break-words text-sm">{children}</div>
        {actions ? <div className="mt-3 flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}

/** Follows one receipt or message until it has been read, then shows the payment found in it. */
export function CaptureStatus({
  captureId,
  onEnterManually,
  onReuseText,
}: {
  captureId: string;
  onEnterManually: () => void;
  /** Puts the text back in the box after it could not be read. */
  onReuseText?: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const ref = useRef<HTMLDivElement | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [deleted, setDeleted] = useState(false);

  const captureQuery = useQuery({
    queryKey: queryKeys.capture(captureId),
    queryFn: () => api.getCapture(captureId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return !status || status === 'pending' || status === 'processing' ? 2000 : false;
    },
  });
  const capture = captureQuery.data;
  const status = capture?.status;
  const transactionId = capture?.transactionId ?? null;

  const txKey = ['transaction', transactionId] as const;
  const txQuery = useQuery({
    queryKey: txKey,
    queryFn: () => api.getTransaction(transactionId!),
    enabled: status === 'done' && transactionId !== null && !deleted,
  });

  useEffect(() => {
    if (status === 'done') void invalidateFinanceQueries(queryClient);
    if (status === 'done' || status === 'failed' || status === 'no_transaction') {
      void queryClient.invalidateQueries({ queryKey: queryKeys.captures });
    }
  }, [status, queryClient]);

  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, [captureId]);

  const manualButton = (
    <button type="button" onClick={onEnterManually} className={FINOBIX_SECONDARY_BTN_CLASS}>
      Enter manually
    </button>
  );
  const text = capture?.text;
  const retryActions = (
    <>
      {text && onReuseText ? (
        <button type="button" onClick={() => onReuseText(text)} className={FINOBIX_SECONDARY_BTN_CLASS}>
          Edit text and retry
        </button>
      ) : null}
      {manualButton}
    </>
  );

  const content = () => {
    if (captureQuery.isError) {
      return (
        <ErrorBanner
          title="Could not check progress"
          message={
            captureQuery.error instanceof ApiClientError ? captureQuery.error.detail : 'Please try again in a moment.'
          }
          onRetry={() => void captureQuery.refetch()}
        />
      );
    }
    if (!capture || status === 'pending' || status === 'processing' || (status === 'done' && txQuery.isLoading)) {
      return (
        <Notice
          tone="neutral"
          icon={<Loader2 className="h-5 w-5 animate-spin text-[var(--color-ink-secondary)]" aria-hidden="true" />}
          title="Reading the details…"
        >
          <span className="text-[var(--color-ink-secondary)]">
            You can leave this page. The payment will appear in your transactions.
          </span>
        </Notice>
      );
    }
    if (status === 'done') {
      if (deleted) {
        return (
          <Notice tone="neutral" icon={<CheckCircle2 className="h-5 w-5" aria-hidden="true" />} title="Transaction deleted">
            It is no longer in your transactions.
          </Notice>
        );
      }
      if (txQuery.data) {
        return (
          <SavedTransaction
            title="Added to your transactions. Check that it is right."
            transaction={txQuery.data}
            onOpen={() => setDrawerOpen(true)}
          />
        );
      }
      return (
        <Notice
          tone="success"
          icon={<CheckCircle2 className="h-5 w-5 text-[var(--color-positive-text)]" aria-hidden="true" />}
          title="Transaction added"
          actions={
            <Link to="/transactions" className={FINOBIX_SECONDARY_BTN_CLASS}>
              See transactions
            </Link>
          }
        >
          Open it in your transactions to check or correct it.
        </Notice>
      );
    }
    if (status === 'no_transaction') {
      return (
        <Notice
          tone="warning"
          icon={<AlertTriangle className="h-5 w-5" aria-hidden="true" />}
          title={capture.error ? 'Transaction not saved' : 'No payment found'}
          actions={retryActions}
        >
          {capture.error || 'We could not find an amount or a payment in this. Nothing was added.'}
        </Notice>
      );
    }
    return (
      <Notice
        tone="danger"
        icon={<XCircle className="h-5 w-5" aria-hidden="true" />}
        title="Could not read this"
        actions={retryActions}
      >
        Nothing was added.{capture.error ? ` Reason: ${capture.error}` : ''}
      </Notice>
    );
  };

  return (
    <div ref={ref} className="scroll-my-24">
      {/* Solid behind the tinted notices, so the page dots do not show through. */}
      <div role="status" className="rounded-[12px] bg-[var(--color-surface)]">
        {content()}
      </div>
      <LazyTransactionDrawer
        transaction={drawerOpen && !deleted ? (txQuery.data ?? null) : null}
        onClose={() => setDrawerOpen(false)}
        onUpdated={(tx: ApiTransaction) => queryClient.setQueryData(txKey, tx)}
        onDeleted={() => {
          setDrawerOpen(false);
          setDeleted(true);
        }}
      />
    </div>
  );
}

const PILLS: Record<ApiCapture['status'], { label: string; className: string }> = {
  pending: { label: 'Waiting', className: 'bg-[var(--color-surface-muted)] text-[var(--color-ink-secondary)]' },
  processing: { label: 'Reading', className: 'bg-[var(--color-surface-muted)] text-[var(--color-ink-primary)]' },
  done: { label: 'Added', className: 'bg-[#42C251]/15 text-[var(--color-positive-text)]' },
  no_transaction: {
    label: 'Not added',
    className: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]',
  },
  failed: { label: 'Failed', className: 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]' },
};

export function CaptureStatusPill({ status }: { status: ApiCapture['status'] }) {
  const { label, className } = PILLS[status];
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-[4px] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] ${className}`}
    >
      {label}
    </span>
  );
}
