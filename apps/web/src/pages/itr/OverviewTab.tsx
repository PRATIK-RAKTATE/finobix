import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Mail, Pause, Play, RotateCcw, Search, Square } from 'lucide-react';
import type { ItrDocumentDto, ItrMailboxSearch, ItrRunDto } from '@finobix/contracts';
import { useToast } from '../../components/Toast';
import { ConsentDialog, Dropzone, Pill, SectionTitle, Stat, errorText, type Tone } from '../../components/itr/ItrUi';
import { EmptyState, ErrorBanner, FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS, Skeleton } from '../../components/ui';
import { api } from '../../lib/api';
import { formatRelativeTime } from '../../lib/date';
import {
  ITR_BILL_STATUSES,
  ITR_DOCUMENT_STATUS_LABELS,
  ITR_MATCH_STATUSES,
  itrApi,
  itrKeys,
  sectionLabel,
} from '../../lib/itr';
import { formatPaise } from '../../lib/money';

const RUN_LABEL: Record<ItrRunDto['state'], { label: string; tone: Tone }> = {
  discovering: { label: 'Searching mail', tone: 'info' },
  running: { label: 'Extracting', tone: 'info' },
  paused: { label: 'Paused', tone: 'warning' },
  stopped: { label: 'Stopped', tone: 'neutral' },
  completed: { label: 'Completed', tone: 'positive' },
  failed: { label: 'Failed', tone: 'danger' },
};

const ACTIVE_DOC = new Set<ItrDocumentDto['status']>(['uploaded', 'classifying', 'extracting', 'check1', 'check2', 'crosscheck', 'matching']);

function formatEta(seconds: number | null): string | null {
  if (seconds === null) return null;
  if (seconds < 60) return `${seconds}s left`;
  const min = Math.round(seconds / 60);
  return min < 60 ? `${min} min left` : `${Math.floor(min / 60)}h ${min % 60}m left`;
}

export function MailboxResults({ mailboxes }: { mailboxes?: ItrMailboxSearch[] }) {
  if (!mailboxes?.length) return null;
  return (
    <ul className="space-y-1.5">
      {mailboxes.map((m) => (
        <li key={m.accountId} className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-ink-secondary)]">
          <Mail className="h-3.5 w-3.5" />
          <span className="font-medium text-[var(--color-ink-primary)]">{m.email}</span>
          {m.status === 'searched' ? (
            <Pill tone="positive">Searched</Pill>
          ) : m.reason === 'reconnect' ? (
            <>
              <Pill tone="danger">Reconnect needed</Pill>
              <Link to="/settings" className="font-semibold underline">
                Reconnect Gmail
              </Link>
            </>
          ) : (
            <Pill tone="warning">Unavailable — retry later</Pill>
          )}
        </li>
      ))}
    </ul>
  );
}

