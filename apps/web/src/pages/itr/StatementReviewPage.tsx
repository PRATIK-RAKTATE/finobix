import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCheck, Download, FileDown, Mail, RefreshCw, Trash2 } from 'lucide-react';
import type { ItrPackInclude, ItrReviewInvoice, ItrRowVerification, ItrStatementDto } from '@finobix/contracts';
import { useToast } from '../../components/Toast';
import {
  BandBadge,
  ConsentDialog,
  Drawer,
  DownloadButton,
  FilePreview,
  LoadMore,
  Pill,
  SectionTitle,
  Stat,
  UnlockForm,
  errorText,
} from '../../components/itr/ItrUi';
import { ConfirmDialog, EmptyState, ErrorBanner, FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS, FINOBIX_SELECT_CLASS, Skeleton } from '../../components/ui';
import { formatIstDate } from '../../lib/date';
import { BAND_LABELS, downloadFile, formatForeign, itrApi, itrKeys, type ItrBand, type ItrReviewRow } from '../../lib/itr';
import { formatPaise, formatSignedPaise } from '../../lib/money';
import { MappingEditor } from './MappingEditor';
import { InvoiceCard, MatchActions, MatchStatusPill, Reasons } from './MatchActions';
import { MailboxResults } from './OverviewTab';
import { MATCHING_PHASES, StatementSearchProgress, WORKING_PHASES } from './StatementSearchProgress';
import { ACTIVE_STATEMENT, StatementStatusPills, statementTitle } from './StatementsTab';

type Check = 'check1' | 'check2';

function failedChecks(v?: ItrRowVerification): Check[] {
  if (!v) return [];
  const accepted = new Set(v.acceptedChecks ?? []);
  const out: Check[] = [];
  if (v.check1 === 'fail' && !accepted.has('check1')) out.push('check1');
  if (v.check2 !== 'agree' && !accepted.has('check2')) out.push('check2');
  return out;
}

const CHECK_LABEL: Record<Check, string> = { check1: 'Totals check', check2: 'Second read' };
const PARSE_METHOD: Record<NonNullable<ItrStatementDto['parseMethod']>, string> = {
  xlsx_mapped: 'Spreadsheet (mapped)',
  csv_mapped: 'CSV (mapped)',
  pdf_text_ai: 'PDF text + AI',
  pdf_vision_ai: 'PDF vision AI',
  document_text_ai: 'Document text + AI',
  pdf_layout: 'PDF layout',
};

