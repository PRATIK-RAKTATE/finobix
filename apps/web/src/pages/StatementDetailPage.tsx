import { useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, CheckCircle2, Download, RotateCcw, Search, X } from 'lucide-react';
import type { StatementExtraction, StatementRow } from '@finobix/contracts';
import { StatementReconciliation } from '../components/statements/StatementReconciliation';
import { StatementAccount } from '../components/statements/StatementAccount';
import { StatementStatus, formatDay, statementSummary } from '../components/statements/StatementStatus';
import { useToast } from '../components/Toast';
import {
  EmptyState, ErrorBanner, FINOBIX_INPUT_CLASS, FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS, PageHeader, Skeleton, SkeletonCard, SkeletonRows, FINOBIX_SELECT_CLASS,
} from '../components/ui';
import { requestBlob } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatPaise } from '../lib/money';
import { isInProgress, statementsApi } from '../lib/statements';
import { searchRows } from '../lib/statementSearch';
import { BillCell, RowBillsPanel } from '../components/statements/RowBills';

const POLL_MS = 4_000;

export function StatementDetailPage() {
  const { id = '' } = useParams();
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<'all' | 'flagged' | 'has_bill' | 'missing_bill'>('all');
  const [search, setSearch] = useState('');
  const [openRow, setOpenRow] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const statement = useQuery({
    queryKey: ['statement', user?.id, id],
    queryFn: () => statementsApi.get(id),
    // Polls while the statement is being read or its bills are being matched.
    refetchInterval: (q) => (q.state.data && (isInProgress(q.state.data.extraction.status) || (q.state.data.billMatching && q.state.data.bills && q.state.data.bills.status !== 'done')) ? POLL_MS : false),
  });
  const extraction = statement.data?.extraction;
  const bills = statement.data?.billMatching ? statement.data.bills : null;
  // Rows are reloaded whenever the extraction changes (a re-read replaces them).
  const rows = useQuery({
    queryKey: ['statement-rows', user?.id, id, extraction?.status, extraction?.rowCount, extraction?.updatedAt, bills?.status, bills?.finishedAt, bills?.withBill, bills?.withCandidates],
    queryFn: ({ signal }) => statementsApi.rows(id, signal),
    enabled: !!extraction && extraction.rowCount > 0,
  });
  const allRows = useMemo(() => rows.data ?? [], [rows.data]);
  const found = useMemo(() => searchRows(allRows, search), [allRows, search]);
  const shown = found.filter((r) => filter === 'all' || (filter === 'flagged' ? r.flags.length > 0
    : filter === 'has_bill' ? r.bill?.state === 'found' : r.bill !== null && r.bill.state !== 'found' && r.bill.state !== 'no_email'));
  /** Automatic matching; without it the Bill column still opens the mail search. */
  const auto = !!statement.data?.billMatching;
  const showBills = allRows.some((r) => r.bill);
  const opened = openRow === null ? null : allRows.find((r) => r.index === openRow) ?? null;

  async function act(run: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await run();
      toast({ title: done, variant: 'success' });
      await queryClient.invalidateQueries({ queryKey: ['statement', user?.id, id] });
      await queryClient.invalidateQueries({ queryKey: ['statement-uploads', user?.id] });
    } catch (error) {
      toast({ title: 'Something went wrong', description: error instanceof Error ? error.message : undefined, variant: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    try {
      const { blob } = await requestBlob(`/v1/statements/${encodeURIComponent(id)}/file`);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = statement.data?.filename ?? 'statement.pdf';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (error) {
      toast({ title: 'Download failed', description: error instanceof Error ? error.message : undefined, variant: 'error' });
    }
  }

  if (statement.isPending) {
    return (
      <div className="space-y-6">
        <BackLink />
        <div className="space-y-2.5">
          <Skeleton className="h-6 w-64 max-w-full" />
          <Skeleton className="h-3.5 w-80 max-w-full" />
        </div>
        <SkeletonCard lines={1} />
        <SkeletonCard lines={2} />
        <SkeletonRows rows={8} />
      </div>
    );
  }
  if (statement.isError) {
    return (
      <div className="space-y-4">
        <BackLink />
        <ErrorBanner title="Could not load this statement" message={statement.error.message} onRetry={() => void statement.refetch()} />
      </div>
    );
  }
  const s = statement.data;
  const e = s.extraction;
  const canRetry = !isInProgress(e.status) && e.status !== 'needs_password';

  return (
    <div className="finobix-page-in space-y-6">
      <BackLink />
      <PageHeader
        title={s.filename}
        subtitle={statementSummary(e) || undefined}
        action={
          <div className="flex flex-wrap gap-2">
            <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} onClick={() => void download()}>
              <Download className="h-4 w-4" aria-hidden="true" /> Original PDF
            </button>
            {canRetry ? (
              <button
                type="button"
                className={FINOBIX_SECONDARY_BTN_CLASS}
                disabled={busy}
                onClick={() => void act(() => statementsApi.retry(id), 'Reading the statement again.')}
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" /> Read again
              </button>
            ) : null}
          </div>
        }
      />

      <section className="finobix-card space-y-3 p-4" aria-label="Reading status">
        <div className="flex flex-wrap items-center gap-3">
          <StatementStatus extraction={e} />
          <p className="text-sm text-[var(--color-ink-secondary)]">{statusText(e)}</p>
        </div>
        {e.status === 'needs_password' ? <PasswordForm busy={busy} onSubmit={(p) => act(() => statementsApi.password(id, p), 'Unlocked. Reading the statement now.')} /> : null}
        {e.error && e.status !== 'needs_password' ? <p className="text-sm text-[var(--color-danger-text)]">{e.error}</p> : null}
        {e.problems.length ? (
          <ul className="space-y-1 text-sm text-[var(--color-warning-text)]">
            {e.problems.map((p) => (
              <li key={p} className="flex gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{p}</li>
            ))}
          </ul>
        ) : null}
      </section>

      <StatementAccount statement={s} />
      <StatementReconciliation statement={s} />

      {e.rowCount > 0 ? <Totals e={e} /> : null}

      <section aria-labelledby="rows-title" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="rows-title" className="text-lg font-semibold">
            Transactions{allRows.length ? ` (${allRows.length})` : ''}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-2">
              Show
              <select className={`${FINOBIX_SELECT_CLASS} min-w-44`} value={filter} onChange={(ev) => setFilter(ev.currentTarget.value as typeof filter)}>
                <option value="all">All rows</option>
                {auto && showBills ? <option value="has_bill">Charges with a bill</option> : null}
                {auto && showBills ? <option value="missing_bill">Charges without a bill</option> : null}
                {e.flaggedRows > 0 ? <option value="flagged">Rows to check ({e.flaggedRows})</option> : null}
              </select>
            </label>
          </div>
        </div>
        {allRows.length ? (
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-0 flex-1 basis-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--color-ink-secondary)]" aria-hidden="true" />
              <input
                type="text" inputMode="search" enterKeyHint="search" className={`${FINOBIX_INPUT_CLASS} !pl-9 !pr-9`} value={search} onChange={(ev) => setSearch(ev.currentTarget.value)}
                placeholder="Merchant, reference, 500, 500-1000, 12 dec…" aria-label="Search this statement"
              />
              {search ? (
                <button type="button" className="absolute right-1 top-1/2 -translate-y-1/2 p-2 text-[var(--color-ink-secondary)] hover:text-[var(--color-ink-primary)]" onClick={() => setSearch('')} aria-label="Clear the search">
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>
            <p role="status" className="text-sm tabular-nums text-[var(--color-ink-secondary)]">{search.trim() || filter !== 'all' ? `${shown.length} of ${allRows.length} rows` : ''}</p>
          </div>
        ) : null}
        {showBills && bills ? (
          <p className="text-sm text-[var(--color-ink-secondary)]">
            Bills in mail: <span className="font-semibold text-[var(--color-ink-primary)]">{bills.withBill} of {bills.debitRows} charges</span>
            {bills.withCandidates ? ` · ${bills.withCandidates} with possible bills to confirm` : ''}
            {bills.noEmail ? ` · ${bills.noEmail} with no email to search, not counted` : ''}
          </p>
        ) : null}
        {e.rowCount === 0 ? (
          <EmptyState
            icon={<AlertTriangle className="h-5 w-5" aria-hidden="true" />}
            title={isInProgress(e.status) ? 'Transactions appear when reading finishes' : 'No transactions found'}
            description={isInProgress(e.status) ? 'This page updates by itself.' : 'Nothing was read from this statement.'}
          />
        ) : rows.isPending ? (
          <SkeletonRows rows={Math.min(e.rowCount, 12)} />
        ) : rows.isError ? (
          <ErrorBanner title="Could not load the transactions" message={rows.error.message} onRetry={() => void rows.refetch()} />
        ) : search.trim() && !shown.length ? (
          <EmptyState
            icon={<Search className="h-5 w-5" aria-hidden="true" />}
            title="No rows match"
            description={`Nothing in ${filter === 'all' ? 'this statement' : 'the rows shown'} matches "${search.trim()}".`}
            action={<button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} onClick={() => { setSearch(''); setFilter('all'); }}>Show all rows</button>}
          />
        ) : (
          <RowsTable rows={shown} showBalance={allRows.some((r) => r.balancePaise !== null)} auto={auto} onOpenBill={showBills ? setOpenRow : null} />
        )}
      </section>
      {opened ? <RowBillsPanel statementId={id} row={opened} auto={auto} onClose={() => setOpenRow(null)} /> : null}
    </div>
  );
}

function BackLink() {
  return (
    <Link to="/statements" className="inline-flex items-center gap-1 text-sm font-semibold text-[var(--color-ink-secondary)] hover:text-[var(--color-ink-primary)]">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All statements
    </Link>
  );
}

function statusText(e: StatementExtraction): string {
  switch (e.status) {
    case 'queued': return 'Waiting for its turn. This page updates by itself.';
    case 'reading': return e.pagesTotal ? `Read ${e.pagesRead} of ${e.pagesTotal} pages. Every page is checked before it is accepted.` : 'Opening the PDF…';
    case 'verified': return `All ${e.rowCount} transactions were read and pass every check.`;
    case 'needs_review': return `${e.rowCount} transactions read; ${e.flaggedRows} could not be confirmed. Check the rows marked below against the PDF.`;
    case 'needs_password': return 'This PDF is locked. Enter its password to read it.';
    case 'failed': return 'This statement could not be read.';
  }
}

function Totals({ e }: { e: StatementExtraction }) {
  const card = e.kind === 'credit_card';
  const items: { label: string; value: number | null }[] = [
    { label: card ? 'Previous balance' : 'Opening balance', value: e.openingPaise },
    { label: card ? 'Charges (debits)' : 'Money out (debits)', value: e.debitPaise },
    { label: card ? 'Payments & credits' : 'Money in (credits)', value: e.creditPaise },
    { label: card ? 'Total due' : 'Closing balance', value: e.closingPaise },
  ];
  return (
    <section className="finobix-card p-4" aria-label="Statement totals">
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {items.map((item) => (
          <div key={item.label}>
            <dt className="text-xs text-[var(--color-ink-secondary)]">{item.label}</dt>
            <dd className="mt-1 text-base font-semibold tabular-nums">{item.value === null ? '—' : formatPaise(item.value)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 flex items-center gap-2 text-sm">
        {e.reconciled === true ? (
          <><CheckCircle2 className="h-4 w-4 text-[var(--color-positive-text)]" aria-hidden="true" /> {card ? 'Previous balance + charges − credits' : 'Opening + credits − debits'} equals the printed {card ? 'total due' : 'closing balance'}{e.differencePaise ? ` (printed rounded to the rupee, ${formatPaise(Math.abs(e.differencePaise))} apart)` : ' exactly'}.</>
        ) : e.reconciled === false ? (
          <><AlertTriangle className="h-4 w-4 text-[var(--color-warning-text)]" aria-hidden="true" /> The transactions differ from the printed {card ? 'total due' : 'closing balance'} by {formatPaise(Math.abs(e.differencePaise ?? 0))}.</>
        ) : (
          <span className="text-[var(--color-ink-secondary)]">The statement does not print the balances needed to check the total.</span>
        )}
      </p>
    </section>
  );
}

function RowsTable({ rows, showBalance, auto, onOpenBill }: { rows: StatementRow[]; showBalance: boolean; auto: boolean; onOpenBill: ((index: number) => void) | null }) {
  if (!rows.length) return <p className="text-sm text-[var(--color-ink-secondary)]">No rows to show.</p>;
  return (
    <div className="finobix-card overflow-x-auto">
      {/* Phone: amounts and bills are visible without scrolling sideways. */}
      <ul className="divide-y divide-[var(--color-border-faded)] text-sm md:hidden">
        {rows.map((r) => (
          <li key={r.index} className={`space-y-2 px-4 py-3 ${r.flags.length ? 'bg-[var(--color-warning-bg)]' : ''}`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="break-words font-medium">{r.narration}</p>
                <p className="mt-0.5 break-words text-xs text-[var(--color-ink-secondary)]">
                  {formatDay(r.date)} · Row {r.index + 1}, page {r.page}{r.ref ? ` · Ref ${r.ref}` : ''}
                </p>
              </div>
              <p className={`shrink-0 font-semibold tabular-nums ${r.direction === 'credit' ? 'text-[var(--color-positive-text)]' : ''}`}>
                {r.direction === 'credit' ? '+' : '−'}{formatPaise(r.amountPaise)}
              </p>
            </div>
            {r.flags.length ? <p className="text-xs text-[var(--color-warning-text)]">{r.flags.join(' · ')}</p> : null}
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs tabular-nums text-[var(--color-ink-secondary)]">{showBalance && r.balancePaise !== null ? `Balance ${formatPaise(r.balancePaise)}` : ''}</p>
              {onOpenBill ? <BillCell row={r} auto={auto} onOpen={() => onOpenBill(r.index)} /> : null}
            </div>
          </li>
        ))}
      </ul>
      <table className="hidden w-full text-sm md:table">
        <thead className="bg-[var(--color-surface-muted)] text-left text-xs text-[var(--color-ink-secondary)]">
          <tr>
            <th scope="col" className="px-3 py-2 font-semibold">#</th>
            <th scope="col" className="px-3 py-2 font-semibold">Date</th>
            <th scope="col" className="px-3 py-2 font-semibold">Description</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Debit</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Credit</th>
            {showBalance ? <th scope="col" className="px-3 py-2 text-right font-semibold">Balance</th> : null}
            {onOpenBill ? <th scope="col" className="px-3 py-2 text-right font-semibold">Bill</th> : null}
            <th scope="col" className="px-3 py-2 font-semibold"><span className="sr-only">Check</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--color-border-faded)]">
          {rows.map((r) => (
            <tr key={r.index} className={r.flags.length ? 'bg-[var(--color-warning-bg)]' : undefined}>
              <td className="px-3 py-2 tabular-nums text-[var(--color-ink-secondary)]">{r.index + 1}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{formatDay(r.date)}</td>
              <td className="px-3 py-2">
                <p className="break-words">{r.narration}</p>
                <p className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">
                  Page {r.page}{r.ref ? ` · Ref ${r.ref}` : ''}
                </p>
                {r.flags.length ? <p className="mt-1 text-xs text-[var(--color-warning-text)]">{r.flags.join(' · ')}</p> : null}
              </td>
              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{r.direction === 'debit' ? formatPaise(r.amountPaise) : ''}</td>
              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-[var(--color-positive-text)]">{r.direction === 'credit' ? formatPaise(r.amountPaise) : ''}</td>
              {showBalance ? <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{r.balancePaise === null ? '' : formatPaise(r.balancePaise)}</td> : null}
              {onOpenBill ? <td className="px-3 py-2"><BillCell row={r} auto={auto} onOpen={() => onOpenBill(r.index)} /></td> : null}
              <td className="px-3 py-2">
                {r.flags.length
                  ? <AlertTriangle className="h-4 w-4 text-[var(--color-warning-text)]" aria-label="Needs checking" />
                  : <CheckCircle2 className="h-4 w-4 text-[var(--color-positive-text)]" aria-label="Checked" />}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PasswordForm({ busy, onSubmit }: { busy: boolean; onSubmit: (password: string) => Promise<void> }) {
  const [password, setPassword] = useState('');
  function submit(ev: FormEvent) {
    ev.preventDefault();
    if (password) void onSubmit(password).then(() => setPassword(''));
  }
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-sm">
        PDF password
        <input type="password" autoComplete="off" className={FINOBIX_INPUT_CLASS} value={password} onChange={(ev) => setPassword(ev.currentTarget.value)} />
      </label>
      <button type="submit" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={busy || !password}>Unlock</button>
      <p className="w-full text-xs text-[var(--color-ink-secondary)]">Saved encrypted, and tried on other locked PDFs from the same bank.</p>
    </form>
  );
}
