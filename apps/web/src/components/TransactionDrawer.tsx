import { useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, Repeat, Trash2, X } from 'lucide-react';
import { institutionName } from '@finobix/constants';
import type { TransactionDirection } from '@finobix/contracts';
import { api, ApiClientError, type ApiCategoryRule, type ApiTransaction } from '../lib/api';
import { CHANNEL_LABELS, categoryLabel, useCategoryList } from '../lib/categories';
import { formatIstDateTime, isoToIstInputs, istInputsToIso } from '../lib/date';
import { formatPaise, formatForeign, formatSignedTxAmount, paiseToRupeeInput, parseRupeesToPaise } from '../lib/money';
import { invalidateFinanceQueries, queryKeys } from '../lib/queries';
import { CaptureImage } from './CaptureImage';
import { SourceMail } from './mail/SourceMail';
import { useToast } from './Toast';
import { TransactionLinks } from './TransactionLinks';
import {
  AiChip,
  CategoryBadge,
  ConfirmDialog,
  FINOBIX_INPUT_CLASS,
  FINOBIX_PRIMARY_BTN_CLASS,
  FINOBIX_SECONDARY_BTN_CLASS,
  FINOBIX_SELECT_CLASS,
  FINOBIX_TEXTAREA_CLASS,
  SourceChip,
  StatusBadge,
} from './ui';

async function fetchMatchingCounterpartyTransactions(matchValue: string): Promise<ApiTransaction[]> {
  const normalized = matchValue.trim().toLowerCase();
  if (!normalized) return [];

  const matched: ApiTransaction[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page += 1) {
    const res = await api.getTransactions({ search: matchValue.trim(), limit: 100, cursor });
    for (const item of res.items) {
      if (item.counterparty?.trim().toLowerCase() === normalized) {
        matched.push(item);
      }
    }
    if (!res.pagination.hasMore || !res.pagination.nextCursor) break;
    cursor = res.pagination.nextCursor;
  }
  return matched;
}

async function patchTransactionsInBatches(ids: string[], categoryId: string): Promise<number> {
  let updated = 0;
  const BATCH_SIZE = 5;
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const chunk = ids.slice(i, i + BATCH_SIZE);
    await Promise.all(
      chunk.map(async (id) => {
        await api.patchTransaction(id, { categoryId });
        updated += 1;
      }),
    );
  }
  return updated;
}

/** The email the payment was read from, loaded only when asked for. */
function ViewMail({ transactionId }: { transactionId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Source email" className="space-y-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={FINOBIX_SECONDARY_BTN_CLASS}>
        {open ? 'Hide mail' : 'View mail'}
      </button>
      {open ? <SourceMail transactionId={transactionId} /> : null}
    </section>
  );
}

