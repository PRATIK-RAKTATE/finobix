import { useState } from 'react';
import { Link } from 'react-router';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileInput, FileStack, Trash2 } from 'lucide-react';
import type { ItrStatementDto } from '@finobix/contracts';
import { useToast } from '../../components/Toast';
import { Dropzone, LoadMore, Pill, SectionTitle, errorText, type Tone } from '../../components/itr/ItrUi';
import { ConfirmDialog, EmptyState, ErrorBanner, FINOBIX_SECONDARY_BTN_CLASS, FINOBIX_SELECT_CLASS, Skeleton } from '../../components/ui';
import { formatRelativeTime } from '../../lib/date';
import { ITR_STATEMENT_STATUS_LABELS, itrApi, itrKeys } from '../../lib/itr';
import { formatPaise } from '../../lib/money';

const STATUS_TONE: Record<ItrStatementDto['status'], Tone> = {
  storing: 'info',
  uploaded: 'info',
  parsing: 'info',
  needs_password: 'warning',
  needs_mapping: 'warning',
  parsed: 'positive',
  error: 'danger',
};
export const ACTIVE_STATEMENT = new Set<ItrStatementDto['status']>(['storing', 'uploaded', 'parsing']);

const KIND_LABEL: Record<NonNullable<ItrStatementDto['kind']>, string> = {
  bank: 'Bank account',
  credit_card: 'Credit card',
  upi: 'UPI',
  wallet: 'Wallet',
  unknown: 'Statement',
};

export function StatementStatusPills({ statement }: { statement: ItrStatementDto }) {
  return (
    <span className="flex flex-wrap gap-1">
      <Pill tone={STATUS_TONE[statement.status]}>{ITR_STATEMENT_STATUS_LABELS[statement.status]}</Pill>
      {statement.status === 'parsed' && statement.verification ? (
        statement.verification.status === 'verified' ? (
          <Pill tone="positive">Verified</Pill>
        ) : (
          <Pill tone="warning">Verify differences</Pill>
        )
      ) : null}
      {statement.matchingPending ? <Pill tone="info">Matching payments</Pill>
        : statement.emailSearchStatus === 'reading' ? <Pill tone="info">Reading bills</Pill>
        : statement.emailSearchStatus === 'queued' || statement.emailSearchStatus === 'searching' ? <Pill tone="info">Searching email</Pill>
        : statement.emailSearchStatus === 'failed' || statement.matchingError ? <Pill tone="warning">Bill search interrupted</Pill> : null}
    </span>
  );
}

export function statementTitle(s: ItrStatementDto): string {
  const parts = [s.institution, s.kind ? KIND_LABEL[s.kind] : null, s.accountMask ? `••${s.accountMask.slice(-4)}` : null].filter(Boolean);
  return parts.length ? parts.join(' · ') : s.filename;
}

