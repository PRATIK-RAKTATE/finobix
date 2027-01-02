import { Suspense, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpDown,
  Building2,
  Check,
  CreditCard,
  Landmark,
  Mail,
  PieChart as PieChartIcon,
  PlusCircle,
  ReceiptText,
  Smartphone,
  Wallet,
} from 'lucide-react';
import { institutionName } from '@finobix/constants';
import { PageErrorBoundary } from '../components/PageErrorBoundary';
import {
  AiChip,
  CategoryBadge,
  EmptyState,
  ErrorBanner,
  FINOBIX_PRIMARY_BTN_CLASS,
  FINOBIX_SECONDARY_BTN_CLASS,
  Loading,
  Skeleton,
  SourceChip,
} from '../components/ui';
import { ApiClientError, type ApiTransaction } from '../lib/api';
import { useAuth } from '../lib/auth';
import { getCategoryMeta, useCategoryList } from '../lib/categories';
import {
  formatIstDate,
  formatIstDateTime,
  formatIstTime,
  formatRelativeTime,
  getCurrentMonthRange,
  isStaleTimestamp,
} from '../lib/date';
import { formatPaise, formatSignedTxAmount, formatForeign } from '../lib/money';
import { useAccountGaps, useBalanceGaps } from '../lib/accounts';
import { lazyPart } from '../lib/pages';
import { balancesOptions, recentTransactionsOptions, summaryOptions } from '../lib/queries';
import { LazyTransactionDrawer } from '../components/LazyTransactionDrawer';

function formatIstGreetingHeadline(): string {
  const now = new Date();
  const weekday = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long' }).format(now);
  const month = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', month: 'long' }).format(now);
  const day = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric' }).format(now);
  return `IT'S ${weekday.toUpperCase()}, ${day} ${month.toUpperCase()}`;
}

const SpendingChart = lazyPart('chart', () => import('../components/SpendingChart').then((m) => m.SpendingChart));

/** The shape of the chart, so nothing moves when it appears. */
function ChartSkeleton({ type }: { type: 'donut' | 'bar' }) {
  return type === 'donut' ? (
    <div aria-hidden="true" className="flex h-full items-center justify-center">
      <div className="h-44 w-44 rounded-full border-[32px] border-[var(--color-surface-muted)]" />
    </div>
  ) : (
    <div aria-hidden="true" className="flex h-full flex-col justify-around pl-28">
      {['w-full', 'w-3/4', 'w-1/2', 'w-1/3'].map((w) => <Skeleton key={w} className={`h-6 ${w}`} />)}
    </div>
  );
}