export function TransactionDrawer({
  transaction,
  onClose,
  onUpdated,
  onDeleted,
}: {
  transaction: ApiTransaction | null;
  onClose: () => void;
  onUpdated?: (tx: ApiTransaction) => void;
  onDeleted?: (id: string) => void;
}) {
  const categories = useCategoryList();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const ruleBaseId = useId();

  const [categoryId, setCategoryId] = useState('');
  const [counterparty, setCounterparty] = useState('');
  const [note, setNote] = useState('');
  const [direction, setDirection] = useState<TransactionDirection>('debit');
  const [amountInput, setAmountInput] = useState('');
  const [dateInput, setDateInput] = useState('');
  const [timeInput, setTimeInput] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const [alwaysApplyRule, setAlwaysApplyRule] = useState(true);
  const [applyToPast, setApplyToPast] = useState(true);
  const [ruleNotice, setRuleNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!transaction) return;
    setCategoryId(transaction.categoryId);
    setCounterparty(transaction.counterparty ?? '');
    setNote(transaction.note ?? '');
    setDirection(transaction.direction);
    setAmountInput(transaction.amountPaise ? paiseToRupeeInput(transaction.amountPaise) : '');
    const ist = isoToIstInputs(transaction.occurredAt);
    setDateInput(ist.date);
    setTimeInput(ist.time);
    setFieldErrors({});
    setFormError(null);
    setConfirmDeleteOpen(false);
    setAlwaysApplyRule(true);
    setApplyToPast(true);
    setRuleNotice(null);
  }, [transaction]);

  useEffect(() => {
    if (!transaction) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [transaction]);

  useEffect(() => {
    if (!transaction || confirmDeleteOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [transaction, confirmDeleteOpen, onClose]);

  const matchTarget = (counterparty.trim() || transaction?.counterparty?.trim() || '').trim();

  const matchingQuery = useQuery({
    queryKey: ['transactions', 'matching-counterparty', matchTarget.toLowerCase()],
    queryFn: () => fetchMatchingCounterpartyTransactions(matchTarget),
    enabled: Boolean(transaction && matchTarget.length >= 2),
    staleTime: 15_000,
  });

  const rulesQuery = useQuery({
    queryKey: queryKeys.categoryRules,
    queryFn: async (): Promise<{ supported: boolean; rules: ApiCategoryRule[] }> => {
      try {
        const rules = await api.getCategoryRules();
        return { supported: true, rules };
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          return { supported: false, rules: [] };
        }
        throw err;
      }
    },
    enabled: Boolean(transaction),
    retry: false,
  });

  const existingRule = useMemo(() => {
    if (!matchTarget || !rulesQuery.data?.rules) return null;
    const lower = matchTarget.toLowerCase();
    return rulesQuery.data.rules.find((r) => r.matchValue.trim().toLowerCase() === lower) ?? null;
  }, [matchTarget, rulesQuery.data]);

  const pastMatches = useMemo(() => {
    if (!transaction || !matchingQuery.data) return [];
    return matchingQuery.data.filter((item) => item.id !== transaction.id);
  }, [matchingQuery.data, transaction]);

  const pastDifferentCount = useMemo(
    () => pastMatches.filter((item) => item.categoryId !== categoryId).length,
    [pastMatches, categoryId],
  );

  const canEditCore = Boolean(
    transaction &&
      (transaction.source === 'manual' ||
        transaction.status === 'needs_review' ||
        transaction.confirmedBy === 'auto' ||
        transaction.foreignAmount),
  );

  const patchMutation = useMutation({
    mutationFn: ({
      patch,
    }: {
      patch: Parameters<typeof api.patchTransaction>[1];
      closeOnSuccess?: boolean;
    }) => api.patchTransaction(transaction!.id, patch),
    onSuccess: async (updated, variables) => {
      await invalidateFinanceQueries(queryClient);
      onUpdated?.(updated);
      toast({ title: 'Transaction updated', variant: 'success' });
      if (variables.closeOnSuccess) {
        onClose();
      }
    },
    onError: (err) => {
      if (err instanceof ApiClientError) {
        setFieldErrors(err.fieldErrors);
        setFormError(err.detail);
      } else {
        setFormError('Could not save changes.');
      }
    },
  });

  const applyRuleMutation = useMutation({
    mutationFn: async () => {
      if (!transaction || !matchTarget) {
        return { ruleSaved: false, ruleSupported: true, updatedPastCount: 0, currentUpdated: null as ApiTransaction | null };
      }

      setRuleNotice(null);

      let currentUpdated: ApiTransaction | null = null;
      const counterpartyChanged = counterparty.trim() !== (transaction.counterparty ?? '').trim();
      if (transaction.categoryId !== categoryId || (counterpartyChanged && counterparty.trim())) {
        currentUpdated = await api.patchTransaction(transaction.id, {
          categoryId,
          ...(counterpartyChanged && counterparty.trim() ? { counterparty: counterparty.trim() } : {}),
        });
      }

      let ruleSaved = false;
      let ruleSupported = true;
      let updatedPastCount = 0;

      if (alwaysApplyRule) {
        try {
          const res = await api.upsertCategoryRule({
            matchValue: matchTarget,
            categoryId,
            applyToExisting: applyToPast,
          });
          ruleSaved = true;
          updatedPastCount = res.updatedCount;
        } catch (err) {
          if (err instanceof ApiClientError && err.status === 404) {
            ruleSupported = false;
          } else {
            throw err;
          }
        }
      }

      if (applyToPast && (!alwaysApplyRule || !ruleSupported)) {
        const toUpdate = pastMatches.filter((item) => item.categoryId !== categoryId).map((item) => item.id);
        if (toUpdate.length > 0) {
          updatedPastCount = await patchTransactionsInBatches(toUpdate, categoryId);
        }
      }

      return { ruleSaved, ruleSupported, updatedPastCount, currentUpdated };
    },
    onSuccess: async (result) => {
      await invalidateFinanceQueries(queryClient);
      await queryClient.invalidateQueries({ queryKey: queryKeys.categoryRules });
      await queryClient.invalidateQueries({ queryKey: ['transactions', 'matching-counterparty'] });
      if (result.currentUpdated) {
        onUpdated?.(result.currentUpdated);
      }

      const catName = categoryLabel(categoryId);
      if (result.ruleSaved) {
        toast({
          title: `Always categorized as ${catName}`,
          description:
            result.updatedPastCount > 0
              ? `Saved rule for “${matchTarget}” and updated ${result.updatedPastCount} past ${result.updatedPastCount === 1 ? 'transaction' : 'transactions'}.`
              : `Future payments matching “${matchTarget}” will be categorized as ${catName}.`,
          variant: 'success',
        });
        onClose();
      } else if (!result.ruleSupported) {
        const msg =
          result.updatedPastCount > 0
            ? `Updated ${result.updatedPastCount} past ${result.updatedPastCount === 1 ? 'transaction' : 'transactions'} to ${catName}. Future auto-rule endpoint (POST /v1/category-rules) is pending backend implementation.`
            : 'Future auto-rule endpoint (POST /v1/category-rules) is not active on the server yet.';
        setRuleNotice(msg);
        toast({
          title: result.updatedPastCount > 0 ? `Updated ${result.updatedPastCount} past transactions` : 'Rule pending backend',
          description: result.updatedPastCount > 0 ? `All existing entries set to ${catName}.` : msg,
          variant: result.updatedPastCount > 0 ? 'success' : 'info',
        });
        if (result.updatedPastCount > 0) {
          onClose();
        }
      } else {
        toast({
          title:
            result.updatedPastCount > 0
              ? `Updated ${result.updatedPastCount} past ${result.updatedPastCount === 1 ? 'transaction' : 'transactions'}`
              : 'All matching past transactions already use this category',
          description: result.updatedPastCount > 0 ? `Set to ${catName}.` : undefined,
          variant: 'success',
        });
        onClose();
      }
    },
    onError: (err) => {
      toast({
        title: 'Could not apply category rule',
        description: err instanceof ApiClientError ? err.detail : 'Request failed.',
        variant: 'error',
      });
    },
  });

  const removeRuleMutation = useMutation({
    mutationFn: (ruleId: string) => api.deleteCategoryRule(ruleId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.categoryRules });
      toast({ title: 'Auto-categorization rule removed', variant: 'info' });
    },
    onError: (err) => {
      toast({
        title: 'Could not remove rule',
        description: err instanceof ApiClientError ? err.detail : 'Request failed.',
        variant: 'error',
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.deleteTransaction(transaction!.id),
    onSuccess: async () => {
      const deletedId = transaction!.id;
      await invalidateFinanceQueries(queryClient);
      toast({ title: 'Transaction deleted', variant: 'info' });
      setConfirmDeleteOpen(false);
      onDeleted?.(deletedId);
      onClose();
    },
    onError: (err) => {
      setConfirmDeleteOpen(false);
      toast({
        title: 'Delete failed',
        description: err instanceof ApiClientError ? err.detail : 'Could not delete transaction.',
        variant: 'error',
      });
    },
  });

  if (!transaction) return null;

  const handleCategoryChange = (nextCat: string) => {
    setCategoryId(nextCat);
    setFieldErrors({});
    setFormError(null);
    setRuleNotice(null);
    patchMutation.mutate({ patch: { categoryId: nextCat }, closeOnSuccess: false });
  };

  const handleSaveDetails = (e: React.FormEvent, alsoConfirm = false) => {
    e.preventDefault();
    setFieldErrors({});
    setFormError(null);

    const patch: Parameters<typeof api.patchTransaction>[1] = {
      categoryId,
      counterparty: counterparty.trim() ? counterparty.trim() : null,
      note: note.trim() ? note.trim() : null,
    };

    if (canEditCore) {
      // A foreign payment may stay without its rupee amount.
      const noRupees = !!transaction.foreignAmount && transaction.amountPaise === 0 && !amountInput.trim();
      const parsed = noRupees ? null : parseRupeesToPaise(amountInput);
      if (parsed && !parsed.ok) {
        setFieldErrors({ amountPaise: parsed.error });
        return;
      }
      if (!dateInput) {
        setFieldErrors({ occurredAt: 'Select a valid date.' });
        return;
      }
      patch.direction = direction;
      if (parsed) patch.amountPaise = parsed.paise;
      patch.occurredAt = istInputsToIso(dateInput, timeInput);
    }

    if (alsoConfirm && transaction.status === 'needs_review') {
      patch.status = 'confirmed';
    }

    patchMutation.mutate({ patch, closeOnSuccess: true });
  };

  const accountSummary = [
    transaction.institution ? institutionName(transaction.institution) : null,
    transaction.accountKind !== 'unknown' ? transaction.accountKind.toUpperCase() : null,
    transaction.accountLast4 ? `•••• ${transaction.accountLast4}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const selectedCategoryName = categoryLabel(categoryId);
  const canApplyRuleAction = Boolean(matchTarget && (alwaysApplyRule || applyToPast));

  const applyButtonLabel = (() => {
    if (applyRuleMutation.isPending) return 'Applying…';
    if (alwaysApplyRule && applyToPast) {
      return pastDifferentCount > 0 ? `Save rule & update ${pastDifferentCount} past` : 'Save rule & update all';
    }
    if (alwaysApplyRule) return 'Always use this category';
    if (applyToPast) {
      return pastDifferentCount > 0 ? `Update ${pastDifferentCount} past` : 'Update past transactions';
    }
    return 'Select an option';
  })();

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-50 flex justify-end bg-[#20294C]/35 backdrop-blur-xs"
        onClick={onClose}
      >
        <aside
          role="dialog"
          aria-modal="true"
          aria-labelledby="drawer-tx-title"
          className="flex h-dvh w-full max-w-lg flex-col border-l border-[var(--color-border-faded)] bg-[var(--color-surface)] shadow-card"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-start justify-between border-b border-[var(--color-border-faded)] px-6 py-5">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <SourceChip source={transaction.source} />
                {transaction.categorySource === 'ai' ? <AiChip /> : null}
                <StatusBadge status={transaction.status} />
              </div>
              <h2
                id="drawer-tx-title"
                className="mt-2.5 text-lg font-semibold tracking-tight text-[var(--color-ink-primary)]"
              >
                {transaction.counterparty ||
                  (transaction.institution ? institutionName(transaction.institution) : 'Transaction')}
              </h2>
              <p
                className={`font-num mt-0.5 text-[28px] leading-tight font-medium tracking-tight ${
                  transaction.direction === 'debit'
                    ? 'text-[var(--color-ink-primary)]'
                    : 'text-[var(--color-positive-text)]'
                }`}
              >
                {formatSignedTxAmount(transaction)}
              </p>
              {transaction.foreignAmount && transaction.amountPaise > 0 ? (
                <p className="text-xs text-[var(--color-ink-secondary)]">{formatForeign(transaction.foreignAmount)}</p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] p-2 text-[var(--color-ink-secondary)] shadow-subtle transition hover:border-[var(--color-border-focus)] hover:text-[var(--color-ink-primary)]"
              aria-label="Close drawer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Body */}
          <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
            {transaction.source === 'image' && transaction.captureId ? (
              <div>
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                  Receipt image
                </p>
                <CaptureImage captureId={transaction.captureId} />
              </div>
            ) : null}

            <TransactionLinks key={transaction.id} transaction={transaction} onUpdated={onUpdated} />

            {transaction.source === 'email' ? <ViewMail key={`mail-${transaction.id}`} transactionId={transaction.id} /> : null}

            <form id="drawer-edit-form" onSubmit={(e) => handleSaveDetails(e, false)} className="space-y-4">
              {formError ? (
                <div
                  role="alert"
                  className="rounded-[8px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--color-danger-text)]"
                >
                  {formError}
                </div>
              ) : null}

              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="drawer-category"
                >
                  Category <span className="font-normal lowercase text-[var(--color-ink-soft)]">(saves immediately)</span>
                </label>
                <select
                  id="drawer-category"
                  value={categoryId}
                  onChange={(e) => handleCategoryChange(e.target.value)}
                  disabled={patchMutation.isPending || applyRuleMutation.isPending}
                  className={`mt-1.5 ${FINOBIX_SELECT_CLASS}`}
                >
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.label}
                    </option>
                  ))}
                </select>
                {fieldErrors.categoryId ? (
                  <p className="mt-1 text-xs text-[var(--color-danger-text)]">{fieldErrors.categoryId}</p>
                ) : null}
              </div>

              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="drawer-counterparty"
                >
                  Merchant / Counterparty
                </label>
                <input
                  id="drawer-counterparty"
                  type="text"
                  value={counterparty}
                  onChange={(e) => setCounterparty(e.target.value)}
                  placeholder="e.g. Swiggy, HDFC Bank, phone number"
                  maxLength={120}
                  className={`mt-1.5 ${FINOBIX_INPUT_CLASS}`}
                />
                {fieldErrors.counterparty ? (
                  <p className="mt-1 text-xs text-[var(--color-danger-text)]">{fieldErrors.counterparty}</p>
                ) : null}
              </div>

              {/* Payee / Number Auto-Categorization & Bulk Past Recategorization */}
              {matchTarget ? (
                <div className="rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Repeat className="h-3.5 w-3.5 text-[#42C251]" aria-hidden="true" />
                      <span className="text-xs font-semibold text-[var(--color-ink-primary)]">
                        Rule for “{matchTarget}”
                      </span>
                    </div>
                    {existingRule ? (
                      <div className="flex items-center gap-1.5">
                        <CategoryBadge categoryId={existingRule.categoryId} />
                        <button
                          type="button"
                          disabled={removeRuleMutation.isPending}
                          onClick={() => removeRuleMutation.mutate(existingRule.id)}
                          className="rounded-[6px] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)]"
                        >
                          Remove
                        </button>
                      </div>
                    ) : null}
                  </div>

                  <div className="mt-3 space-y-2.5">
                    <label
                      htmlFor={`${ruleBaseId}-future`}
                      className="flex cursor-pointer items-start gap-2.5 text-xs text-[var(--color-ink-primary)]"
                    >
                      <input
                        id={`${ruleBaseId}-future`}
                        type="checkbox"
                        checked={alwaysApplyRule}
                        onChange={(e) => setAlwaysApplyRule(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 rounded accent-[#20294C]"
                      />
                      <span>
                        Always categorize future payments from this person/number as{' '}
                        <strong className="font-semibold">{selectedCategoryName}</strong>
                      </span>
                    </label>

                    <label
                      htmlFor={`${ruleBaseId}-past`}
                      className="flex cursor-pointer items-start gap-2.5 text-xs text-[var(--color-ink-primary)]"
                    >
                      <input
                        id={`${ruleBaseId}-past`}
                        type="checkbox"
                        checked={applyToPast}
                        onChange={(e) => setApplyToPast(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 rounded accent-[#20294C]"
                      />
                      <span>
                        Also update all old matching transactions{' '}
                        <span className="text-[var(--color-ink-secondary)]">
                          {matchingQuery.isLoading
                            ? '(checking…)'
                            : pastMatches.length === 0
                              ? '(no other past entries found)'
                              : pastDifferentCount > 0
                                ? `(${pastDifferentCount} to update of ${pastMatches.length} past)`
                                : `(all ${pastMatches.length} past already match)`}
                        </span>
                      </span>
                    </label>
                  </div>

                  {ruleNotice ? (
                    <p className="mt-2.5 rounded-[8px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-3 py-2 text-[11px] leading-relaxed text-[var(--color-warning-text)]">
                      {ruleNotice}
                    </p>
                  ) : null}

                  <div className="mt-3 flex items-center justify-end">
                    <button
                      type="button"
                      disabled={!canApplyRuleAction || applyRuleMutation.isPending}
                      onClick={() => applyRuleMutation.mutate()}
                      className={FINOBIX_SECONDARY_BTN_CLASS}
                    >
                      {applyRuleMutation.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Repeat className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {applyButtonLabel}
                    </button>
                  </div>
                </div>
              ) : null}

              {canEditCore ? (
                <div className="space-y-4 rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                        Direction
                      </span>
                      <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-[8px] bg-[var(--color-surface-pill)] p-1">
                        {(['debit', 'credit'] as const).map((dir) => (
                          <button
                            key={dir}
                            type="button"
                            onClick={() => setDirection(dir)}
                            className={`h-[32px] rounded-[6px] text-xs font-semibold transition ${
                              direction === dir
                                ? 'bg-[#20294C] text-white shadow-control dark:bg-white dark:text-[#20294C]'
                                : 'text-[var(--color-ink-secondary)] hover:text-[var(--color-ink-primary)]'
                            }`}
                          >
                            {dir === 'debit' ? 'Spent' : 'Received'}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <label
                        className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                        htmlFor="drawer-amount"
                      >
                        {transaction.foreignAmount ? 'Rupees charged by your bank (₹)' : 'Amount (₹)'}
                      </label>
                      <input
                        id="drawer-amount"
                        type="text"
                        inputMode="decimal"
                        value={amountInput}
                        onChange={(e) => setAmountInput(e.target.value)}
                        className={`font-num mt-1.5 ${FINOBIX_INPUT_CLASS}`}
                      />
                      {fieldErrors.amountPaise ? (
                        <p className="mt-1 text-xs text-[var(--color-danger-text)]">{fieldErrors.amountPaise}</p>
                      ) : null}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label
                        className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                        htmlFor="drawer-date"
                      >
                        Date (IST)
                      </label>
                      <input
                        id="drawer-date"
                        type="date"
                        value={dateInput}
                        onChange={(e) => setDateInput(e.target.value)}
                        className={`mt-1.5 ${FINOBIX_INPUT_CLASS}`}
                      />
                    </div>
                    <div>
                      <label
                        className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                        htmlFor="drawer-time"
                      >
                        Time (IST)
                      </label>
                      <input
                        id="drawer-time"
                        type="time"
                        value={timeInput}
                        onChange={(e) => setTimeInput(e.target.value)}
                        className={`mt-1.5 ${FINOBIX_INPUT_CLASS}`}
                      />
                    </div>
                  </div>
                  {fieldErrors.occurredAt ? (
                    <p className="text-xs text-[var(--color-danger-text)]">{fieldErrors.occurredAt}</p>
                  ) : null}
                </div>
              ) : null}

              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="drawer-note"
                >
                  Note
                </label>
                <textarea
                  id="drawer-note"
                  rows={3}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={500}
                  placeholder="Add a personal note…"
                  className={`mt-1.5 ${FINOBIX_TEXTAREA_CLASS}`}
                />
                {fieldErrors.note ? (
                  <p className="mt-1 text-xs text-[var(--color-danger-text)]">{fieldErrors.note}</p>
                ) : null}
              </div>
            </form>

            {/* Metadata */}
            <div className="overflow-hidden rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)]">
              <div className="border-b border-[var(--color-border-faded)] px-4 py-2.5">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                  Record details
                </h3>
              </div>
              <dl className="divide-y divide-[var(--color-border-faded)] text-xs">
                <div className="flex justify-between gap-4 px-4 py-2.5">
                  <dt className="text-[var(--color-ink-secondary)]">Occurred at (IST)</dt>
                  <dd className="font-medium text-[var(--color-ink-primary)]">
                    {formatIstDateTime(transaction.occurredAt)}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 px-4 py-2.5">
                  <dt className="text-[var(--color-ink-secondary)]">Account</dt>
                  <dd className="font-medium text-[var(--color-ink-primary)]">{accountSummary || '—'}</dd>
                </div>
                <div className="flex justify-between gap-4 px-4 py-2.5">
                  <dt className="text-[var(--color-ink-secondary)]">Channel</dt>
                  <dd className="font-medium text-[var(--color-ink-primary)]">
                    {CHANNEL_LABELS[transaction.channel] ?? transaction.channel}
                  </dd>
                </div>
                {transaction.reference ? (
                  <div className="flex justify-between gap-4 px-4 py-2.5">
                    <dt className="text-[var(--color-ink-secondary)]">Reference</dt>
                    <dd className="font-mono text-[var(--color-ink-primary)]">{transaction.reference}</dd>
                  </div>
                ) : null}
                {transaction.balancePaise !== null ? (
                  <div className="flex justify-between gap-4 px-4 py-2.5">
                    <dt className="text-[var(--color-ink-secondary)]">Balance after</dt>
                    <dd className="font-num font-semibold text-[var(--color-ink-primary)]">
                      {formatPaise(transaction.balancePaise)}
                    </dd>
                  </div>
                ) : null}
                <div className="flex justify-between gap-4 px-4 py-2.5">
                  <dt className="text-[var(--color-ink-secondary)]">Category source</dt>
                  <dd className="capitalize text-[var(--color-ink-primary)]">{transaction.categorySource}</dd>
                </div>
              </dl>
            </div>
          </div>

          {/* Footer actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-faded)] px-6 py-4">
            <button
              type="button"
              onClick={() => setConfirmDeleteOpen(true)}
              className="inline-flex h-[38px] items-center gap-1.5 rounded-[8px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 text-xs font-semibold uppercase tracking-[0.04em] text-[var(--color-danger-text)] transition hover:opacity-85"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
            <div className="flex items-center gap-2">
              {transaction.status === 'needs_review' ? (
                <button
                  type="button"
                  disabled={patchMutation.isPending}
                  onClick={(e) => handleSaveDetails(e, true)}
                  className="inline-flex h-[40px] items-center gap-1.5 rounded-[8px] bg-[#42C251] px-4 text-[12px] font-semibold uppercase tracking-[0.04em] text-white transition hover:opacity-90 disabled:opacity-50"
                >
                  <Check className="h-4 w-4" />
                  Save &amp; Confirm
                </button>
              ) : null}
              <button
                type="submit"
                form="drawer-edit-form"
                disabled={patchMutation.isPending}
                className={FINOBIX_PRIMARY_BTN_CLASS}
              >
                {patchMutation.isPending ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </div>
        </aside>
      </div>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Delete transaction?"
        description="This will remove the transaction from your statement and monthly totals."
        confirmLabel="Delete transaction"
        destructive
        isPending={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setConfirmDeleteOpen(false)}
      />
    </>,
    document.body,
  );
}
