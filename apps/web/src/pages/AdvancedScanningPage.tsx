import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleDashed, Loader2, Play, Square, XCircle } from 'lucide-react';
import { useToast } from '../components/Toast';
import { ErrorBanner, FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS, PageHeader, Skeleton, SkeletonCard } from '../components/ui';
import { ApiClientError } from '../lib/api';
import { formatIstDateTime } from '../lib/date';
import {
  SCAN_STEPS,
  advancedScanApi,
  type LiveStatement,
  type RereadReason,
  type ScanState,
  type ScanStep,
  type ScanView,
  type StatementSnapshot,
} from '../lib/advancedScanning';

const nf = new Intl.NumberFormat('en-IN');
const key = ['advanced-scanning'] as const;

const STEP_TEXT: Record<ScanStep, { title: string; detail: string }> = {
  baseline: { title: 'Count bills found today', detail: 'For every uploaded statement: debit rows, rows matched to a bill, rows with a suggested bill.' },
  rebuild_text: { title: 'Rebuild mail text', detail: 'Rebuilds each stored mail’s text from its stored HTML. Nothing is downloaded from Gmail again.' },
  ai: { title: 'AI reads mail again', detail: 'Mail that now shows a payment, or whose amount was missing or cut short, is read again and its transaction corrected. Then the mail is indexed for matching.' },
  search: { title: 'Find bills for statement charges', detail: 'Matches every charge of every uploaded statement against your mail again. Bills you confirmed or rejected stay as they are.' },
  report: { title: 'Compare', detail: 'Counts bills again and compares them with the first step.' },
};

const REASON_TEXT: Record<RereadReason, string> = {
  payment_in_non_finance: 'Shows a payment but was sorted as not finance',
  never_read: 'Finance mail that was never read',
  no_amount: 'No amount was found',
  amount_not_in_text: 'The amount was not in the text',
  attachments_cut: 'Attachment text was cut short',
  more_text: 'Much more text after the fix',
};

const SEARCH_TEXT: Record<string, string> = {
  idle: 'Not matched yet',
  queued: 'Waiting',
  matching: 'Matching bills',
  done: 'Matched',
};