export function DashboardPage() {
  const { user } = useAuth();
  const monthRange = useMemo(() => getCurrentMonthRange(), []);
  const greetingDate = useMemo(() => formatIstGreetingHeadline(), []);
  const [chartType, setChartType] = useState<'donut' | 'bar'>('donut');
  const [selectedTx, setSelectedTx] = useState<ApiTransaction | null>(null);
  const [excludedAccountKeys, setExcludedAccountKeys] = useState<Record<string, boolean>>({});
  const [selectedCatId, setSelectedCatId] = useState<string | null>(null);

  const summaryQuery = useQuery(summaryOptions(monthRange));

  const balancesQuery = useQuery(balancesOptions);

  const recentQuery = useQuery(recentTransactionsOptions);

  // The chart comes after the numbers; fetch its file now so it is ready with them.
  useEffect(() => SpendingChart.preload(), []);

  const summary = summaryQuery.data;
  const categories = useCategoryList();
  const missing = (useAccountGaps().data?.length ?? 0) + (useBalanceGaps().data?.length ?? 0);
  const extraTotals = summary ? [
    ...(summary.transferredPaise ? [`${formatPaise(summary.transferredPaise)} moved between your accounts, not counted`] : []),
    ...(summary.refundedPaise ? [`${formatPaise(summary.refundedPaise)} refunded, already taken off`] : []),
    ...summary.foreign.map((f) => `${f.direction === 'debit' ? '−' : '+'} ${formatForeign(f)} in foreign payments, not counted`),
  ] : [];
  const netPaise = summary ? summary.receivedPaise - summary.spentPaise : 0;

  const balances = balancesQuery.data ?? [];
  const accountKey = (institution: string, last4: string | null, idx: number) => `${institution}-${last4 ?? idx}`;

  const cumulativeBalancePaise = useMemo(() => {
    return balances.reduce((sum, bal, idx) => {
      const k = accountKey(bal.institution, bal.accountLast4, idx);
      if (excludedAccountKeys[k]) return sum;
      return sum + bal.balancePaise;
    }, 0);
  }, [balances, excludedAccountKeys]);

  const includedAccountCount = useMemo(
    () => balances.filter((bal, idx) => !excludedAccountKeys[accountKey(bal.institution, bal.accountLast4, idx)]).length,
    [balances, excludedAccountKeys],
  );

  const categoryChartData = useMemo(() => {
    if (!summary) return [];
    return summary.byCategory.map((row) => {
      const meta = getCategoryMeta(row.categoryId);
      return {
        categoryId: row.categoryId,
        name: meta.label,
        spentPaise: row.spentPaise,
        count: row.count,
        color: meta.color,
        share: summary.spentPaise > 0 ? Math.round((row.spentPaise / summary.spentPaise) * 100) : 0,
      };
    });
    // `categories` is not read here: its change means the category names above changed.
  }, [summary, categories]);

  const activeCategory = useMemo(() => {
    if (categoryChartData.length === 0) return null;
    return categoryChartData.find((c) => c.categoryId === selectedCatId) ?? categoryChartData[0] ?? null;
  }, [categoryChartData, selectedCatId]);

  const isFirstRunEmpty =
    !recentQuery.isLoading &&
    !balancesQuery.isLoading &&
    !recentQuery.isError &&
    !balancesQuery.isError &&
    (recentQuery.data?.items.length ?? 0) === 0 &&
    balances.length === 0;

  const firstName = user?.name?.trim().split(/\s+/)[0]?.toUpperCase();

  return (
    <div className="finobix-page-in grid grid-cols-1 items-start gap-[20px] lg:grid-cols-[minmax(0,1fr)_332px]">
      {/* Left Primary Workspace */}
      <div className="flex min-w-0 flex-col gap-[22px]">
        {/* Greeting Header */}
        <section className="flex flex-wrap items-end justify-between gap-4 px-1 pt-1" aria-label="Daily overview">
          <div>
            <p className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
              {firstName ? `WELCOME BACK, ${firstName}` : 'FINOBIX LEDGER'}
            </p>
            <h1 className="mt-1 text-[17px] font-semibold uppercase tracking-[0.03em] text-[var(--color-ink-primary)]">
              {greetingDate}
            </h1>
          </div>
          {/* The notice arrives after the rest: beside the button it moves nothing. */}
          <div className="flex items-center gap-2 sm:flex-row-reverse">
            <Link to="/add" className={FINOBIX_PRIMARY_BTN_CLASS}>
              <PlusCircle className="h-4 w-4" aria-hidden="true" />
              <span>Add transaction</span>
            </Link>
            {missing > 0 ? (
              <Link
                to="/settings#accounts"
                aria-label={`${missing === 1 ? '1 thing is' : `${missing} things are`} missing for complete totals. Show in Settings.`}
                className="inline-flex h-[40px] items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--color-warning-border)] bg-[var(--color-surface)] px-3 text-xs font-semibold text-[var(--color-warning-text)] shadow-subtle transition hover:border-[var(--color-warning-text)]"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{missing} missing<span className="hidden sm:inline"> for complete totals</span></span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </Link>
            ) : null}
          </div>
        </section>

        {/* First-run Empty Onboarding */}
        {isFirstRunEmpty ? (
          <section className="finobix-card-elevated p-6">
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
              Getting started
            </p>
            <h2 className="mt-1 text-lg font-semibold tracking-tight text-[var(--color-ink-primary)]">
              Welcome to Finobix
            </h2>
            <p className="mt-1 max-w-2xl text-sm text-[var(--color-ink-secondary)]">
              Your ledger is empty right now. Connect your data sources so balances and expenses sync automatically:
            </p>
            <div className="mt-5 grid gap-4 md:grid-cols-3">
              <Link
                to="/setup"
                className="group rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-4 transition hover:border-[var(--color-border-focus)]"
              >
                <div className="flex h-9 w-9 items-center justify-center rounded-[8px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] text-[#42C251]">
                  <Mail className="h-4 w-4" aria-hidden="true" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[var(--color-ink-primary)]">Connect Gmail</h3>
                <p className="mt-1 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
                  Read-only sync of bank alerts, card bills, and payment receipts.
                </p>
              </Link>

              <div className="rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-4">
                <div className="flex h-9 w-9 items-center justify-center rounded-[8px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] text-[var(--color-ink-primary)]">
                  <Smartphone className="h-4 w-4" aria-hidden="true" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[var(--color-ink-primary)]">
                  Install the Android app
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
                  Sign in on the Finobix Android app to parse bank SMS alerts on-device and sync balances.
                </p>
              </div>

              <Link
                to="/add"
                className="group rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-4 transition hover:border-[var(--color-border-focus)]"
              >
                <div className="flex h-9 w-9 items-center justify-center rounded-[8px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] text-[var(--color-ink-primary)]">
                  <PlusCircle className="h-4 w-4" aria-hidden="true" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[var(--color-ink-primary)]">
                  Add manually or upload
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
                  Log an expense manually, upload a receipt image, or paste a bank message.
                </p>
              </Link>
            </div>
          </section>
        ) : null}

        {/* Row 1: Accounts & Cumulative Balance Hero + Cash Flow Card */}
        <div className="grid grid-cols-1 gap-[20px] min-[1280px]:grid-cols-[minmax(0,1fr)_316px]">
          {/* Card 1: Accounts + Reported Total */}
          <section
            aria-label="Accounts and Cumulative Balance"
            className="finobix-card-elevated flex min-h-[340px] flex-col p-6"
          >
            {balancesQuery.isError ? (
              <ErrorBanner
                title="Could not load balances"
                message={
                  balancesQuery.error instanceof ApiClientError
                    ? balancesQuery.error.detail
                    : 'Failed to load balances.'
                }
                onRetry={() => void balancesQuery.refetch()}
              />
            ) : balancesQuery.isLoading ? (
              <Loading label="Loading balances" className="flex flex-1 flex-col gap-6 sm:flex-row">
                <div className="w-full shrink-0 space-y-2.5 sm:w-[196px]">
                  <Skeleton className="mb-5 h-4 w-28" />
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                </div>
                <div className="flex min-w-0 flex-1 flex-col justify-between border-t border-[var(--color-border-faded)] pt-5 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-6">
                  <div>
                    <Skeleton className="h-4 w-44 max-w-full" />
                    <Skeleton className="mt-5 h-9 w-56 max-w-full" />
                    <Skeleton className="mt-3.5 h-3 w-48 max-w-full" />
                  </div>
                  <div className="mt-6 space-y-2">
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-9 w-full" />
                  </div>
                </div>
              </Loading>
            ) : balances.length === 0 ? (
              <div className="flex flex-1 flex-col justify-between gap-4">
                <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                  <Landmark className="h-4 w-4" strokeWidth={1.7} />
                  <span>ACCOUNTS &amp; BALANCES</span>
                </div>
                <EmptyState
                  icon={<Building2 className="h-5 w-5" />}
                  title="No reported balances yet"
                  description="Balances appear automatically when a bank SMS or alert email includes an available balance."
                />
              </div>
            ) : (
              <div className="flex flex-1 flex-col gap-6 sm:flex-row">
                {/* Account selector list (left sub-column) */}
                <div className="flex w-full shrink-0 flex-col sm:w-[196px]">
                  <div className="mb-4 flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                    <Landmark className="h-4 w-4" strokeWidth={1.7} />
                    <span>ACCOUNTS ({balances.length})</span>
                  </div>

                  <div className="flex flex-col gap-2">
                    {balances.map((bal, idx) => {
                      const k = accountKey(bal.institution, bal.accountLast4, idx);
                      const checked = !excludedAccountKeys[k];
                      const Icon = bal.accountKind === 'card' ? CreditCard : Building2;
                      return (
                        <label
                          key={k}
                          className={`flex h-[46px] cursor-pointer items-center justify-between gap-2 rounded-[8px] px-2.5 transition select-none ${
                            checked
                              ? 'bg-[var(--color-canvas)] text-[var(--color-ink-primary)]'
                              : 'bg-[var(--color-canvas)] text-[var(--color-ink-soft)] opacity-60'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setExcludedAccountKeys((prev) => ({
                                ...prev,
                                [k]: !prev[k],
                              }))
                            }
                            className="sr-only"
                            aria-label={`Include ${institutionName(bal.institution)}`}
                          />
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full transition ${
                                checked
                                  ? 'bg-[#20294C] text-white dark:bg-white dark:text-[#20294C]'
                                  : 'bg-[var(--color-border)] text-transparent'
                              }`}
                            >
                              <Check className="h-2.5 w-2.5" strokeWidth={3} />
                            </span>
                            <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--color-ink-secondary)]" />
                            <span className="truncate text-xs font-semibold">
                              {institutionName(bal.institution)}
                            </span>
                          </span>
                          <span className="font-num shrink-0 text-xs font-semibold">
                            {formatPaise(bal.balancePaise, { compact: true })}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Cumulative Total + Account Status Rows */}
                <div className="flex min-w-0 flex-1 flex-col justify-between border-t border-[var(--color-border-faded)] pt-5 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-6">
                  <div>
                    <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                      <span className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-full bg-[var(--color-ink-secondary)] text-[10px] font-bold text-white dark:text-[#0d101b]">
                        ₹
                      </span>
                      <span>CUMULATIVE REPORTED BALANCE</span>
                    </div>

                    <p className="font-num mt-4 break-words text-[34px] leading-none font-medium tracking-[-0.03em] text-[var(--color-ink-primary)] sm:text-[38px] min-[1336px]:text-[42px]">
                      {formatPaise(cumulativeBalancePaise)}
                    </p>
                    <p className="mt-2 text-xs text-[var(--color-ink-secondary)]">
                      {includedAccountCount} of {balances.length}{' '}
                      {balances.length === 1 ? 'account' : 'accounts'} selected · latest SMS &amp; email reports
                    </p>
                  </div>

                  {/* Clean per-account freshness strips */}
                  <div className="mt-5 space-y-2">
                    {balances.map((bal, idx) => {
                      const k = accountKey(bal.institution, bal.accountLast4, idx);
                      const stale = isStaleTimestamp(bal.reportedAt, 7);
                      return (
                        <div
                          key={k}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] px-3 py-2"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            {stale ? (
                              <span
                                title="Older than 7 days"
                                className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[var(--color-warning-text)]"
                              >
                                <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
                                Stale
                              </span>
                            ) : (
                              <span className="h-2 w-2 shrink-0 rounded-full bg-[#42C251]" title="Recent balance" />
                            )}
                            <span className="truncate text-xs font-semibold text-[var(--color-ink-primary)]">
                              {institutionName(bal.institution)}
                              {bal.accountLast4 ? ` ••${bal.accountLast4}` : ''}
                            </span>
                          </div>

                          <div className="flex shrink-0 items-center gap-2">
                            <span
                              title={formatIstDateTime(bal.reportedAt)}
                              className="text-[11px] whitespace-nowrap text-[var(--color-ink-secondary)]"
                            >
                              as of {formatRelativeTime(bal.reportedAt)}
                            </span>
                            <SourceChip source={bal.source} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Card 2: Cash Flow Summary */}
          <section
            aria-label="Cash Flow"
            className="finobix-card flex min-h-[340px] flex-col justify-between overflow-hidden"
          >
            {summaryQuery.isError ? (
              <div className="p-5">
                <ErrorBanner
                  title="Could not load monthly summary"
                  message={
                    summaryQuery.error instanceof ApiClientError
                      ? summaryQuery.error.detail
                      : 'Failed to load summary.'
                  }
                  onRetry={() => void summaryQuery.refetch()}
                />
              </div>
            ) : summaryQuery.isLoading ? (
              <Loading label="Loading cash flow" className="p-6">
                <div className="mb-7 flex items-center justify-between">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-6 w-24" />
                </div>
                {['w-44', 'w-40', 'w-44'].map((w, i) => (
                  <div key={i} className={`flex items-center justify-between ${i === 2 ? 'border-t border-[var(--color-border-faded)] pt-5' : 'mb-5'}`}>
                    <Skeleton className={`h-7 ${w}`} />
                    <Skeleton className="h-3 w-14" />
                  </div>
                ))}
              </Loading>
            ) : (
              <>
                <div className="p-6">
                  <div className="mb-6 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                      <ArrowUpDown className="h-4 w-4" strokeWidth={1.7} />
                      <span>CASH FLOW</span>
                    </div>
                    <span className="rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 text-xs font-semibold text-[var(--color-ink-primary)]">
                      {monthRange.label}
                    </span>
                  </div>

                  <div className="space-y-5">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="font-num text-[28px] leading-none font-medium text-[var(--color-positive-text)] sm:text-[30px]">
                        <span className="mr-1 text-base font-normal text-[var(--color-ink-soft)]">+</span>
                        {formatPaise(summary?.receivedPaise ?? 0)}
                      </p>
                      <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                        INCOMING
                      </span>
                    </div>

                    <div className="flex items-baseline justify-between gap-2">
                      <p className="font-num text-[28px] leading-none font-medium text-[var(--color-ink-secondary)] sm:text-[30px]">
                        <span className="mr-1 text-base font-normal text-[var(--color-ink-soft)]">−</span>
                        {formatPaise(summary?.spentPaise ?? 0)}
                      </p>
                      <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                        OUTGOING
                      </span>
                    </div>

                    <div className="flex items-baseline justify-between gap-2 border-t border-[var(--color-border-faded)] pt-5">
                      <p
                        className={`font-num text-[28px] leading-none font-medium sm:text-[30px] ${
                          netPaise >= 0
                            ? 'text-[var(--color-ink-primary)]'
                            : 'text-[var(--color-danger-text)]'
                        }`}
                      >
                        {netPaise >= 0 ? `+${formatPaise(netPaise)}` : `−${formatPaise(Math.abs(netPaise))}`}
                      </p>
                      <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                        NET
                      </span>
                    </div>

                    {extraTotals.length ? (
                      <ul className="space-y-1 text-xs text-[var(--color-ink-secondary)]">
                        {extraTotals.map((text) => <li key={text}>{text}</li>)}
                      </ul>
                    ) : null}
                    {summary?.waitingCount ? (
                      <Link to="/transactions?status=needs_review" className="block text-xs font-semibold text-[var(--color-warning-text)] underline">
                        {summary.waitingPaise ? formatPaise(summary.waitingPaise) : `${summary.waitingCount} foreign payment${summary.waitingCount === 1 ? '' : 's'}`} not counted until you confirm
                      </Link>
                    ) : null}
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] px-6 py-3.5 text-xs text-[var(--color-ink-secondary)]">
                  <span>
                    Across {summary?.count ?? 0} confirmed {(summary?.count ?? 0) === 1 ? 'entry' : 'entries'}
                  </span>
                  <span className="font-semibold uppercase tracking-[0.04em]">IST</span>
                </div>
              </>
            )}
          </section>
        </div>

        {/* Row 2: Spend by Category Split Card */}
        <section
          aria-label="Spend by category"
          className="finobix-card grid min-h-[380px] grid-cols-1 overflow-hidden md:grid-cols-[340px_1fr]"
        >
          {/* Left Category Selector */}
          <div className="flex flex-col justify-between gap-5 border-b border-[var(--color-border-faded)] p-6 md:border-r md:border-b-0">
            <div>
              <div className="mb-5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                  <PieChartIcon className="h-4 w-4" strokeWidth={1.7} />
                  <span>SPENDING SUMMARY</span>
                </div>

                <div
                  role="tablist"
                  aria-label="Chart view"
                  className="inline-flex rounded-[8px] bg-[var(--color-surface-pill)] p-[3px]"
                >
                  {(['donut', 'bar'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="tab"
                      aria-selected={chartType === mode}
                      onClick={() => setChartType(mode)}
                      className={`rounded-[5px] px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.04em] transition ${
                        chartType === mode
                          ? 'bg-[#20294C] text-white shadow-subtle dark:bg-white dark:text-[#20294C]'
                          : 'text-[var(--color-ink-secondary)] hover:text-[var(--color-ink-primary)]'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>

              {summaryQuery.isLoading ? (
                <Loading label="Loading spending" className="space-y-1.5">
                  {['w-20', 'w-28', 'w-24', 'w-16', 'w-24'].map((w, i) => (
                    <div key={i} className="flex h-[42px] items-center justify-between px-2.5">
                      <Skeleton className={`h-3.5 ${w}`} />
                      <Skeleton className="h-3 w-14" />
                    </div>
                  ))}
                </Loading>
              ) : summaryQuery.isError ? (
                <p className="text-xs leading-relaxed text-[var(--color-ink-secondary)]">Spending could not be loaded.</p>
              ) : categoryChartData.length === 0 ? (
                <p className="text-xs leading-relaxed text-[var(--color-ink-secondary)]">
                  No confirmed debits recorded this month yet.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {categoryChartData.map((cat) => {
                    const active = activeCategory?.categoryId === cat.categoryId;
                    return (
                      <button
                        key={cat.categoryId}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelectedCatId(cat.categoryId)}
                        className={`flex h-[42px] w-full items-center justify-between rounded-[8px] px-2.5 transition ${
                          active
                            ? 'border border-[var(--color-border-focus)] bg-[var(--color-surface)] shadow-subtle'
                            : 'border border-transparent hover:bg-[var(--color-surface-subtle)]'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <span
                            className="h-3 w-3 shrink-0 rounded-[4px]"
                            style={{ backgroundColor: cat.color }}
                          />
                          <span className="truncate text-[12px] font-semibold uppercase tracking-[0.04em] text-[var(--color-ink-primary)]">
                            {cat.name}
                          </span>
                        </span>
                        {active ? (
                          <span aria-hidden="true" className="pr-1 text-xs text-[var(--color-ink-primary)]">▶</span>
                        ) : (
                          <span className="font-num shrink-0 text-xs font-medium text-[var(--color-ink-secondary)]">
                            −{formatPaise(cat.spentPaise, { compact: true })}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

          </div>

          {/* Right Chart & Active Category Summary */}
          <div className="flex flex-col justify-between p-6">
            {summaryQuery.isLoading ? (
              <Loading label="Loading chart">
                <Skeleton className="h-6 w-32" />
                <Skeleton className="mt-3 h-6 w-40" />
                <div className="my-4 h-56"><ChartSkeleton type={chartType} /></div>
              </Loading>
            ) : summaryQuery.isError ? (
              <div className="flex flex-1 items-center justify-center">
                <EmptyState
                  icon={<Wallet className="h-5 w-5" />}
                  title="Spending is not available"
                  description="This month's numbers could not be loaded."
                  action={<button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} onClick={() => void summaryQuery.refetch()}>Try again</button>}
                />
              </div>
            ) : categoryChartData.length === 0 ? (
              <div className="flex flex-1 items-center justify-center">
                <EmptyState
                  icon={<Wallet className="h-5 w-5" />}
                  title="No spend yet this month"
                  description="Once confirmed expenses are recorded, your category breakdown will appear here."
                />
              </div>
            ) : (
              <>
                {activeCategory ? (
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <h2 className="font-num text-[22px] font-medium text-[var(--color-ink-primary)]">
                        {activeCategory.name}
                      </h2>
                      <p className="font-num mt-0.5 text-[22px] font-medium text-[var(--color-ink-secondary)]">
                        − {formatPaise(activeCategory.spentPaise)}
                      </p>
                    </div>
                    <span className="rounded-[6px] bg-[var(--color-canvas)] px-2.5 py-1 text-xs font-semibold text-[var(--color-ink-secondary)]">
                      {activeCategory.count} {activeCategory.count === 1 ? 'entry' : 'entries'} · {activeCategory.share}% of spend
                    </span>
                  </div>
                ) : null}

                <div className="my-4 h-56 w-full">
                  <PageErrorBoundary resetKey="chart" fallback={<p className="flex h-full items-center justify-center text-xs text-[var(--color-ink-secondary)]">The chart could not be loaded. The numbers are in the list.</p>}>
                    <Suspense fallback={<ChartSkeleton type={chartType} />}>
                      <SpendingChart.Component type={chartType} data={categoryChartData} activeId={activeCategory?.categoryId ?? null} />
                    </Suspense>
                  </PageErrorBoundary>
                </div>

                <div className="flex flex-wrap gap-3 border-t border-[var(--color-border-faded)] pt-3 text-xs">
                  {categoryChartData.slice(0, 5).map((cat) => (
                    <span key={cat.categoryId} className="inline-flex items-center gap-1.5 text-[var(--color-ink-secondary)]">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: cat.color }} />
                      <span className="font-medium text-[var(--color-ink-primary)]">{cat.name}</span>
                      <span className="font-num">{cat.share}%</span>
                    </span>
                  ))}
                </div>
              </>
            )}
          </div>
        </section>
      </div>

      {/* Right Sidebar Column: Recent Transactions */}
      <aside aria-label="Recent Transactions" className="w-full shrink-0 lg:w-[332px]">
        <div className="mb-3 flex items-center justify-between px-1">
          <h2 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
            RECENT TRANSACTIONS
          </h2>
          <Link
            to="/transactions"
            className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-primary)] hover:text-[var(--color-accent-navy)]"
          >
            SEE ALL
          </Link>
        </div>

        {recentQuery.isError ? (
          <ErrorBanner
            title="Could not load recent transactions"
            message={
              recentQuery.error instanceof ApiClientError
                ? recentQuery.error.detail
                : 'Failed to load transactions.'
            }
            onRetry={() => void recentQuery.refetch()}
          />
        ) : recentQuery.isLoading ? (
          <Loading label="Loading recent transactions" className="space-y-2.5">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] p-3.5">
                <div className="flex h-[22px] items-center justify-between">
                  <Skeleton className={`h-3.5 ${['w-28', 'w-36', 'w-24'][i % 3]}`} />
                  <Skeleton className="h-3 w-28" />
                </div>
                <div className="mt-3 flex h-[27px] items-center justify-between">
                  <Skeleton className="h-5 w-24" />
                  <Skeleton className="h-5 w-20" />
                </div>
              </div>
            ))}
          </Loading>
        ) : (recentQuery.data?.items.length ?? 0) === 0 ? (
          <EmptyState
            icon={<Wallet className="h-5 w-5" />}
            title="No transactions yet"
            description="Add a manual entry, upload a receipt, or sync your Gmail/Android SMS to get started."
            action={
              <Link to="/add" className={FINOBIX_PRIMARY_BTN_CLASS}>
                <PlusCircle className="h-4 w-4" aria-hidden="true" />
                Add entry
              </Link>
            }
          />
        ) : (
          <div className="space-y-2.5">
            {recentQuery.data!.items.map((tx) => (
              <button
                key={tx.id}
                type="button"
                onClick={() => setSelectedTx(tx)}
                className="w-full rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] p-3.5 text-left shadow-subtle transition hover:border-[var(--color-border)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[15px] font-medium text-[var(--color-ink-secondary)]">
                    {tx.counterparty || (tx.institution ? institutionName(tx.institution) : 'Transaction')}
                  </span>
                  <span className="shrink-0 text-xs text-[var(--color-ink-secondary)]">
                    {formatIstDate(tx.occurredAt)} · {formatIstTime(tx.occurredAt)}
                  </span>
                </div>

                <div className="mt-3 flex items-center justify-between gap-2">
                  <span
                    className={`font-num text-[18px] font-medium ${
                      tx.direction === 'debit'
                        ? 'text-[var(--color-ink-primary)]'
                        : 'text-[var(--color-positive-text)]'
                    }`}
                  >
                    {formatSignedTxAmount(tx)}
                  </span>

                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {tx.categorySource === 'ai' ? <AiChip /> : null}
                    <CategoryBadge categoryId={tx.categoryId} />
                  </div>
                </div>

                {tx.status === 'needs_review' ? (
                  <div className="mt-2 flex items-center justify-between border-t border-[var(--color-border-faded)] pt-2">
                    <SourceChip source={tx.source} />
                    <span className="rounded-[4px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-2 py-0.5 text-[10px] font-semibold uppercase text-[var(--color-warning-text)]">
                      Needs review
                    </span>
                  </div>
                ) : null}
              </button>
            ))}

            <Link
              to="/transactions"
              className="mt-2 flex items-center justify-center gap-2 py-2.5 text-sm font-semibold text-[var(--color-ink-primary)] hover:text-[var(--color-accent-navy)]"
            >
              <ReceiptText className="h-4 w-4" aria-hidden="true" />
              <span>See All Transactions</span>
            </Link>
          </div>
        )}
      </aside>

      <LazyTransactionDrawer
        transaction={selectedTx}
        onClose={() => setSelectedTx(null)}
        onUpdated={(updated) => setSelectedTx(updated)}
      />
    </div>
  );
}