export function OverviewTab({ fy, notice, onNavigate }: { fy: string; notice: string; onNavigate: (tab: string) => void }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [consentOpen, setConsentOpen] = useState(false);
  const [selectedAccounts, setSelectedAccounts] = useState<string[]>([]);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);

  const statusQuery = useQuery({
    queryKey: itrKeys.status(fy),
    queryFn: () => itrApi.scanStatus(fy),
    refetchInterval: (q) => (q.state.data?.run && ['discovering', 'running'].includes(q.state.data.run.state) ? 3000 : false),
  });
  const summaryQuery = useQuery({ queryKey: itrKeys.summary(fy), queryFn: () => itrApi.reconcileSummary(fy) });
  const accountsQuery = useQuery({ queryKey: ['email', 'accounts'], queryFn: api.getEmailAccounts });
  const documentsQuery = useQuery({
    queryKey: itrKeys.documents(fy),
    queryFn: () => itrApi.documents({ fy, limit: 20 }),
    refetchInterval: (q) => (q.state.data?.items.some((d) => ACTIVE_DOC.has(d.status)) ? 3000 : false),
  });

  const refreshAll = () => queryClient.invalidateQueries({ queryKey: itrKeys.all });

  const scan = useMutation({
    mutationFn: () => itrApi.scan(fy, selectedAccounts),
    onSuccess: async () => {
      setConsentOpen(false);
      await refreshAll();
      toast({ title: 'Gmail scan started', description: `Searching ${fy} for bills, receipts and tax documents.`, variant: 'success' });
    },
    onError: (err) => toast({ title: 'Could not start scan', description: errorText(err, 'Try again shortly.'), variant: 'error' }),
  });

  const runAction = useMutation({
    mutationFn: (action: 'pause' | 'resume' | 'stop' | 'retry') => itrApi.scanAction(fy, action),
    onSuccess: refreshAll,
    onError: (err) => toast({ title: 'Action failed', description: errorText(err, 'Try again shortly.'), variant: 'error' }),
  });

  const upload = useMutation({
    mutationFn: (files: File[]) => itrApi.uploadDocuments(fy, files, setUploadProgress),
    onSuccess: async (docs) => {
      setUploadProgress(null);
      await refreshAll();
      toast({ title: `${docs.length} file${docs.length === 1 ? '' : 's'} uploaded`, description: 'Finobix is classifying them as bills or statements.', variant: 'success' });
    },
    onError: (err) => {
      setUploadProgress(null);
      toast({ title: 'Upload failed', description: errorText(err, 'Could not upload the files.'), variant: 'error' });
    },
  });

  const setKind = useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: 'bill' | 'statement' }) => itrApi.setDocumentKind(id, kind),
    onSuccess: refreshAll,
    onError: (err) => toast({ title: 'Could not change type', description: errorText(err, 'Try again.'), variant: 'error' }),
  });

  const status = statusQuery.data;
  const run = status?.run ?? null;
  const runActive = run && ['discovering', 'running'].includes(run.state);
  const accounts = accountsQuery.data ?? [];

  return (
    <div className="space-y-6">
      {/* Gmail scan */}
      <section className="finobix-card p-5">
        <SectionTitle
          action={
            <div className="flex flex-wrap gap-2">
              {run && runActive ? (
                <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={runAction.isPending} onClick={() => runAction.mutate('pause')}>
                  <Pause className="h-3.5 w-3.5" /> Pause
                </button>
              ) : null}
              {run && ['paused', 'stopped'].includes(run.state) ? (
                <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={runAction.isPending} onClick={() => runAction.mutate('resume')}>
                  <Play className="h-3.5 w-3.5" /> Resume
                </button>
              ) : null}
              {run && (runActive || run.state === 'paused') ? (
                <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={runAction.isPending} onClick={() => runAction.mutate('stop')}>
                  <Square className="h-3.5 w-3.5" /> Stop
                </button>
              ) : null}
              {run && (run.state === 'failed' || (run.state === 'completed' && run.counters.failed > 0)) ? (
                <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={runAction.isPending} onClick={() => runAction.mutate('retry')}>
                  <RotateCcw className="h-3.5 w-3.5" /> Retry failed
                </button>
              ) : null}
              {!runActive && run?.state !== 'paused' ? (
                <button
                  type="button"
                  className={FINOBIX_PRIMARY_BTN_CLASS}
                  disabled={accountsQuery.isSuccess && accounts.length === 0}
                  title={accountsQuery.isSuccess && accounts.length === 0 ? 'Connect Gmail in Settings first' : undefined}
                  onClick={() => {
                    setSelectedAccounts([]);
                    setConsentOpen(true);
                  }}
                >
                  <Search className="h-3.5 w-3.5" /> Scan Gmail for {fy}
                </button>
              ) : null}
            </div>
          }
        >
          Gmail scan
        </SectionTitle>

        {statusQuery.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : statusQuery.isError ? (
          <ErrorBanner message={errorText(statusQuery.error, 'Could not load scan status.')} onRetry={() => void statusQuery.refetch()} />
        ) : !run ? (
          <p className="text-sm text-[var(--color-ink-secondary)]">
            No scan yet for {fy}. Scanning searches your connected Gmail for invoices, premium receipts, rent receipts, Form 16 and other tax
            documents, then extracts the amounts and suggests an ITR section.
            {accountsQuery.isSuccess && accounts.length === 0 ? (
              <>
                {' '}
                <Link to="/settings" className="font-semibold text-[var(--color-ink-primary)] underline">
                  Connect Gmail first.
                </Link>
              </>
            ) : null}
          </p>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <Pill tone={RUN_LABEL[run.state].tone}>{RUN_LABEL[run.state].label}</Pill>
              <span className="text-[var(--color-ink-secondary)]">
                Started {formatRelativeTime(run.startedAt)}
                {run.finishedAt ? ` · finished ${formatRelativeTime(run.finishedAt)}` : ''}
              </span>
              {formatEta(run.progress.etaSeconds) ? <span className="text-[var(--color-ink-secondary)]">· {formatEta(run.progress.etaSeconds)}</span> : null}
              <span className="font-num text-[var(--color-ink-secondary)]">· AI cost ${run.costUsd.toFixed(3)}</span>
            </div>
            <div>
              <div className="mb-1 flex justify-between text-xs text-[var(--color-ink-secondary)]">
                <span>
                  {run.progress.done} of {run.progress.total} documents processed
                </span>
                <span className="font-num">{run.progress.percent}%</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-[var(--color-surface-muted)]">
                <div className="h-full rounded-full bg-[#42C251] transition-[width]" style={{ width: `${run.progress.percent}%` }} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Stat label="Emails scanned" value={run.counters.emailsScanned} />
              <Stat label="Candidates" value={run.counters.candidates} />
              <Stat label="Processed" value={run.counters.processed} />
              <Stat label="Needs review" value={run.counters.needsReview} />
              <Stat label="Needs password" value={run.counters.needsPassword} />
              <Stat label="Failed" value={run.counters.failed} />
            </div>
            <MailboxResults mailboxes={run.mailboxes} />
            {run.error ? <ErrorBanner title="Scan error" message={run.error} /> : null}
          </div>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Bill status */}
        <section className="finobix-card p-5">
          <SectionTitle action={<button type="button" className="text-xs font-semibold underline" onClick={() => onNavigate('bills')}>Open bills</button>}>
            Bills by status
          </SectionTitle>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {ITR_BILL_STATUSES.map((s) => (
              <Stat key={s.id} label={s.label} value={status?.statusCounts[s.id] ?? 0} />
            ))}
          </div>
        </section>

        {/* Payment matching */}
        <section className="finobix-card p-5">
          <SectionTitle action={<button type="button" className="text-xs font-semibold underline" onClick={() => onNavigate('payments')}>Review matches</button>}>
            Bill ↔ payment matching
          </SectionTitle>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {ITR_MATCH_STATUSES.map((s) => (
              <Stat key={s.id} label={s.label} value={summaryQuery.data?.counts[s.id] ?? 0} />
            ))}
          </div>
        </section>
      </div>

      {/* Section totals */}
      <section className="finobix-card p-5">
        <SectionTitle>Totals by suggested ITR section</SectionTitle>
        {status && status.sectionTotals.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                  <th className="py-2 pr-4">Section</th>
                  <th className="py-2 pr-4 text-right">Bills</th>
                  <th className="py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {[...status.sectionTotals]
                  .sort((a, b) => b.totalPaise - a.totalPaise)
                  .map((row) => (
                    <tr key={row.section} className="border-t border-[var(--color-border-faded)]">
                      <td className="py-2.5 pr-4 font-medium text-[var(--color-ink-primary)]">{sectionLabel(row.section)}</td>
                      <td className="font-num py-2.5 pr-4 text-right text-[var(--color-ink-secondary)]">{row.count}</td>
                      <td className="font-num py-2.5 text-right font-semibold text-[var(--color-ink-primary)]">{formatPaise(row.totalPaise)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
            <p className="mt-3 text-[11px] text-[var(--color-ink-soft)]">
              Counts extracted and approved bills, excluding duplicates. Confirm each section with your CA.
            </p>
          </div>
        ) : (
          <p className="text-sm text-[var(--color-ink-secondary)]">No extracted bills yet for {fy}.</p>
        )}
      </section>

      {/* Uploads */}
      <section className="finobix-card p-5">
        <SectionTitle>Upload bills and statements</SectionTitle>
        <Dropzone
          accept=".pdf,.png,.jpg,.jpeg,.webp,.heic,.heif,.docx,.xls,.xlsx,.csv,.txt,.zip"
          multiple
          disabled={upload.isPending}
          progress={uploadProgress}
          onFiles={(files) => upload.mutate(files)}
          title="Drop files here or click to choose"
          hint="PDF, images, DOCX, XLS, XLSX, CSV, TXT or ZIP · up to 40 files, 25 MB each, 100 MB per upload. Finobix decides whether each file is a bill or a statement — you can change it below."
        />

        <div className="mt-5">
          {documentsQuery.isLoading ? (
            <Skeleton className="h-20 w-full" />
          ) : documentsQuery.isError ? (
            <ErrorBanner message={errorText(documentsQuery.error, 'Could not load uploads.')} onRetry={() => void documentsQuery.refetch()} />
          ) : !documentsQuery.data?.items.length ? (
            <EmptyState icon={<FileText className="h-5 w-5" />} title="No uploads yet" description={`Files you upload for ${fy} appear here with their processing status.`} />
          ) : (
            <ul className="divide-y divide-[var(--color-border-faded)]">
              {documentsQuery.data.items.map((doc) => (
                <li key={doc.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-[var(--color-ink-primary)]">{doc.filename}</p>
                    <p className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">
                      {(doc.size / 1024).toFixed(0)} KB · {formatRelativeTime(doc.createdAt)}
                      {doc.origin === 'capture' ? ' · from receipt capture' : ''}
                      {doc.error ? <span className="text-[var(--color-danger-text)]"> · {doc.error}</span> : null}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Pill tone={doc.status === 'ready' ? 'positive' : doc.status === 'error' ? 'danger' : doc.status === 'needs_review' ? 'warning' : 'info'}>
                      {ITR_DOCUMENT_STATUS_LABELS[doc.status]}
                    </Pill>
                    <select
                      aria-label={`Type of ${doc.filename}`}
                      value={doc.kind ?? ''}
                      disabled={setKind.isPending}
                      onChange={(e) => setKind.mutate({ id: doc.id, kind: e.target.value as 'bill' | 'statement' })}
                      className="h-[30px] rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-xs font-medium text-[var(--color-ink-primary)]"
                    >
                      <option value="" disabled>
                        Unclassified
                      </option>
                      <option value="bill">Bill</option>
                      <option value="statement">Statement</option>
                    </select>
                    {doc.statementId ? (
                      <Link to={`/itr/statements/${doc.statementId}?fy=${fy}`} className="text-xs font-semibold underline">
                        Open statement
                      </Link>
                    ) : null}
                    {doc.billIds.length ? (
                      <button type="button" className="text-xs font-semibold underline" onClick={() => onNavigate('bills')}>
                        {doc.billIds.length} bill{doc.billIds.length === 1 ? '' : 's'}
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <ConsentDialog
        open={consentOpen}
        notice={notice}
        title={`Scan Gmail for ${fy}`}
        confirmLabel="Start scan"
        pending={scan.isPending}
        onConfirm={() => scan.mutate()}
        onCancel={() => setConsentOpen(false)}
      >
        {accounts.length > 1 ? (
          <fieldset className="space-y-1.5">
            <legend className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
              Mailboxes (none selected = all connected)
            </legend>
            {accounts.map((a) => (
              <label key={a.id} className="flex items-center gap-2 text-sm text-[var(--color-ink-primary)]">
                <input
                  type="checkbox"
                  checked={selectedAccounts.includes(a.id)}
                  onChange={(e) =>
                    setSelectedAccounts((prev) => (e.target.checked ? [...prev, a.id] : prev.filter((id) => id !== a.id)))
                  }
                />
                {a.email}
              </label>
            ))}
          </fieldset>
        ) : null}
      </ConsentDialog>
    </div>
  );
}