export function StatementsTab({ fy }: { fy: string }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [status, setStatus] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<ItrStatementDto | null>(null);

  const query = useInfiniteQuery({
    queryKey: [...itrKeys.statements(fy), status],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => itrApi.statements({ fy, status: status || undefined, limit: 50, cursor: pageParam }),
    getNextPageParam: (last) => last.pagination.nextCursor ?? undefined,
    // Also while a bill search runs, so "Searching email" clears without a reload.
    refetchInterval: (q) =>
      q.state.data?.pages.some((p) => p.items.some((s) => ACTIVE_STATEMENT.has(s.status) || s.matchingPending || s.emailSearchStatus === 'queued' || s.emailSearchStatus === 'searching' || s.emailSearchStatus === 'reading'))
        ? 3000
        : false,
  });
  const statements = query.data?.pages.flatMap((p) => p.items) ?? [];

  // Statements found by the Gmail scan arrive as bills with a statement document type.
  const emailStatementsQuery = useQuery({
    queryKey: [...itrKeys.bills(fy, { emailStatements: true })],
    queryFn: () => itrApi.bills({ fy, limit: 200 }),
    select: (page) =>
      page.items.filter(
        (b) => b.documentSource === 'attachment' && b.fields && ['bank_statement', 'card_statement'].includes(b.fields.documentType),
      ),
  });
  const importedBillIds = new Set(statements.map((s) => s.billId).filter(Boolean));
  const emailStatements = (emailStatementsQuery.data ?? []).filter((b) => !importedBillIds.has(b.id));

  const refresh = () => queryClient.invalidateQueries({ queryKey: itrKeys.all });

  const upload = useMutation({
    mutationFn: (file: File) => itrApi.uploadStatement(fy, file, setProgress),
    onSuccess: async (statement) => {
      setProgress(null);
      await refresh();
      toast({ title: 'Statement uploaded', description: `${statement.filename} is being parsed and verified.`, variant: 'success' });
    },
    onError: (err) => {
      setProgress(null);
      toast({ title: 'Upload failed', description: errorText(err, 'Could not upload the statement.'), variant: 'error' });
    },
  });
  const importFromEmail = useMutation({
    mutationFn: (billId: string) => itrApi.importStatementFromEmail(fy, billId),
    onSuccess: async () => {
      await refresh();
      toast({ title: 'Statement queued from email', variant: 'success' });
    },
    onError: (err) => toast({ title: 'Import failed', description: errorText(err, 'Try again.'), variant: 'error' }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => itrApi.deleteStatement(id),
    onSuccess: async () => {
      setDeleting(null);
      await refresh();
      toast({ title: 'Statement removed', variant: 'info' });
    },
    onError: (err) => {
      setDeleting(null);
      toast({ title: 'Delete failed', description: errorText(err, 'Try again.'), variant: 'error' });
    },
  });

  return (
    <div className="space-y-6">
      <section className="finobix-card p-5">
        <SectionTitle>Upload a bank or credit card statement</SectionTitle>
        <Dropzone
          accept=".pdf,.xls,.xlsx,.csv"
          disabled={upload.isPending}
          progress={progress}
          onFiles={(files) => files[0] && upload.mutate(files[0])}
          title="Drop a statement or click to choose"
          hint="PDF, XLS, XLSX or CSV up to 15 MB. Finobix reads every row, checks totals and balances twice, then finds the matching invoice for each debit."
        />
      </section>

      {emailStatements.length ? (
        <section className="finobix-card p-5">
          <SectionTitle>Statements found in Gmail</SectionTitle>
          <ul className="divide-y divide-[var(--color-border-faded)]">
            {emailStatements.map((bill) => (
              <li key={bill.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-[var(--color-ink-primary)]">{bill.fields?.title || bill.filename}</p>
                  <p className="truncate text-xs text-[var(--color-ink-secondary)]">
                    {bill.subject} · {bill.fromEmail}
                  </p>
                </div>
                <button
                  type="button"
                  className={FINOBIX_SECONDARY_BTN_CLASS}
                  disabled={importFromEmail.isPending}
                  onClick={() => importFromEmail.mutate(bill.id)}
                >
                  <FileInput className="h-3.5 w-3.5" /> Import
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">Your statements</h2>
          <select aria-label="Statement status" value={status} onChange={(e) => setStatus(e.target.value)} className={`${FINOBIX_SELECT_CLASS} w-auto`}>
            <option value="">All statuses</option>
            {Object.entries(ITR_STATEMENT_STATUS_LABELS).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {query.isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : query.isError ? (
          <ErrorBanner message={errorText(query.error, 'Could not load statements.')} onRetry={() => void query.refetch()} />
        ) : !statements.length ? (
          <EmptyState icon={<FileStack className="h-5 w-5" />} title="No statements yet" description={`Upload a statement for ${fy} to match its payments to your bills.`} />
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {statements.map((s) => (
              <article key={s.id} className="finobix-card flex flex-col gap-3 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link to={`/itr/statements/${s.id}?fy=${fy}`} className="block truncate text-sm font-semibold text-[var(--color-ink-primary)] hover:underline">
                      {statementTitle(s)}
                    </Link>
                    <p className="truncate text-xs text-[var(--color-ink-secondary)]">
                      {s.filename} · {s.source === 'email' ? 'from Gmail' : 'uploaded'} {formatRelativeTime(s.createdAt)}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Delete ${s.filename}`}
                    onClick={() => setDeleting(s)}
                    className="rounded-[6px] p-1.5 text-[var(--color-ink-soft)] transition hover:bg-[var(--color-danger-bg)] hover:text-[var(--color-danger-text)]"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                <StatementStatusPills statement={s} />
                {s.status === 'parsed' ? (
                  <dl className="grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <dt className="text-[var(--color-ink-soft)]">Period</dt>
                      <dd className="text-[var(--color-ink-primary)]">{s.periodFrom && s.periodTo ? `${s.periodFrom} → ${s.periodTo}` : '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-[var(--color-ink-soft)]">Rows</dt>
                      <dd className="font-num text-[var(--color-ink-primary)]">{s.txnCount ?? '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-[var(--color-ink-soft)]">Debits</dt>
                      <dd className="font-num text-[var(--color-ink-primary)]">{s.debitTotalPaise != null ? formatPaise(s.debitTotalPaise) : '—'}</dd>
                    </div>
                  </dl>
                ) : s.error ? (
                  <p className="text-xs text-[var(--color-danger-text)]">{s.error}</p>
                ) : null}
                <Link to={`/itr/statements/${s.id}?fy=${fy}`} className={`${FINOBIX_SECONDARY_BTN_CLASS} self-start`}>
                  {s.status === 'needs_password' ? 'Unlock' : s.status === 'needs_mapping' ? 'Map columns' : 'Open review'}
                </Link>
              </article>
            ))}
          </div>
        )}
        <LoadMore hasMore={!!query.hasNextPage} loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} />
      </section>

      <ConfirmDialog
        open={!!deleting}
        title="Remove this statement?"
        description="Its parsed rows and payment matches are deleted. Bills stay, and you can upload the statement again later."
        confirmLabel="Remove"
        destructive
        isPending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
