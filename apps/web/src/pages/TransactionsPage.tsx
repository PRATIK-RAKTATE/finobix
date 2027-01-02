import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, Filter, PlusCircle, RotateCcw, Search } from 'lucide-react';
import { institutionName } from '@finobix/constants';
import type { TransactionDirection } from '@finobix/contracts';
import { TransactionDrawer } from '../components/TransactionDrawer';
import {
  AiChip,
  CategoryBadge,
  EmptyState,
  ErrorBanner,
  FINOBIX_INPUT_CLASS,
  FINOBIX_PRIMARY_BTN_CLASS,
  FINOBIX_SECONDARY_BTN_CLASS,
  FINOBIX_SELECT_CLASS,
  PageHeader,
  Skeleton,
  SourceChip,
  StatusBadge,
} from '../components/ui';
import { api, ApiClientError, type ApiAccountOption, type ApiTransaction, type ApiTransactionSource } from '../lib/api';
import { useCategoryList, SOURCE_LABELS } from '../lib/categories';
import {
  formatIstDate,
  formatIstTime,
  getCurrentMonthRange,
  getIstParts,
  getLast3MonthsRange,
  getLastMonthRange,
  nextDayYmd,
} from '../lib/date';
import { formatSignedTxAmount } from '../lib/money';
import { queryKeys } from '../lib/queries';

type PeriodPreset = 'this_month' | 'last_month' | 'last_3_months' | 'all' | 'custom';

const monthHeadingFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  month: 'long',
  year: 'numeric',
});

function getIstMonthHeading(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Transactions';
  return monthHeadingFormatter.format(d);
}

