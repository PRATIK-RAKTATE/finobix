import { useId, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, CheckCircle2, Mail, Pencil, Trash2, X } from 'lucide-react';
import { institutionName } from '@finobix/constants';
import type { TransactionDirection } from '@finobix/contracts';
import { CaptureImage } from '../components/CaptureImage';
import { SourceMail } from '../components/mail/SourceMail';
import { useToast } from '../components/Toast';
import {
  AiChip,
  CategoryBadge,
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  FINOBIX_INPUT_CLASS,
  FINOBIX_PRIMARY_BTN_CLASS,
  FINOBIX_SECONDARY_BTN_CLASS,
  FINOBIX_SELECT_CLASS,
  PageHeader,
  Skeleton,
  SourceChip,
} from '../components/ui';
import { api, ApiClientError, type ApiTransaction } from '../lib/api';
import { useCategoryList, CHANNEL_LABELS } from '../lib/categories';
import { formatIstDateTime, isoToIstInputs, istInputsToIso } from '../lib/date';
import { formatSignedTxAmount, paiseToRupeeInput, parseRupeesToPaise } from '../lib/money';
import { invalidateFinanceQueries, useNeedsReviewTransactions } from '../lib/queries';

function ReviewItemCard({ tx }: { tx: ApiTransaction }) {
  const categories = useCategoryList();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const baseId = useId();

  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showMail, setShowMail] = useState(false);

  const [categoryId, setCategoryId] = useState(tx.categoryId);
  const [counterparty, setCounterparty] = useState(tx.counterparty ?? '');
  const [direction, setDirection] = useState<TransactionDirection>(tx.direction);
  const [amountInput, setAmountInput] = useState(tx.amountPaise ? paiseToRupeeInput(tx.amountPaise) : '');
  const ist = isoToIstInputs(tx.occurredAt);
  const [dateInput, setDateInput] = useState(ist.date);
  const [timeInput, setTimeInput] = useState(ist.time);
  const [note, setNote] = useState(tx.note ?? '');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const patchMutation = useMutation({
    mutationFn: (patch: Parameters<typeof api.patchTransaction>[1]) => api.patchTransaction(tx.id, patch),
    onSuccess: async (_updated, variables) => {
      await invalidateFinanceQueries(queryClient);
      setEditing(false);
      toast({
        title: variables.status === 'confirmed' ? 'Transaction confirmed' : 'Changes saved',
        variant: 'success',
      });
    },
    onError: (err) => {
      if (err instanceof ApiClientError) {
        setFieldErrors(err.fieldErrors);
        setFormError(err.detail);
      } else {
        setFormError('Could not update transaction.');
      }
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.deleteTransaction(tx.id),
    onSuccess: async () => {
      await invalidateFinanceQueries(queryClient);
      setConfirmDelete(false);
      toast({ title: 'Item removed', variant: 'info' });
    },
    onError: (err) => {
      setConfirmDelete(false);
      toast({
        title: 'Delete failed',
        description: err instanceof ApiClientError ? err.detail : 'Could not delete item.',
        variant: 'error',
      });
    },
  });

  const submitPatch = (confirmAfterSave: boolean) => {
    setFieldErrors({});
    setFormError(null);

    if (!editing) {
      patchMutation.mutate({ status: 'confirmed' });
      return;
    }

    // A foreign payment may stay without its rupee amount.
    const parsed = tx.foreignAmount && tx.amountPaise === 0 && !amountInput.trim() ? null : parseRupeesToPaise(amountInput);
    if (parsed && !parsed.ok) {
      setFieldErrors({ amountPaise: parsed.error });
      return;
    }
    if (!dateInput) {
      setFieldErrors({ occurredAt: 'Select a date.' });
      return;
    }

    patchMutation.mutate({
      categoryId,
      counterparty: counterparty.trim() ? counterparty.trim() : null,
      direction,
      ...(parsed ? { amountPaise: parsed.paise } : {}),
      occurredAt: istInputsToIso(dateInput, timeInput),
      note: note.trim() ? note.trim() : null,
      ...(confirmAfterSave ? { status: 'confirmed' as const } : {}),
    });
  };

  return (
    <>
      <article className="finobix-card overflow-hidden">
        <div className="grid gap-5 p-5 lg:grid-cols-12">
          {tx.captureId && tx.source === 'image' ? (
            <div className="lg:col-span-4">
              <CaptureImage captureId={tx.captureId} />
            </div>
          ) : null}

          <div className={showMail ? 'lg:col-span-6' : tx.captureId && tx.source === 'image' ? 'lg:col-span-8' : 'lg:col-span-12'}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <SourceChip source={tx.source} />
                  {tx.categorySource === 'ai' ? <AiChip /> : null}
                  <CategoryBadge categoryId={tx.categoryId} />
                </div>
                <h2 className="mt-2.5 text-lg font-semibold tracking-tight text-[var(--color-ink-primary)]">
                  {tx.counterparty ||
                    (tx.institution ? institutionName(tx.institution) : 'Extracted transaction')}
                </h2>
                <p className="text-xs text-[var(--color-ink-secondary)]">
                  {formatIstDateTime(tx.occurredAt)} · {CHANNEL_LABELS[tx.channel] ?? tx.channel}
                  {tx.institution ? ` · ${institutionName(tx.institution)}` : ''}
                  {tx.accountLast4 ? ` •••• ${tx.accountLast4}` : ''}
                </p>
              </div>
              <p
                className={`font-num text-[24px] font-medium tracking-tight ${
                  tx.direction === 'debit'
                    ? 'text-[var(--color-ink-primary)]'
                    : 'text-[var(--color-positive-text)]'
                }`}
              >
                {formatSignedTxAmount(tx)}
              </p>
            </div>

            {tx.note && !editing ? (
              <p className="mt-3 rounded-[8px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] px-3 py-2 text-xs text-[var(--color-ink-secondary)]">
                Note: {tx.note}
              </p>
            ) : null}

            {formError ? (
              <div
                role="alert"
                className="mt-3 rounded-[8px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2 text-xs text-[var(--color-danger-text)]"
              >
                {formError}
              </div>
            ) : null}

            {editing ? (
              <div className="mt-4 space-y-3 rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor={`${baseId}-counterparty`}
                      className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                    >
                      Merchant / Counterparty
                    </label>
                    <input
                      id={`${baseId}-counterparty`}
                      type="text"
                      value={counterparty}
                      onChange={(e) => setCounterparty(e.target.value)}
                      className={`mt-1 ${FINOBIX_INPUT_CLASS}`}
                    />
                    {fieldErrors.counterparty ? (
                      <p className="mt-1 text-xs text-[var(--color-danger-text)]">{fieldErrors.counterparty}</p>
                    ) : null}
                  </div>
                  <div>
                    <label
                      htmlFor={`${baseId}-category`}
                      className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                    >
                      Category
                    </label>
                    <select
                      id={`${baseId}-category`}
                      value={categoryId}
                      onChange={(e) => setCategoryId(e.target.value)}
                      className={`mt-1 ${FINOBIX_SELECT_CLASS}`}
                    >
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-4">
                  <div>
                    <label
                      htmlFor={`${baseId}-direction`}
                      className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                    >
                      Direction
                    </label>
                    <select
                      id={`${baseId}-direction`}
                      value={direction}
                      onChange={(e) => setDirection(e.target.value as TransactionDirection)}
                      className={`mt-1 ${FINOBIX_SELECT_CLASS}`}
                    >
                      <option value="debit">Spent</option>
                      <option value="credit">Received</option>
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor={`${baseId}-amount`}
                      className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                    >
                      {tx.foreignAmount ? 'Rupees charged (₹)' : 'Amount (₹)'}
                    </label>
                    <input
                      id={`${baseId}-amount`}
                      type="text"
                      inputMode="decimal"
                      value={amountInput}
                      onChange={(e) => setAmountInput(e.target.value)}
                      className={`font-num mt-1 ${FINOBIX_INPUT_CLASS}`}
                    />
                    {fieldErrors.amountPaise ? (
                      <p className="mt-1 text-xs text-[var(--color-danger-text)]">{fieldErrors.amountPaise}</p>
                    ) : null}
                  </div>
                  <div>
                    <label
                      htmlFor={`${baseId}-date`}
                      className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                    >
                      Date (IST)
                    </label>
                    <input
                      id={`${baseId}-date`}
                      type="date"
                      value={dateInput}
                      onChange={(e) => setDateInput(e.target.value)}
                      className={`mt-1 ${FINOBIX_INPUT_CLASS}`}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`${baseId}-time`}
                      className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                    >
                      Time (IST)
                    </label>
                    <input
                      id={`${baseId}-time`}
                      type="time"
                      value={timeInput}
                      onChange={(e) => setTimeInput(e.target.value)}
                      className={`mt-1 ${FINOBIX_INPUT_CLASS}`}
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor={`${baseId}-note`}
                    className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  >
                    Note
                  </label>
                  <input
                    id={`${baseId}-note`}
                    type="text"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    maxLength={500}
                    placeholder="Optional note…"
                    className={`mt-1 ${FINOBIX_INPUT_CLASS}`}
                  />
                </div>
              </div>
            ) : null}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-faded)] pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditing((v) => !v)}
                  className={FINOBIX_SECONDARY_BTN_CLASS}
                >
                  {editing ? (
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {editing ? 'Cancel edit' : 'Edit'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex h-[38px] items-center gap-1.5 rounded-[8px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 text-xs font-semibold uppercase tracking-[0.04em] text-[var(--color-danger-text)] transition hover:opacity-85"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Discard
                </button>
                {tx.source === 'email' ? (
                  <button
                    type="button"
                    aria-expanded={showMail}
                    aria-controls={`${baseId}-mail`}
                    onClick={() => setShowMail((v) => !v)}
                    className={FINOBIX_SECONDARY_BTN_CLASS}
                  >
                    <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                    {showMail ? 'Hide mail' : 'View mail'}
                  </button>
                ) : null}
              </div>

              <div className="flex items-center gap-2">
                {editing ? (
                  <button
                    type="button"
                    disabled={patchMutation.isPending}
                    onClick={() => submitPatch(false)}
                    className={FINOBIX_SECONDARY_BTN_CLASS}
                  >
                    Save draft
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={patchMutation.isPending}
                  onClick={() => submitPatch(true)}
                  className="inline-flex h-[38px] items-center gap-1.5 rounded-[8px] bg-[#20294C] px-4 text-xs font-semibold uppercase tracking-[0.04em] text-white shadow-control transition hover:bg-[#0A2D67] disabled:opacity-50 dark:bg-white dark:text-[#20294C]"
                >
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  {patchMutation.isPending ? 'Confirming…' : editing ? 'Save & Confirm' : 'Confirm'}
                </button>
              </div>
            </div>
          </div>

          {showMail ? (
            <section
              id={`${baseId}-mail`}
              aria-label="Source email"
              className="min-w-0 border-t border-[var(--color-border-faded)] pt-5 lg:col-span-6 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0"
            >
              <SourceMail transactionId={tx.id} />
            </section>
          ) : null}
        </div>
      </article>

      <ConfirmDialog
        open={confirmDelete}
        title="Discard extracted item?"
        description="This will permanently remove this unconfirmed transaction."
        confirmLabel="Discard"
        destructive
        isPending={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setConfirmDelete(false)}
      />
    </>
  );
}

export function ReviewPage() {
  const reviewQuery = useNeedsReviewTransactions();
  const items = reviewQuery.data?.items ?? [];

  return (
    <div className="finobix-page-in space-y-6">
      <PageHeader
        eyebrow="Verification Queue"
        title="Needs review"
        subtitle="AI-extracted receipts, pasted text, and merchant emails awaiting confirmation"
        action={
          <Link to="/add" className={FINOBIX_SECONDARY_BTN_CLASS}>
            Upload receipt or text
          </Link>
        }
      />

      {reviewQuery.isError ? (
        <ErrorBanner
          title="Could not load review queue"
          message={
            reviewQuery.error instanceof ApiClientError ? reviewQuery.error.detail : 'Failed to load items.'
          }
          onRetry={() => void reviewQuery.refetch()}
        />
      ) : reviewQuery.isLoading ? (
        <div className="space-y-4">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<CheckCircle2 className="h-6 w-6 text-[#42C251]" />}
          title="All caught up!"
          description="There are no transactions waiting for review right now."
          action={
            <Link to="/transactions" className={FINOBIX_PRIMARY_BTN_CLASS}>
              View statement
            </Link>
          }
        />
      ) : (
        <div className="space-y-4">
          {items.map((tx) => (
            <ReviewItemCard key={tx.id} tx={tx} />
          ))}
        </div>
      )}
    </div>
  );
}
