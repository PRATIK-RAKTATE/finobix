import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, Filter, PlusCircle, RotateCcw, SearchX } from 'lucide-react';
import { institutionName } from '@finobix/constants';
import type { TransactionDirection } from '@finobix/contracts';
import { LazyTransactionDrawer } from '../components/LazyTransactionDrawer';
import { FoundInPdf, Highlight, HighlightAmount, isExactAmount, SearchBox } from '../components/search';
import {
  AiChip,
  CategoryBadge,
  EmptyState,
  ErrorBanner,
  FINOBIX_PRIMARY_BTN_CLASS,
  FINOBIX_SECONDARY_BTN_CLASS,
  FINOBIX_SELECT_CLASS,
  PageHeader,
  Skeleton,
  SkeletonRows,
  SourceChip,
  StatusBadge,
} from '../components/ui';
import { api, ApiClientError, type ApiAccountOption, type ApiTransaction, type ApiTransactionSource } from '../lib/api';
import { categoryLabel, useCategoryList, SOURCE_LABELS } from '../lib/categories';
import {
  formatIstDate,
  formatIstTime,
  getCurrentMonthRange,
  getIstParts,
  getLast3MonthsRange,
  getLastMonthRange,
  nextDayYmd,
} from '../lib/date';
import { queryKeys } from '../lib/queries';
import { readSearch } from '../lib/search';

const SEARCH_EXAMPLES = ['50', '>5000', '31 dec', 'hdfc'] as const;
const nf = new Intl.NumberFormat('en-IN');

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

/** The dates on screen, in words. `to` is exclusive. */
function formatShownDates({ from, to }: { from?: string; to?: string }): string {
  const day = (ymd: string, shift = 0) => formatIstDate(new Date(Date.parse(`${ymd}T12:00:00+05:30`) + shift * 86_400_000).toISOString());
  if (from && to) return `${day(from)} to ${day(to, -1)}`;
  if (from) return `From ${day(from)}`;
  if (to) return `Up to ${day(to, -1)}`;
  return 'All dates';
}