export function TransactionsPage() {
  const categories = useCategoryList();
  const [preset, setPreset] = useState<PeriodPreset>('this_month');
  const [customFrom, setCustomFrom] = useState(() => getCurrentMonthRange().from);
  const [customTo, setCustomTo] = useState(() => getIstParts().ymd);
  const [direction, setDirection] = useState<'' | TransactionDirection>('');
  const [categoryId, setCategoryId] = useState('');
  const [source, setSource] = useState<'' | ApiTransactionSource>('');
  const [selectedAccountKey, setSelectedAccountKey] = useState('');
  // Set by the dashboard's link to payments that are not counted yet.
  const [params, setParams] = useSearchParams();
  const status = params.get('status') === 'needs_review' ? 'needs_review' as const : undefined;
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedTx, setSelectedTx] = useState<ApiTransaction | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(searchInput.trim()), 300);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  // §6 upcoming endpoint: gracefully ignores 404 until implemented on server
  const accountsQuery = useQuery({
    queryKey: queryKeys.accounts,
    queryFn: async (): Promise<{ available: boolean; items: ApiAccountOption[] }> => {
      try {
        const items = await api.getAccounts();
        return { available: true, items };
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          return { available: false, items: [] };
        }
        throw err;
      }
    },
    retry: false,
  });

  const dateRange = useMemo(() => {
    if (preset === 'this_month') {
      const r = getCurrentMonthRange();
      return { from: r.from, to: r.to };
    }
    if (preset === 'last_month') {
      return getLastMonthRange();
    }
    if (preset === 'last_3_months') {
      return getLast3MonthsRange();
    }
    if (preset === 'custom') {
      return {
        from: customFrom || undefined,
        to: customTo ? nextDayYmd(customTo) : undefined,
      };
    }
    return { from: undefined, to: undefined };
  }, [preset, customFrom, customTo]);

  const selectedAccount = useMemo(() => {
    if (!selectedAccountKey || !accountsQuery.data?.items) return null;
    return (
      accountsQuery.data.items.find(
        (a) => `${a.institution ?? ''}::${a.accountLast4 ?? ''}` === selectedAccountKey,
      ) ?? null
    );
  }, [selectedAccountKey, accountsQuery.data]);

  const filterParams = useMemo(
    () => ({
      limit: 30,
      from: dateRange.from,
      to: dateRange.to,
      direction: direction || undefined,
      categoryId: categoryId || undefined,
      source: source || undefined,
      status,
      search: debouncedSearch || undefined,
      institution: selectedAccount?.institution ?? undefined,
      accountLast4: selectedAccount?.accountLast4 ?? undefined,
    }),
    [dateRange, direction, categoryId, source, status, debouncedSearch, selectedAccount],
  );

  const txQuery = useInfiniteQuery({
    queryKey: queryKeys.transactions(filterParams),
    queryFn: ({ pageParam }) => api.getTransactions({ ...filterParams, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) =>
      lastPage.pagination.hasMore && lastPage.pagination.nextCursor
        ? lastPage.pagination.nextCursor
        : undefined,
  });

  const transactions = useMemo(
    () => txQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [txQuery.data],
  );

  const groupedMonths = useMemo(() => {
    const map = new Map<string, ApiTransaction[]>();
    for (const tx of transactions) {
      const heading = getIstMonthHeading(tx.occurredAt);
      const list = map.get(heading);
      if (list) list.push(tx);
      else map.set(heading, [tx]);
    }
    return [...map.entries()];
  }, [transactions]);

  const hasActiveFilters = Boolean(
    preset !== 'this_month' || direction || categoryId || source || status || selectedAccountKey || debouncedSearch,
  );

  const resetFilters = () => {
    setPreset('this_month');
    setDirection('');
    setCategoryId('');
    setSource('');
    if (status) setParams({}, { replace: true });
    setSelectedAccountKey('');
    setSearchInput('');
    setDebouncedSearch('');
  };

  return (
    <div className="finobix-page-in space-y-5">
      <PageHeader
        eyebrow="Statement"
        title="Transactions"
        subtitle="Filterable expense and income ledger (IST)"
        action={
          <Link to="/add" className={FINOBIX_PRIMARY_BTN_CLASS}>
            <PlusCircle className="h-4 w-4" aria-hidden="true" />
            <span>Add entry</span>
          </Link>
        }
      />

      {/* Translucent Ledger Tray matching ui_reference */}
      <section aria-label="Transactions ledger" className="finobix-tray space-y-4 p-4 sm:p-6">
        {/* Search Bar */}
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--color-ink-soft)]"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Search merchant or counterparty"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search merchant, counterparty, or note…"
            className={`${FINOBIX_INPUT_CLASS} h-[44px] pl-10 text-[15px]`}
          />
        </div>

        {/* Period Presets & Reset */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Period presets">
            {(
              [
                ['this_month', 'This month'],
                ['last_month', 'Last month'],
                ['last_3_months', 'Last 3 months'],
                ['all', 'All time'],
                ['custom', 'Custom'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={preset === value}
                onClick={() => setPreset(value)}
                className={`h-[34px] rounded-[8px] border px-3 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
                  preset === value
                    ? 'border-[#20294C] bg-[#20294C] text-white shadow-control dark:border-white dark:bg-white dark:text-[#20294C]'
                    : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-ink-primary)] hover:border-[var(--color-border-focus)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={!hasActiveFilters}
            onClick={resetFilters}
            className={`inline-flex h-[34px] items-center gap-1.5 rounded-[8px] border px-3 text-xs font-semibold transition ${
              hasActiveFilters
                ? 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-ink-primary)] hover:border-[var(--color-border-focus)]'
                : 'cursor-default border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] text-[var(--color-ink-soft)]'
            }`}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Reset filters
          </button>
        </div>

        {/* Custom dates */}
        {preset === 'custom' ? (
          <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] p-3">
            <label className="flex items-center gap-2 text-xs font-semibold text-[var(--color-ink-secondary)]">
              From
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="h-[34px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-xs text-[var(--color-ink-primary)] focus:border-[var(--color-border-focus)] focus:outline-none"
              />
            </label>
            <label className="flex items-center gap-2 text-xs font-semibold text-[var(--color-ink-secondary)]">
              To (inclusive)
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="h-[34px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-xs text-[var(--color-ink-primary)] focus:border-[var(--color-border-focus)] focus:outline-none"
              />
            </label>
          </div>
        ) : null}

        {/* Dropdown Filters */}
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <select
            aria-label="Filter by direction"
            value={direction}
            onChange={(e) => setDirection(e.target.value as '' | TransactionDirection)}
            className={`${FINOBIX_SELECT_CLASS} h-[38px] text-xs`}
          >
            <option value="">All directions</option>
            <option value="debit">Spent (Debit)</option>
            <option value="credit">Received (Credit)</option>
          </select>

          <select
            aria-label="Filter by category"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className={`${FINOBIX_SELECT_CLASS} h-[38px] text-xs`}
          >
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by source"
            value={source}
            onChange={(e) => setSource(e.target.value as '' | ApiTransactionSource)}
            className={`${FINOBIX_SELECT_CLASS} h-[38px] text-xs`}
          >
            <option value="">All sources</option>
            {(Object.keys(SOURCE_LABELS) as ApiTransactionSource[]).map((key) => (
              <option key={key} value={key}>
                {SOURCE_LABELS[key]}
              </option>
            ))}
          </select>

          {accountsQuery.data?.available && accountsQuery.data.items.length > 0 ? (
            <div className="relative flex items-center">
              <Filter
                className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[var(--color-ink-soft)]"
                aria-hidden="true"
              />
              <select
                aria-label="Filter by account"
                value={selectedAccountKey}
                onChange={(e) => setSelectedAccountKey(e.target.value)}
                className={`${FINOBIX_SELECT_CLASS} h-[38px] pl-8 text-xs`}
              >
                <option value="">All accounts</option>
                {accountsQuery.data.items.map((acc, idx) => {
                  const key = `${acc.institution ?? ''}::${acc.accountLast4 ?? ''}`;
                  const label = [
                    acc.institution ? institutionName(acc.institution) : 'Unknown bank',
                    acc.accountLast4 ? `•••• ${acc.accountLast4}` : null,
                  ]
                    .filter(Boolean)
                    .join(' ');
                  return (
                    <option key={`${key}-${idx}`} value={key}>
                      {label}
                    </option>
                  );
                })}
              </select>
            </div>
          ) : null}
        </div>

        {/* Ledger Rows */}
        {txQuery.isError ? (
          <ErrorBanner
            title="Could not load transactions"
            message={
              txQuery.error instanceof ApiClientError ? txQuery.error.detail : 'Failed to load statement.'
            }
            onRetry={() => void txQuery.refetch()}
          />
        ) : txQuery.isLoading ? (
          <div className="space-y-2 rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] p-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        ) : transactions.length === 0 ? (
          <EmptyState
            icon={<ArrowLeftRight className="h-5 w-5" />}
            title="No transactions match these filters"
            description={
              hasActiveFilters
                ? 'Try widening the date range or clearing some filters.'
                : 'No transactions recorded in this period yet.'
            }
            action={
              hasActiveFilters ? (
                <button type="button" onClick={resetFilters} className={FINOBIX_SECONDARY_BTN_CLASS}>
                  Clear filters
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="space-y-4">
            {groupedMonths.map(([monthHeading, items]) => (
              <div key={monthHeading}>
                <h2 className="px-2 py-2 text-xs font-semibold uppercase tracking-[0.05em] text-[var(--color-ink-secondary)]">
                  {monthHeading}
                </h2>

                {/* Desktop & Tablet Table */}
                <div className="hidden overflow-hidden rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] sm:block">
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-sm">
                      <thead className="sr-only">
                        <tr>
                          <th>Date (IST)</th>
                          <th>Amount</th>
                          <th>Merchant / Account</th>
                          <th>Category</th>
                          <th>Source</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--color-border-faded)]">
                        {items.map((tx) => {
                          const isSelected = selectedTx?.id === tx.id;
                          return (
                            <tr
                              key={tx.id}
                              tabIndex={0}
                              role="button"
                              onClick={() => setSelectedTx(tx)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setSelectedTx(tx);
                                }
                              }}
                              className={`h-[68px] cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)] ${
                                isSelected
                                  ? 'bg-[var(--color-surface-pill)]'
                                  : 'hover:bg-[var(--color-surface-subtle)]'
                              }`}
                            >
                              <td className="w-[126px] px-4 py-3 whitespace-nowrap">
                                <p className="text-[13px] font-medium text-[var(--color-ink-primary)]">
                                  {formatIstDate(tx.occurredAt)}
                                </p>
                                <p className="text-[11px] text-[var(--color-ink-secondary)]">
                                  {formatIstTime(tx.occurredAt)}
                                </p>
                              </td>

                              <td className="w-[148px] px-3 py-3 whitespace-nowrap">
                                <span
                                  className={`font-num text-[16px] font-semibold ${
                                    tx.direction === 'debit'
                                      ? 'text-[var(--color-ink-primary)]'
                                      : 'text-[var(--color-positive-text)]'
                                  }`}
                                >
                                  {formatSignedTxAmount(tx)}
                                </span>
                              </td>

                              <td className="px-3 py-3">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-medium text-[var(--color-ink-primary)]">
                                    {tx.counterparty ||
                                      (tx.institution ? institutionName(tx.institution) : 'Transaction')}
                                  </span>
                                  {tx.status === 'needs_review' ? <StatusBadge status={tx.status} /> : null}
                                </div>
                                <p className="mt-0.5 truncate text-xs text-[var(--color-ink-secondary)]">
                                  {[
                                    tx.institution ? institutionName(tx.institution) : null,
                                    tx.accountLast4 ? `•••• ${tx.accountLast4}` : null,
                                    tx.note ? `“${tx.note}”` : null,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ') || '—'}
                                </p>
                              </td>

                              <td className="px-3 py-3 whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <CategoryBadge categoryId={tx.categoryId} />
                                  {tx.categorySource === 'ai' ? <AiChip /> : null}
                                </div>
                              </td>

                              <td className="px-4 py-3 text-right whitespace-nowrap">
                                <SourceChip source={tx.source} />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Mobile Card List (< 640px) */}
                <div className="divide-y divide-[var(--color-border-faded)] overflow-hidden rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] sm:hidden">
                  {items.map((tx) => (
                    <button
                      key={tx.id}
                      type="button"
                      onClick={() => setSelectedTx(tx)}
                      className="flex w-full items-start justify-between gap-3 px-3.5 py-3.5 text-left transition hover:bg-[var(--color-surface-subtle)]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-semibold text-[var(--color-ink-primary)]">
                            {tx.counterparty ||
                              (tx.institution ? institutionName(tx.institution) : 'Transaction')}
                          </span>
                          {tx.status === 'needs_review' ? <StatusBadge status={tx.status} /> : null}
                        </div>
                        <p className="mt-0.5 text-[11px] text-[var(--color-ink-secondary)]">
                          {formatIstDate(tx.occurredAt)} · {formatIstTime(tx.occurredAt)}
                          {tx.accountLast4 ? ` · ••${tx.accountLast4}` : ''}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <CategoryBadge categoryId={tx.categoryId} />
                          <SourceChip source={tx.source} />
                          {tx.categorySource === 'ai' ? <AiChip /> : null}
                        </div>
                      </div>
                      <span
                        className={`font-num shrink-0 text-[15px] font-semibold ${
                          tx.direction === 'debit'
                            ? 'text-[var(--color-ink-primary)]'
                            : 'text-[var(--color-positive-text)]'
                        }`}
                      >
                        {formatSignedTxAmount(tx)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ))}

            {txQuery.hasNextPage ? (
              <div className="pt-2 text-center">
                <button
                  type="button"
                  disabled={txQuery.isFetchingNextPage}
                  onClick={() => void txQuery.fetchNextPage()}
                  className={FINOBIX_SECONDARY_BTN_CLASS}
                >
                  {txQuery.isFetchingNextPage ? 'Loading more…' : 'Load more'}
                </button>
              </div>
            ) : null}
          </div>
        )}
      </section>

      <TransactionDrawer
        transaction={selectedTx}
        onClose={() => setSelectedTx(null)}
        onUpdated={(updated) => setSelectedTx(updated)}
      />
    </div>
  );
}