export function AdvancedScanningPage() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: key,
    queryFn: () => advancedScanApi.view(),
    refetchInterval: (q) => (q.state.data?.scan?.status === 'running' ? 4000 : 30_000),
    retry: false,
  });
  const onError = (err: unknown) => toast({ variant: 'error', title: err instanceof ApiClientError ? err.detail || err.title : 'Request failed' });
  const start = useMutation({ mutationFn: () => advancedScanApi.start(), onSuccess: () => qc.invalidateQueries({ queryKey: key }), onError });
  const stop = useMutation({ mutationFn: () => advancedScanApi.stop(), onSuccess: () => qc.invalidateQueries({ queryKey: key }), onError });

  if (query.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-3 w-32" />
        <Skeleton className="h-6 w-72 max-w-full" />
        <SkeletonCard lines={4} />
      </div>
    );
  }
  if (query.error || !query.data) {
    const notHere = query.error instanceof ApiClientError && query.error.status === 404;
    return (
      <ErrorBanner
        title={notHere ? 'Advanced scanning is not available' : 'Could not load the scan'}
        message={notHere ? 'This server runs without the mail store or ITR Help.' : 'Try again in a moment.'}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const { scan, mail, statements, plan } = query.data;
  const running = scan?.status === 'running';
  return (
    <div className="finobix-page-in space-y-6">
      <PageHeader
        eyebrow="Advanced scanning"
        title="Find bills for your statement rows again"
        subtitle="Uses the mail already stored and the statements you uploaded in ITR Help. Nothing is downloaded from Gmail again."
        action={
          running ? (
            <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={stop.isPending} onClick={() => stop.mutate()}>
              <Square className="mr-1.5 inline h-4 w-4" aria-hidden="true" /> Stop
            </button>
          ) : (
            <button type="button" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={start.isPending} onClick={() => start.mutate()}>
              <Play className="mr-1.5 inline h-4 w-4" aria-hidden="true" /> {scan ? 'Scan again' : 'Start scan'}
            </button>
          )
        }
      />

      {!running && plan ? <Plan plan={plan} /> : null}
      {scan ? <Steps scan={scan} mail={mail} /> : null}
      {scan?.error ? <ErrorBanner title="The scan stopped with an error" message={scan.error} /> : null}
      <Statements statements={statements} scan={scan} />
      {scan ? <Log scan={scan} /> : null}
    </div>
  );
}

function Plan({ plan }: { plan: NonNullable<ScanView['plan']> }) {
  const items = [
    ['Stored mails', plan.mails],
    ['Text to rebuild', plan.toRebuild],
    ['Sorted as not finance', plan.notFinance],
    ['Finance mail without an amount', plan.financeNoAmount],
    ['Finance mail with attachments', plan.financeWithAttachments],
    ['Statements', plan.statements],
    ['Charges (debit rows)', plan.debitRows],
  ] as const;
  return (
    <section className="finobix-card p-4" aria-labelledby="plan-title">
      <h2 id="plan-title" className="text-sm font-semibold text-[var(--color-ink-primary)]">What a scan will look at</h2>
      <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
        Only mail that needs it goes back to the AI: mail sorted as not finance that shows a payment, and finance mail whose amount was missing or cut short.
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {items.map(([label, value]) => (
          <div key={label}>
            <dt className="text-[11px] uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">{label}</dt>
            <dd className="font-num mt-0.5 text-lg text-[var(--color-ink-primary)]">{nf.format(value)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function StepIcon({ status, failed }: { status: 'waiting' | 'running' | 'done'; failed: boolean }) {
  if (failed) return <XCircle className="h-5 w-5 text-[var(--color-danger-text)]" aria-label="Failed" />;
  if (status === 'done') return <CheckCircle2 className="h-5 w-5 text-[var(--color-positive-text)]" aria-label="Done" />;
  if (status === 'running') return <Loader2 className="h-5 w-5 animate-spin text-[var(--color-ink-primary)]" aria-label="Running" />;
  return <CircleDashed className="h-5 w-5 text-[var(--color-ink-secondary)]" aria-label="Waiting" />;
}

function Steps({ scan, mail }: { scan: ScanState; mail: ScanView['mail'] }) {
  const reread = Object.entries(scan.counts.reread) as [RereadReason, number][];
  const live: Record<ScanStep, string | null> = {
    baseline: scan.baseline.length ? `${scan.baseline.length} statements · ${nf.format(total(scan.baseline, 'debitRows'))} charges · ${nf.format(total(scan.baseline, 'withBill'))} with a bill` : null,
    rebuild_text: `${nf.format(scan.counts.rebuilt)} rebuilt of ${nf.format(mail.total)} · ${nf.format(scan.counts.textChanged)} changed · ${nf.format(mail.toRebuild)} left${scan.counts.rebuildFailed ? ` · ${nf.format(scan.counts.rebuildFailed)} unreadable` : ''}`,
    ai: `${nf.format(mail.waitingToSort)} waiting to sort · ${nf.format(mail.waitingToRead)} waiting to read · ${nf.format(mail.waitingToPost)} waiting to post · ${nf.format(mail.waitingToIndex)} waiting to index${mail.failed ? ` · ${nf.format(mail.failed)} failed` : ''}`,
    search: scan.steps.search.status === 'waiting' ? null : `${scan.counts.statementsMatched} statements matched again${scan.counts.statementsFailed ? ` · ${scan.counts.statementsFailed} failed` : ''}`,
    report: scan.after.length ? `${nf.format(total(scan.after, 'withBill'))} charges with a bill · ${nf.format(total(scan.after, 'withCandidates'))} with possible bills` : null,
  };
  return (
    <section className="finobix-card p-4" aria-labelledby="steps-title">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="steps-title" className="text-sm font-semibold text-[var(--color-ink-primary)]">Steps</h2>
        <p className="text-xs text-[var(--color-ink-secondary)]">
          {scan.status === 'running' ? 'Running' : scan.status === 'done' ? 'Finished' : scan.status === 'stopped' ? 'Stopped' : 'Failed'} · started {formatIstDateTime(scan.startedAt)}
          {scan.finishedAt ? ` · ended ${formatIstDateTime(scan.finishedAt)}` : ''}
        </p>
      </div>
      <ol className="mt-3 space-y-3">
        {SCAN_STEPS.map((step, i) => {
          const state = scan.steps[step];
          const failed = scan.status === 'failed' && scan.step === step;
          return (
            <li key={step} className="flex gap-3">
              <StepIcon status={state.status} failed={failed} />
              <div className="min-w-0">
                <p className="text-sm font-medium text-[var(--color-ink-primary)]">
                  {i + 1}. {STEP_TEXT[step].title}
                </p>
                <p className="text-xs text-[var(--color-ink-secondary)]">{STEP_TEXT[step].detail}</p>
                {state.status !== 'waiting' && live[step] ? <p className="font-num mt-1 text-xs text-[var(--color-ink-primary)]">{live[step]}</p> : null}
                {step === 'ai' && reread.length ? (
                  <ul className="mt-1 text-xs text-[var(--color-ink-secondary)]">
                    {reread.map(([reason, n]) => (
                      <li key={reason}>
                        {REASON_TEXT[reason]}: <span className="font-num">{nf.format(n)}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Statements({ statements, scan }: { statements: LiveStatement[]; scan: ScanState | null }) {
  const before = new Map((scan?.baseline ?? []).map((s) => [s.statementId, s]));
  return (
    <section className="finobix-card overflow-x-auto p-4" aria-labelledby="statements-title">
      <h2 id="statements-title" className="text-sm font-semibold text-[var(--color-ink-primary)]">Uploaded statements</h2>
      {statements.length === 0 ? (
        <p className="mt-2 text-sm text-[var(--color-ink-secondary)]">No read statements yet. Upload one in Statements.</p>
      ) : (
        <table className="mt-3 w-full min-w-[720px] text-left text-sm">
          <thead className="text-[11px] uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
            <tr>
              <th scope="col" className="py-2 pr-3 font-semibold">Statement</th>
              <th scope="col" className="py-2 pr-3 font-semibold">Charges</th>
              <th scope="col" className="py-2 pr-3 font-semibold">With a bill</th>
              <th scope="col" className="py-2 pr-3 font-semibold">Possible bills</th>
              <th scope="col" className="py-2 font-semibold">Now</th>
            </tr>
          </thead>
          <tbody>
            {statements.map((s) => {
              const was = before.get(s.statementId);
              return (
                <tr key={s.statementId} className="border-t border-[var(--color-border-faded)] align-top">
                  <td className="py-2 pr-3">
                    <p className="font-medium text-[var(--color-ink-primary)]">{s.institution ?? s.filename}{s.accountLast4 ? ` ••${s.accountLast4}` : ''}</p>
                    <p className="text-xs text-[var(--color-ink-secondary)]">
                      {s.periodFrom && s.periodTo ? `${s.periodFrom} → ${s.periodTo}` : s.filename} · {s.verified ? 'Checks passed' : 'Needs review'}
                    </p>
                  </td>
                  <td className="font-num py-2 pr-3">{nf.format(s.debitRows)}</td>
                  <Cell now={s.withBill} was={was?.withBill} />
                  <Cell now={s.withCandidates} was={was?.withCandidates} />
                  <td className="py-2 text-xs">
                    <span className={s.searchError ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-ink-primary)]'}>{SEARCH_TEXT[s.searchStatus] ?? s.searchStatus}</span>
                    {s.searchError ? <p className="text-[var(--color-danger-text)]">{s.searchError}</p> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Cell({ now, was }: { now: number; was?: number }) {
  const diff = was === undefined ? 0 : now - was;
  return (
    <td className="font-num py-2 pr-3">
      {nf.format(now)}
      {diff ? <span className={`ml-1 text-xs ${diff > 0 ? 'text-[var(--color-positive-text)]' : 'text-[var(--color-danger-text)]'}`}>({diff > 0 ? '+' : ''}{nf.format(diff)})</span> : null}
    </td>
  );
}

function Log({ scan }: { scan: ScanState }) {
  return (
    <section className="finobix-card p-4" aria-labelledby="log-title">
      <h2 id="log-title" className="text-sm font-semibold text-[var(--color-ink-primary)]">What happened</h2>
      <ol className="mt-2 space-y-1 text-xs" aria-live="polite">
        {[...scan.log].reverse().map((entry, i) => (
          <li key={`${entry.at}-${i}`} className="flex gap-2">
            <span className="font-num shrink-0 text-[var(--color-ink-secondary)]">{formatIstDateTime(entry.at)}</span>
            <span className="text-[var(--color-ink-primary)]">{entry.message}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function total(list: StatementSnapshot[], k: 'debitRows' | 'withBill' | 'withCandidates') {
  return list.reduce((n, s) => n + s[k], 0);
}