function accountText(a: ApiAccountOption): string {
  return [a.institution ? institutionName(a.institution) : 'Account', a.accountLast4 ? `••${a.accountLast4}` : null].filter(Boolean).join(' ');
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
    // The search goes with its result: the list must not be read as the answer to newer text.
    queryFn: async ({ pageParam, signal }) => ({
      ...(await api.getTransactions({ ...filterParams, cursor: pageParam }, signal)),
      search: filterParams.search,
    }),
    // Another search text keeps the last results on screen until the new ones arrive; another filter does not.
    placeholderData: (previous, previousQuery) => {
      const last = previousQuery?.queryKey[1] as typeof filterParams | undefined;
      const same = last && (Object.keys(filterParams) as (keyof typeof filterParams)[]).every((k) => k === 'search' || last[k] === filterParams[k]);
      return same ? previous : undefined;
    },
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

  const found = txQuery.data?.pages[0];
  const shownSearch = found?.search;
  const marks = useMemo(() => (shownSearch ? readSearch(shownSearch) : null), [shownSearch]);
  const similar = Boolean(found?.pagination.similar);

  // How many there would be without the dates.
  const allTimeQuery = useQuery({
    queryKey: ['transactions', 'search-total', { ...filterParams, from: undefined, to: undefined }],
    queryFn: async ({ signal }) =>
      (await api.getTransactions({ ...filterParams, from: undefined, to: undefined, limit: 1 }, signal)).pagination,
    enabled: Boolean(debouncedSearch) && preset !== 'all',
  });
  const allTime = preset !== 'all' && shownSearch && shownSearch === debouncedSearch && !txQuery.isPlaceholderData ? allTimeQuery.data : undefined;
  const allTimeMore = useMemo(() => {
    const here = found?.pagination.total ?? 0;
    const all = allTime?.total ?? 0;
    // Real matches here: close ones elsewhere are of no use. Only close ones here: any real match elsewhere is.
    if (allTime?.similar && here > 0 && !similar) return 0;
    return Math.max(0, similar && !allTime?.similar ? all : all - here);
  }, [allTime, found, similar]);
  const allTimeText = allTime?.similar
    ? `${nf.format(allTimeMore)} close to it in all time`
    : `${nf.format(allTimeMore)} ${found?.pagination.total && !similar ? 'more ' : ''}in all time`;

  const groups = useMemo(() => {
    if (shownSearch) return transactions.length ? [[similar ? 'Closest matches' : 'Best matches', transactions] as const] : [];
    const map = new Map<string, ApiTransaction[]>();
    for (const tx of transactions) {
      const heading = getIstMonthHeading(tx.occurredAt);
      const list = map.get(heading);
      if (list) list.push(tx);
      else map.set(heading, [tx]);
    }
    return [...map.entries()];
  }, [transactions, shownSearch, similar]);

  const hasActiveFilters = Boolean(
    preset !== 'this_month' || direction || categoryId || source || status || selectedAccountKey || debouncedSearch,
  );

  const shownDates = formatShownDates(dateRange);
  const thisMonthOnly = !debouncedSearch && !shownSearch && preset === 'this_month' && !txQuery.hasNextPage && !txQuery.isPlaceholderData;
  const olderActions = (
    <div className="flex flex-wrap justify-center gap-2">
      <button type="button" onClick={() => setPreset('last_month')} className={FINOBIX_SECONDARY_BTN_CLASS}>
        Show last month
      </button>
      <button type="button" onClick={() => setPreset('all')} className={FINOBIX_SECONDARY_BTN_CLASS}>
        Show all
      </button>
    </div>
  );

  const activeFilters = [
    direction ? (direction === 'debit' ? 'Spent' : 'Received') : null,
    categoryId ? categoryLabel(categoryId) : null,
    source ? SOURCE_LABELS[source] : null,
    selectedAccount ? accountText(selectedAccount) : null,
    status ? 'Needs review' : null,
  ].filter((f): f is string => f !== null);

  /** Every filter and the dates; the search text stays. */
  const clearFiltersOnly = () => {
    setPreset('all');
    setDirection('');
    setCategoryId('');
    setSource('');
    if (status) setParams({}, { replace: true });
    setSelectedAccountKey('');
  };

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
        eyebrow="Ledger"
        title="Transactions"
        subtitle="Every payment, listed by the date it was made, not the date its email arrived."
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
        <SearchBox
          value={searchInput}
          onChange={setSearchInput}
          label="Search transactions"
          placeholder="Search merchant, amount, bank, date, email or PDF text"
          maxLength={100}
          busy={Boolean(searchInput.trim()) && (searchInput.trim() !== debouncedSearch || txQuery.isPlaceholderData)}
          examples={SEARCH_EXAMPLES}
        />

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

        <div className="flex min-h-[38px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-2 text-xs text-[var(--color-ink-secondary)]">
          <p aria-live="polite">
            {shownSearch && transactions.length ? (
              <span className="font-semibold text-[var(--color-ink-primary)]">
                {similar
                  ? 'No exact match. Showing the closest. '
                  : found?.pagination.total !== undefined
                    ? `${nf.format(found.pagination.total)} ${found.pagination.total === 1 ? 'result' : 'results'} · `
                    : ''}
              </span>
            ) : null}
            Payments made: <span className="font-semibold text-[var(--color-ink-primary)]">{shownDates}</span>
          </p>
          {allTimeMore > 0 && transactions.length ? (
            <button type="button" onClick={() => setPreset('all')} className={FINOBIX_SECONDARY_BTN_CLASS}>
              {allTimeText}
            </button>
          ) : null}
        </div>

        {/* Ledger Rows */}
        {txQuery.isError ? (
          <ErrorBanner
            title="Could not load transactions"
            message={
              txQuery.error instanceof ApiClientError ? txQuery.error.detail : 'Something went wrong. Please try again.'
            }
            onRetry={() => void txQuery.refetch()}
          />
        ) : txQuery.isLoading ? (
          <div>
            <div className="px-2 py-2"><Skeleton className="h-4 w-28" /></div>
            <SkeletonRows rows={8} />
          </div>
        ) : transactions.length === 0 && shownSearch ? (
          <EmptyState
            icon={<SearchX className="h-5 w-5" />}
            title={`Nothing found for “${shownSearch}”`}
            description={
              activeFilters.length || preset !== 'all'
                ? `Searched only: ${[preset !== 'all' ? shownDates : null, ...activeFilters].filter(Boolean).join(' · ')}.`
                : 'Try fewer words, another spelling, or only the amount.'
            }
            action={
              allTimeMore > 0 || activeFilters.length || (preset !== 'all' && !allTime) ? (
                <div className="flex flex-wrap justify-center gap-2">
                  {allTimeMore > 0 ? (
                    <button type="button" onClick={() => setPreset('all')} className={FINOBIX_PRIMARY_BTN_CLASS}>
                      Show {allTimeText}
                    </button>
                  ) : null}
                  {activeFilters.length || (preset !== 'all' && !allTime) ? (
                    <button type="button" onClick={clearFiltersOnly} className={FINOBIX_SECONDARY_BTN_CLASS}>
                      Clear filters, keep the search
                    </button>
                  ) : null}
                </div>
              ) : undefined
            }
          />
        ) : transactions.length === 0 ? (
          <EmptyState
            icon={<ArrowLeftRight className="h-5 w-5" />}
            title={hasActiveFilters ? 'No transactions match these filters' : 'No payments this month yet'}
            description={
              preset === 'this_month'
                ? 'Only payments made this month are shown here. Earlier ones are in the past months.'
                : 'Try a wider date range or clear some filters.'
            }
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {preset === 'this_month' ? olderActions : null}
                {hasActiveFilters ? (
                  <button type="button" onClick={resetFilters} className={FINOBIX_SECONDARY_BTN_CLASS}>
                    Clear filters
                  </button>
                ) : null}
              </div>
            }
          />
        ) : (
          <div className={`space-y-4 transition-opacity ${txQuery.isPlaceholderData ? 'opacity-60' : ''}`} aria-busy={txQuery.isPlaceholderData}>
            {groups.map(([monthHeading, items]) => (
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
                                  <HighlightAmount tx={tx} marks={marks} />
                                </span>
                                {isExactAmount(tx, marks) ? <span className="mt-1 block text-[11px] font-semibold text-[var(--color-warning-text)]">Exact amount</span> : null}
                              </td>

                              <td className="px-3 py-3">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-medium text-[var(--color-ink-primary)]">
                                    <Highlight marks={marks} text={tx.counterparty || (tx.institution ? institutionName(tx.institution) : 'Transaction')} />
                                  </span>
                                  {tx.foundInPdf ? <FoundInPdf /> : null}
                                  {tx.status === 'needs_review' ? <StatusBadge status={tx.status} /> : null}
                                </div>
                                <p className="mt-0.5 truncate text-xs text-[var(--color-ink-secondary)]">
                                  <Highlight
                                    marks={marks}
                                    text={[
                                      tx.institution ? institutionName(tx.institution) : null,
                                      tx.accountLast4 ? `•••• ${tx.accountLast4}` : null,
                                      tx.note ? `“${tx.note}”` : null,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ') || '—'}
                                  />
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
                            <Highlight marks={marks} text={tx.counterparty || (tx.institution ? institutionName(tx.institution) : 'Transaction')} />
                          </span>
                          {tx.status === 'needs_review' ? <StatusBadge status={tx.status} /> : null}
                        </div>
                        <p className="mt-0.5 text-[11px] text-[var(--color-ink-secondary)]">
                          {formatIstDate(tx.occurredAt)} · {formatIstTime(tx.occurredAt)}
                          {tx.accountLast4 ? <> · ••<Highlight marks={marks} text={tx.accountLast4} /></> : null}
                        </p>
                        {marks && tx.note ? (
                          <p className="mt-0.5 line-clamp-2 text-xs text-[var(--color-ink-secondary)]">“<Highlight marks={marks} text={tx.note} />”</p>
                        ) : null}
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <CategoryBadge categoryId={tx.categoryId} />
                          <SourceChip source={tx.source} />
                          {tx.categorySource === 'ai' ? <AiChip /> : null}
                          {tx.foundInPdf ? <FoundInPdf /> : null}
                        </div>
                      </div>
                      <span
                        className={`font-num shrink-0 text-right text-[15px] font-semibold ${
                          tx.direction === 'debit'
                            ? 'text-[var(--color-ink-primary)]'
                            : 'text-[var(--color-positive-text)]'
                        }`}
                      >
                        <HighlightAmount tx={tx} marks={marks} />
                        {isExactAmount(tx, marks) ? <span className="mt-1 block text-[11px] text-[var(--color-warning-text)]">Exact amount</span> : null}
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

            {thisMonthOnly ? (
              <div className="flex flex-col items-center gap-3 pt-2 text-center">
                <p className="text-xs text-[var(--color-ink-secondary)]">That is everything paid this month. Earlier payments are in the past months.</p>
                {olderActions}
              </div>
            ) : null}
          </div>
        )}
      </section>

      <LazyTransactionDrawer
        transaction={selectedTx}
        onClose={() => setSelectedTx(null)}
        onUpdated={(updated) => setSelectedTx(updated)}
      />
    </div>
  );
}