function RowContext({ statementId, rowId }: { statementId: string; rowId: string }) {
  const query = useQuery({
    queryKey: ['itr', 'rows-around', statementId, rowId],
    queryFn: () => itrApi.statementRows(statementId, { around: rowId, radius: 5 }),
  });
  if (query.isLoading) return <Skeleton className="h-40 w-full" />;
  if (query.isError) return <ErrorBanner message={errorText(query.error, 'Could not load nearby rows.')} />;
  return (
    <table className="w-full text-xs">
      <tbody>
        {query.data?.items.map((r) => (
          <tr key={r.id} className={`border-t border-[var(--color-border-faded)] ${r.id === rowId ? 'bg-[#375390]/10 font-semibold' : ''}`}>
            <td className="whitespace-nowrap py-1.5 pr-2 text-[var(--color-ink-secondary)]">{r.date}</td>
            <td className="max-w-[260px] truncate py-1.5 pr-2 text-[var(--color-ink-primary)]">{r.narration}</td>
            <td className={`font-num whitespace-nowrap py-1.5 text-right ${r.direction === 'credit' ? 'text-[var(--color-positive-text)]' : 'text-[var(--color-ink-primary)]'}`}>
              {formatSignedPaise(r.amountPaise, r.direction)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ReviewRow({
  row,
  notice,
  importSelected,
  onToggleImport,
  acceptSelected,
  onToggleAccept,
  onPreview,
}: {
  row: ItrReviewRow;
  notice: string;
  importSelected: boolean;
  onToggleImport: () => void;
  acceptSelected: Set<Check>;
  onToggleAccept: (check: Check) => void;
  onPreview: (invoice: ItrReviewInvoice) => void;
}) {
  const invoices = [...row.linkedInvoices, ...row.otherCandidates];
  if (row.bestInvoice && !invoices.some((i) => i.id === row.bestInvoice!.id)) invoices.unshift(row.bestInvoice);
  const [choice, setChoice] = useState<string | null>(row.linkedInvoices[0]?.id ?? row.bestInvoice?.id ?? null);
  const [expanded, setExpanded] = useState(false);
  const failed = failedChecks(row.verification);
  const linkedIds = new Set(row.linkedInvoices.map((i) => i.id));
  const shown = expanded ? invoices : invoices.slice(0, 1);

  return (
    <li className="grid gap-4 border-t border-[var(--color-border-faded)] px-4 py-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <div className="min-w-0 space-y-1.5">
        <div className="flex items-start gap-2">
          <input type="checkbox" aria-label="Select row for import" className="mt-1" checked={importSelected} onChange={onToggleImport} />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-2">
              <p className="truncate text-sm font-semibold text-[var(--color-ink-primary)]">{row.merchant || row.narration}</p>
              <p className={`font-num shrink-0 text-sm font-semibold ${row.direction === 'credit' ? 'text-[var(--color-positive-text)]' : 'text-[var(--color-ink-primary)]'}`}>
                {formatSignedPaise(row.amountPaise, row.direction)}
              </p>
            </div>
            <p className="truncate text-xs text-[var(--color-ink-secondary)]" title={row.narration}>
              {row.date} · {row.narration}
            </p>
            <p className="text-[11px] text-[var(--color-ink-soft)]">
              {[
                row.ref && `Ref ${row.ref}`,
                row.upiVpa,
                row.cardLast4 && `Card ••${row.cardLast4}`,
                row.page && `Page ${row.page}`,
                row.sheetRow !== undefined && `Row ${row.sheetRow}`,
                row.foreignAmount && formatForeign(row.foreignAmount),
                row.balancePaise !== undefined && `Bal ${formatPaise(row.balancePaise)}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 pl-6">
          {row.direction === 'debit' ? <BandBadge band={row.band} /> : <Pill>Credit</Pill>}
          {row.match ? <MatchStatusPill status={row.match.status} /> : null}
          {!row.grounded ? <Pill tone="warning">Not found in source text</Pill> : null}
          {row.verification?.corroboration === 'sms' ? <Pill tone="positive">SMS ✓</Pill> : null}
          {row.verification?.corroboration === 'email' ? <Pill tone="positive">Email ✓</Pill> : null}
          {row.verification?.corroboration === 'conflict' ? <Pill tone="danger">Conflicts with SMS/email</Pill> : null}
        </div>
        {failed.length ? (
          <div className="ml-6 rounded-[8px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-2 text-[11px] text-[var(--color-warning-text)]">
            {failed.map((check) => (
              <label key={check} className="flex items-center gap-1.5">
                <input type="checkbox" checked={acceptSelected.has(check)} onChange={() => onToggleAccept(check)} />
                Accept failed {CHECK_LABEL[check].toLowerCase()}
                {check === 'check2' && row.verification?.secondRead
                  ? ` (second read: ${row.verification.secondRead.date}, ${formatSignedPaise(row.verification.secondRead.amountPaise, row.verification.secondRead.direction)})`
                  : check === 'check2' && row.verification?.check2 === 'missing_in_second'
                    ? ' (missing in second read)'
                    : ''}
              </label>
            ))}
          </div>
        ) : null}
      </div>

      {row.direction === 'debit' ? (
        <div className="min-w-0 space-y-2">
          {invoices.length ? (
            <>
              {shown.map((inv) => (
                <InvoiceCard
                  key={inv.id}
                  invoice={inv}
                  linked={linkedIds.has(inv.id)}
                  selected={choice === inv.id}
                  onSelect={invoices.length > 1 ? () => setChoice(inv.id) : undefined}
                  onPreview={() => onPreview(inv)}
                />
              ))}
              {invoices.length > 1 ? (
                <button type="button" className="text-xs font-semibold text-[var(--color-ink-secondary)] underline" onClick={() => setExpanded((v) => !v)}>
                  {expanded ? 'Show fewer' : `Show ${invoices.length - 1} alternative${invoices.length > 2 ? 's' : ''}`}
                </button>
              ) : null}
            </>
          ) : (
            <p className="rounded-[10px] border border-dashed border-[var(--color-border)] p-3 text-xs text-[var(--color-ink-secondary)]">
              No invoice found for this payment.
            </p>
          )}
          {!invoices.length && row.reasons.length ? <Reasons reasons={row.reasons} /> : null}
          <MatchActions
            source="statement"
            transactionId={row.id}
            status={row.match?.status ?? null}
            selectedBillIds={choice ? [choice] : []}
            hasCandidates={invoices.length > 0}
            notice={notice}
          />
        </div>
      ) : (
        <p className="self-center text-xs text-[var(--color-ink-soft)]">Credits aren’t matched to bills.</p>
      )}
    </li>
  );
}

export function StatementReviewPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const fy = params.get('fy') ?? '';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const backTo = `/itr?tab=statements${fy ? `&fy=${fy}` : ''}`;

  const [band, setBand] = useState<ItrBand | 'all'>('all');
  const [importIds, setImportIds] = useState<Set<string>>(new Set());
  const [acceptRows, setAcceptRows] = useState<Map<string, Set<Check>>>(new Map());
  const [acceptIssues, setAcceptIssues] = useState<Set<string>>(new Set());
  const [packInclude, setPackInclude] = useState<ItrPackInclude>('confirmed');
  const [searchConsent, setSearchConsent] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showMapping, setShowMapping] = useState(false);
  const [preview, setPreview] = useState<{ invoice: ItrReviewInvoice; rowId: string } | null>(null);

  const consentQuery = useQuery({ queryKey: itrKeys.consent, queryFn: itrApi.consent, staleTime: Infinity, retry: false });
  const notice = consentQuery.data?.notice ?? '';

  const statementQuery = useQuery({
    queryKey: itrKeys.statement(id),
    queryFn: () => itrApi.statement(id),
    refetchInterval: (q) => {
      const s = q.state.data;
      // Keep refreshing until parsing, matching, the bill search and reading the bills found are all done.
      return s && (ACTIVE_STATEMENT.has(s.status) || s.emailSearchStatus === 'queued' || s.emailSearchStatus === 'searching' || s.emailSearchStatus === 'reading'
        || (s.progress && (WORKING_PHASES.has(s.progress.phase) || s.progress.billsReading > 0))) ? 3000 : false;
    },
  });
  const statement = statementQuery.data;
  const statementStatus = statement?.status;
  const verificationStatus = statement?.verification?.status;
  const verificationRevision = statement?.verification?.revision;
  const searchPhase = statement?.progress?.phase;
  const reviewRevision = statement?.reviewRevision;

  useEffect(() => {
    if (statementStatus === 'parsed') {
      // Refresh the rows already loaded when their checks or matches change.
      void queryClient.invalidateQueries({ queryKey: itrKeys.review(id), exact: true });
    }
  }, [id, queryClient, statementStatus, verificationStatus, verificationRevision, searchPhase, reviewRevision]);

  const reviewQuery = useInfiniteQuery({
    queryKey: itrKeys.review(id),
    enabled: statement?.status === 'parsed',
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => itrApi.statementReview(id, { limit: 100, cursor: pageParam }),
    getNextPageParam: (last) => last.pagination.nextCursor ?? undefined,
  });
  const first = reviewQuery.data?.pages[0]?.review;
  const rows = useMemo(() => reviewQuery.data?.pages.flatMap((p) => p.review.rows) ?? [], [reviewQuery.data]);
  const visibleRows = band === 'all' ? rows : rows.filter((r) => r.direction === 'debit' && r.band === band);

  const refresh = () => queryClient.invalidateQueries({ queryKey: itrKeys.all });
  const fail = (title: string) => (err: unknown) => toast({ title, description: errorText(err, 'Try again.'), variant: 'error' });

  const unlock = useMutation({
    mutationFn: ({ password, remember }: { password: string; remember: boolean }) => itrApi.unlockStatement(id, password, remember),
    onSuccess: async () => {
      await refresh();
      toast({ title: 'Unlocking — parsing queued', variant: 'success' });
    },
    onError: fail('Unlock failed'),
  });
  const mapping = useMutation({
    mutationFn: (m: Parameters<typeof itrApi.setStatementMapping>[1]) => itrApi.setStatementMapping(id, m),
    onSuccess: async () => {
      setShowMapping(false);
      await refresh();
      toast({ title: 'Mapping applied — parsing again', variant: 'success' });
    },
    onError: fail('Mapping failed'),
  });
  const reparse = useMutation({
    mutationFn: () => itrApi.reparseStatement(id),
    onSuccess: async () => {
      await refresh();
      toast({ title: 'Parsing again', variant: 'success' });
    },
    onError: fail('Reparse failed'),
  });
  const confirmHigh = useMutation({
    mutationFn: () => itrApi.confirmAllHigh(id),
    onSuccess: async (r) => {
      await refresh();
      toast({
        title: `Confirmed ${r.confirmed} high-confidence match${r.confirmed === 1 ? '' : 'es'}`,
        description: r.skipped.length ? `${r.skipped.length} skipped because they changed.` : undefined,
        variant: 'success',
      });
    },
    onError: fail('Confirm all failed'),
  });
  const searchEmail = useMutation({
    mutationFn: () => itrApi.searchStatementEmail(id),
    onSuccess: async () => {
      setSearchConsent(false);
      await refresh();
      toast({ title: statement?.emailSearchStatus === 'failed' ? 'Resuming the bill search' : 'Searching saved mail and Gmail for missing bills', variant: 'success' });
    },
    onError: (err) => {
      setSearchConsent(false);
      fail('Search failed')(err);
    },
  });
  const acceptVerification = useMutation({
    mutationFn: () =>
      itrApi.acceptVerification(id, {
        revision: statement!.verification!.revision,
        rows: [...acceptRows.entries()].filter(([, c]) => c.size).map(([rowId, c]) => ({ id: rowId, checks: [...c] })),
        issues: [...acceptIssues],
      }),
    onSuccess: async (s) => {
      setAcceptRows(new Map());
      setAcceptIssues(new Set());
      await refresh();
      toast({ title: s.verification?.status === 'verified' ? 'Statement verified — matching will run' : 'Differences accepted', variant: 'success' });
    },
    onError: fail('Could not accept'),
  });
  const importRows = useMutation({
    mutationFn: () => itrApi.importStatementRows(id, [...importIds]),
    onSuccess: async (r) => {
      setImportIds(new Set());
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ['transactions'] }), queryClient.invalidateQueries({ queryKey: ['summary'] })]);
      toast({
        title: `Imported ${r.imported} row${r.imported === 1 ? '' : 's'} into Finobix`,
        description: `${r.duplicates} already present · ${r.skipped} skipped (unverified rows can’t be imported)`,
        variant: 'success',
      });
    },
    onError: fail('Import failed'),
  });
  const remove = useMutation({
    mutationFn: () => itrApi.deleteStatement(id),
    onSuccess: async () => {
      await refresh();
      toast({ title: 'Statement removed', variant: 'info' });
      navigate(backTo);
    },
    onError: (err) => {
      setConfirmDelete(false);
      fail('Delete failed')(err);
    },
  });

  const acceptCount = [...acceptRows.values()].reduce((n, c) => n + c.size, 0) + acceptIssues.size;

  if (statementQuery.isLoading) {
    return (
      <div className="finobix-page-in space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (statementQuery.isError || !statement) {
    return (
      <div className="finobix-page-in space-y-4">
        <Link to={backTo} className={FINOBIX_SECONDARY_BTN_CLASS}>
          <ArrowLeft className="h-3.5 w-3.5" /> Statements
        </Link>
        <ErrorBanner message={errorText(statementQuery.error, 'Could not load the statement.')} onRetry={() => void statementQuery.refetch()} />
      </div>
    );
  }

  const v = statement.verification;
  const verified = v?.status === 'verified';
  const phase = statement.progress?.phase;
  const matchingNow = !!statement.matchingPending || (!!phase && MATCHING_PHASES.has(phase));
  const searchingNow = statement.emailSearchStatus === 'queued' || statement.emailSearchStatus === 'searching' || statement.emailSearchStatus === 'reading';
  const canAddGmail = phase === 'saved_mail' && !statement.gmailSearchRequested;
  const isSpreadsheet = statement.mimeType !== 'application/pdf' && !!(statement.mappingPreview || statement.columnMapping);
  const pendingIssues = v ? v.check1.issues.filter((i) => !v.acceptedIssues.includes(i)) : [];
  const pendingExtra = v ? v.check2.extraRows.filter((r) => !v.acceptedIssues.includes(r.id)) : [];

  return (
    <div className="finobix-page-in space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-2">
          <Link to={backTo} className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-ink-secondary)] hover:text-[var(--color-ink-primary)]">
            <ArrowLeft className="h-3.5 w-3.5" /> ITR Help · Statements
          </Link>
          <h1 className="text-[22px] font-semibold tracking-tight text-[var(--color-ink-primary)]">{statementTitle(statement)}</h1>
          <p className="text-sm text-[var(--color-ink-secondary)]">
            {statement.filename}
            {statement.periodFrom && statement.periodTo ? ` · ${statement.periodFrom} → ${statement.periodTo}` : ''} · FY {statement.fy}
          </p>
          <StatementStatusPills statement={statement} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {statement.hasOriginal ? (
            <DownloadButton path={itrApi.statementFilePath(id)} filename={statement.filename}>
              Original
            </DownloadButton>
          ) : null}
          {statement.status === 'parsed' ? (
            <div className="flex items-center gap-1">
              <select
                aria-label="Pack contents"
                value={packInclude}
                onChange={(e) => setPackInclude(e.target.value as ItrPackInclude)}
                className={`${FINOBIX_SELECT_CLASS} h-[38px] w-auto`}
              >
                <option value="confirmed">Confirmed bills</option>
                <option value="high">Confirmed + High</option>
                <option value="all">All matched</option>
              </select>
              <button
                type="button"
                className={FINOBIX_SECONDARY_BTN_CLASS}
                onClick={() =>
                  downloadFile(itrApi.statementPackPath(id, packInclude), `statement-pack-${id}.zip`).catch(fail('Download failed'))
                }
              >
                <FileDown className="h-3.5 w-3.5" /> Statement pack
              </button>
            </div>
          ) : null}
          {!ACTIVE_STATEMENT.has(statement.status) ? (
            <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={reparse.isPending} onClick={() => reparse.mutate()}>
              <RefreshCw className="h-3.5 w-3.5" /> Reparse
            </button>
          ) : null}
          <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} onClick={() => setConfirmDelete(true)}>
            <Trash2 className="h-3.5 w-3.5" /> Remove
          </button>
        </div>
      </div>

      {ACTIVE_STATEMENT.has(statement.status) ? (
        <div className="finobix-card flex items-center gap-3 p-5 text-sm text-[var(--color-ink-secondary)]">
          <RefreshCw className="h-4 w-4 animate-spin" /> Reading and verifying the statement. This page updates automatically.
        </div>
      ) : null}

      {statement.status === 'error' ? (
        <ErrorBanner title="Could not parse this statement" message={statement.error ?? 'Unknown error.'} onRetry={() => reparse.mutate()} />
      ) : null}

      {statement.status === 'needs_password' ? (
        <div className="finobix-card max-w-lg p-5">
          <UnlockForm label="This statement PDF is password-protected." pending={unlock.isPending} onSubmit={(password, remember) => unlock.mutate({ password, remember })} />
        </div>
      ) : null}

      {statement.status === 'needs_mapping' || (showMapping && isSpreadsheet) ? (
        <section className="finobix-card p-5">
          <SectionTitle>Map spreadsheet columns</SectionTitle>
          <MappingEditor statement={statement} pending={mapping.isPending} onSubmit={(m) => mapping.mutate(m)} />
        </section>
      ) : null}

      {statement.status === 'parsed' ? (
        <>
          {/* Summary */}
          <section className="finobix-card p-5">
            <SectionTitle
              action={
                isSpreadsheet && !showMapping ? (
                  <button type="button" className="text-xs font-semibold underline" onClick={() => setShowMapping(true)}>
                    Edit column mapping
                  </button>
                ) : null
              }
            >
              Statement summary
            </SectionTitle>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Stat label="Opening" value={statement.openingBalancePaise != null ? formatPaise(statement.openingBalancePaise) : '—'} />
              <Stat label="Closing" value={statement.closingBalancePaise != null ? formatPaise(statement.closingBalancePaise) : '—'} />
              <Stat label="Debits" value={statement.debitTotalPaise != null ? formatPaise(statement.debitTotalPaise) : '—'} />
              <Stat label="Credits" value={statement.creditTotalPaise != null ? formatPaise(statement.creditTotalPaise) : '—'} />
              <Stat label="Rows" value={statement.txnCount ?? '—'} hint={statement.pages ? `${statement.pages} pages` : undefined} />
              <Stat
                label="Read with"
                value={<span className="text-sm">{statement.parseMethod ? PARSE_METHOD[statement.parseMethod] : '—'}</span>}
                hint={`AI cost $${statement.costUsd.toFixed(3)}`}
              />
            </div>
            {statement.checks ? (
              <div className="mt-4 flex flex-wrap gap-2 text-xs">
                <Pill tone={statement.checks.balanceReconciles === false ? 'danger' : statement.checks.balanceReconciles ? 'positive' : 'neutral'}>
                  Balance {statement.checks.balanceReconciles === null ? 'not checked' : statement.checks.balanceReconciles ? 'reconciles' : 'does not reconcile'}
                </Pill>
                <Pill tone={statement.checks.runningBalanceBreaks ? 'warning' : 'positive'}>{statement.checks.runningBalanceBreaks} running-balance breaks</Pill>
                <Pill tone={statement.checks.ungroundedRows ? 'warning' : 'positive'}>{statement.checks.ungroundedRows} rows not found in source</Pill>
                {statement.corroborationConflicts ? <Pill tone="danger">{statement.corroborationConflicts} conflicts with SMS/email</Pill> : null}
              </div>
            ) : null}
          </section>

          {/* Verification */}
          {v ? (
            <section className="finobix-card p-5">
              <SectionTitle
                action={
                  acceptCount ? (
                    <button type="button" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={acceptVerification.isPending} onClick={() => acceptVerification.mutate()}>
                      Accept {acceptCount} selected difference{acceptCount === 1 ? '' : 's'}
                    </button>
                  ) : null
                }
              >
                Verification
              </SectionTitle>
              <div className="flex flex-wrap items-center gap-2">
                {verified ? <Pill tone="positive">Verified</Pill> : <Pill tone="warning">Needs review</Pill>}
                <Pill tone={v.check1.result === 'pass' ? 'positive' : v.check1.result === 'fail' ? 'danger' : 'neutral'}>Totals check: {v.check1.result}</Pill>
                <Pill tone={v.check2.result === 'agree' ? 'positive' : v.check2.result === 'differs' ? 'danger' : 'neutral'}>
                  Second read ({v.check2.method}): {v.check2.result}
                  {v.check2.differences ? ` · ${v.check2.differences} differences` : ''}
                </Pill>
              </div>
              {(v.check1.printedDebitTotalPaise != null || v.check1.printedCreditTotalPaise != null) && (
                <p className="mt-3 text-xs text-[var(--color-ink-secondary)]">
                  Printed on statement:{' '}
                  {v.check1.printedDebitTotalPaise != null ? `debits ${formatPaise(v.check1.printedDebitTotalPaise)}` : ''}
                  {v.check1.printedCreditTotalPaise != null ? ` · credits ${formatPaise(v.check1.printedCreditTotalPaise)}` : ''}
                  {v.check1.printedTransactionCount != null ? ` · ${v.check1.printedTransactionCount} transactions` : ''}
                </p>
              )}
              {pendingIssues.length || pendingExtra.length ? (
                <ul className="mt-3 space-y-1.5 text-xs text-[var(--color-ink-primary)]">
                  {pendingIssues.map((issue) => (
                    <li key={issue}>
                      <label className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={acceptIssues.has(issue)}
                          onChange={() =>
                            setAcceptIssues((prev) => {
                              const next = new Set(prev);
                              if (next.has(issue)) next.delete(issue);
                              else next.add(issue);
                              return next;
                            })
                          }
                        />
                        Accept: {issue}
                      </label>
                    </li>
                  ))}
                  {pendingExtra.map((extra) => (
                    <li key={extra.id}>
                      <label className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={acceptIssues.has(extra.id)}
                          onChange={() =>
                            setAcceptIssues((prev) => {
                              const next = new Set(prev);
                              if (next.has(extra.id)) next.delete(extra.id);
                              else next.add(extra.id);
                              return next;
                            })
                          }
                        />
                        Accept: second read found an extra row — {extra.date}, {formatSignedPaise(extra.amountPaise, extra.direction)}
                      </label>
                    </li>
                  ))}
                </ul>
              ) : null}
              {!verified ? (
                <p className="mt-3 text-xs text-[var(--color-ink-secondary)]">
                  Rows whose checks failed are flagged below. Accept only differences you’ve checked against the original — matching and
                  imports wait until the statement is verified.
                </p>
              ) : null}
              {statement.missingSms?.length ? (
                <div className="mt-4">
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                    In your SMS but not on this statement
                  </p>
                  <ul className="space-y-1 text-xs text-[var(--color-ink-primary)]">
                    {statement.missingSms.map((m) => (
                      <li key={m.transactionId}>
                        {m.date} · {formatSignedPaise(m.amountPaise, m.direction)}
                        {m.reference ? ` · Ref ${m.reference}` : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {statement.mailboxes?.length ? (
                <div className="mt-4">
                  <MailboxResults mailboxes={statement.mailboxes} />
                </div>
              ) : null}
            </section>
          ) : (
            <div className="finobix-card flex flex-wrap items-center justify-between gap-3 p-5 text-sm text-[var(--color-ink-secondary)]">
              This statement was parsed before verification existed.
              <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} onClick={() => reparse.mutate()}>
                Reparse to verify
              </button>
            </div>
          )}

          {/* Matching */}
          <section className="finobix-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="flex flex-wrap items-center gap-1.5">
                {(['all', 'high', 'medium', 'low', 'not_found'] as const).map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setBand(b)}
                    className={`inline-flex h-[30px] items-center gap-1 rounded-[6px] px-2.5 text-[11px] font-semibold uppercase tracking-[0.04em] transition ${
                      band === b
                        ? 'bg-[#20294C] text-white dark:bg-white dark:text-[#20294C]'
                        : 'border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-ink-primary)]'
                    }`}
                  >
                    {b === 'all' ? 'All rows' : BAND_LABELS[b]}
                    {b !== 'all' && first ? <span className="font-num opacity-80">{first.totals[b]}</span> : null}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={FINOBIX_SECONDARY_BTN_CLASS}
                  disabled={!verified || searchEmail.isPending || (searchingNow && !canAddGmail) || matchingNow}
                  title={!verified ? 'Verify the statement first' : searchingNow && !canAddGmail ? 'The search is running' : matchingNow ? 'Wait for matching to finish' : undefined}
                  onClick={() => setSearchConsent(true)}
                >
                  <Mail className="h-3.5 w-3.5" /> {phase === 'failed' ? 'Resume bill search' : 'Search email for missing'}
                </button>
                <button
                  type="button"
                  className={FINOBIX_PRIMARY_BTN_CLASS}
                  disabled={!verified || confirmHigh.isPending || !first?.totals.high || matchingNow || phase === 'reading_bills' || !!statement.matchingError}
                  title={!verified ? 'Verify the statement first' : matchingNow ? 'Wait for matching to finish' : undefined}
                  onClick={() => confirmHigh.mutate()}
                >
                  <CheckCheck className="h-3.5 w-3.5" /> Confirm all High
                </button>
              </div>
            </div>
            <StatementSearchProgress statement={statement} resuming={searchEmail.isPending} onResume={() => setSearchConsent(true)} />

            {importIds.size ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] px-4 py-2.5 text-xs">
                <span className="text-[var(--color-ink-primary)]">{importIds.size} row(s) selected</span>
                <div className="flex gap-2">
                  <button type="button" className="font-semibold underline" onClick={() => setImportIds(new Set())}>
                    Clear
                  </button>
                  <button type="button" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={importRows.isPending || importIds.size > 200} onClick={() => importRows.mutate()}>
                    <Download className="h-3.5 w-3.5" /> Import into Finobix
                  </button>
                </div>
              </div>
            ) : null}

            {reviewQuery.isLoading ? (
              <div className="p-4">
                <Skeleton className="h-48 w-full" />
              </div>
            ) : reviewQuery.isError ? (
              <div className="p-4">
                <ErrorBanner message={errorText(reviewQuery.error, 'Could not load rows.')} onRetry={() => void reviewQuery.refetch()} />
              </div>
            ) : !visibleRows.length ? (
              <div className="p-4">
                <EmptyState icon={<CheckCheck className="h-5 w-5" />} title="No rows here" description="Nothing in this group among the loaded rows." />
              </div>
            ) : (
              <ul>
                {visibleRows.map((row) => (
                  <ReviewRow
                    key={`${row.id}:${row.updatedAt}:${row.match?.updatedAt ?? ''}`}
                    row={row}
                    notice={notice}
                    importSelected={importIds.has(row.id)}
                    onToggleImport={() =>
                      setImportIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(row.id)) next.delete(row.id);
                        else next.add(row.id);
                        return next;
                      })
                    }
                    acceptSelected={acceptRows.get(row.id) ?? new Set()}
                    onToggleAccept={(check) =>
                      setAcceptRows((prev) => {
                        const next = new Map(prev);
                        const set = new Set(next.get(row.id) ?? []);
                        if (set.has(check)) set.delete(check);
                        else set.add(check);
                        next.set(row.id, set);
                        return next;
                      })
                    }
                    onPreview={(invoice) => setPreview({ invoice, rowId: row.id })}
                  />
                ))}
              </ul>
            )}
            <div className="p-3">
              <LoadMore hasMore={!!reviewQuery.hasNextPage} loading={reviewQuery.isFetchingNextPage} onClick={() => void reviewQuery.fetchNextPage()} />
            </div>
          </section>

          {first?.billsWithoutPayment.length ? (
            <section className="finobix-card p-5">
              <SectionTitle>Bills with no payment on this statement</SectionTitle>
              <div className="grid gap-2 md:grid-cols-2">
                {first.billsWithoutPayment.map((inv) => (
                  <InvoiceCard key={inv.id} invoice={inv} />
                ))}
              </div>
            </section>
          ) : null}
        </>
      ) : null}

      <Drawer
        open={!!preview}
        onClose={() => setPreview(null)}
        wide
        title={preview?.invoice.vendor || preview?.invoice.filename || 'Invoice'}
        subtitle={preview ? `${preview.invoice.filename}${preview.invoice.foundIn ? ` · Found in ${preview.invoice.foundIn}` : ''}` : null}
      >
        {preview ? (
          <div className="grid gap-5 lg:grid-cols-2">
            <div>
              <SectionTitle>Invoice</SectionTitle>
              {preview.invoice.fileUrl ? (
                <FilePreview path={preview.invoice.fileUrl} filename={preview.invoice.filename} className="h-[560px]" />
              ) : (
                <p className="text-xs text-[var(--color-ink-secondary)]">No original stored.</p>
              )}
            </div>
            <div className="space-y-4">
              <SectionTitle>Statement rows around this payment</SectionTitle>
              <RowContext statementId={id} rowId={preview.rowId} />
              <InvoiceCard invoice={preview.invoice} />
              {preview.invoice.invoiceDate ? (
                <p className="text-xs text-[var(--color-ink-secondary)]">Invoice dated {formatIstDate(preview.invoice.invoiceDate)}</p>
              ) : null}
            </div>
          </div>
        ) : null}
      </Drawer>

      <ConsentDialog
        open={searchConsent}
        notice={notice}
        title="Search saved mail and Gmail for missing bills"
        confirmLabel="Search"
        pending={searchEmail.isPending}
        onConfirm={() => searchEmail.mutate()}
        onCancel={() => setSearchConsent(false)}
      />
      <ConfirmDialog
        open={confirmDelete}
        title="Remove this statement?"
        description="Its parsed rows and payment matches are deleted. Bills stay."
        confirmLabel="Remove"
        destructive
        isPending={remove.isPending}
        onConfirm={() => remove.mutate()}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  );
}
