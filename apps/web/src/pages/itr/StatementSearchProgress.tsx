import { Loader2 } from 'lucide-react';
import type { ItrStatementDto, ItrStatementPhase } from '@finobix/contracts';
import { ErrorBanner } from '../../components/ui';

/** Phases where the server is still working on this statement: the page keeps refreshing. */
export const WORKING_PHASES = new Set<ItrStatementPhase>(['checking', 'matching', 'saved_mail', 'gmail', 'reading_bills']);
/** Phases that block "Confirm all High" and a new search. */
export const MATCHING_PHASES = new Set<ItrStatementPhase>(['checking', 'matching']);

const STEPS: { phase: ItrStatementPhase; label: string }[] = [
  { phase: 'checking', label: 'Check SMS' },
  { phase: 'matching', label: 'Match bills' },
  { phase: 'saved_mail', label: 'Saved mail' },
  { phase: 'gmail', label: 'Gmail' },
  { phase: 'reading_bills', label: 'Read bills' },
];

const NOW: Record<ItrStatementPhase, string> = {
  checking: 'Checking rows against your SMS and email payments…',
  matching: 'Matching rows to bills you already have…',
  saved_mail: 'Looking for bills in mail already saved in Finobix…',
  gmail: 'Searching your connected Gmail for the remaining bills…',
  reading_bills: 'Reading the bills found and matching them to rows…',
  done: 'Finished looking for bills.',
  failed: 'The bill search stopped.',
};

/** Where finding bills for this statement is: steps, rows covered and what's still being read. */
export function StatementSearchProgress({ statement, onResume, resuming }: { statement: ItrStatementDto; onResume: () => void; resuming: boolean }) {
  const p = statement.progress;
  if (!p) return null;
  if (statement.verification?.status !== 'verified' && p.phase === 'done') {
    return (
      <p className="px-4 pb-3 text-xs text-[var(--color-ink-secondary)]">
        Verify the statement to start the bill search.
      </p>
    );
  }
  const working = WORKING_PHASES.has(p.phase);
  const steps = STEPS.filter(step => step.phase !== 'gmail' || statement.gmailSearchRequested || p.phase === 'gmail');
  const current = steps.findIndex((s) => s.phase === p.phase);
  const searching = p.phase === 'saved_mail' || p.phase === 'gmail';
  const percent = p.rowsTotal ? Math.min(100, Math.round((p.rowsSearched / p.rowsTotal) * 100)) : 0;

  return (
    <div className="space-y-3 border-t border-[var(--color-border-faded)] px-4 py-3" aria-live="polite">
      {working ? (
        <ol className="flex flex-wrap gap-1.5 text-[11px] font-semibold uppercase tracking-[0.04em]">
          {steps.map((step, i) => (
            <li
              key={step.phase}
              aria-current={i === current ? 'step' : undefined}
              className={`rounded-[6px] px-2 py-1 ${
                i < current
                  ? 'bg-[#42C251]/15 text-[#2f8f3b]'
                  : i === current
                    ? 'bg-[#20294C] text-white dark:bg-white dark:text-[#20294C]'
                    : 'bg-[var(--color-surface-muted)] text-[var(--color-ink-secondary)]'
              }`}
            >
              {step.label}
            </li>
          ))}
        </ol>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 text-sm text-[var(--color-ink-primary)]">
        {working ? <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" /> : null}
        <span>{NOW[p.phase]}</span>
      </div>

      {searching || p.phase === 'failed' ? (
        <div>
          <div className="mb-1 flex justify-between text-xs text-[var(--color-ink-secondary)]">
            <span>
              {p.rowsSearched} of {p.rowsTotal} payments checked{p.phase === 'gmail' ? ' in Gmail' : p.phase === 'saved_mail' ? ' in saved mail' : ''}
            </span>
            <span className="font-num">
              {p.estimatedSecondsRemaining !== undefined
                ? `About ${p.estimatedSecondsRemaining < 60 ? p.estimatedSecondsRemaining + ' sec' : Math.ceil(p.estimatedSecondsRemaining / 60) + ' min'} left · ` : ''}
              {percent}%
            </span>
          </div>
          <div role="progressbar" aria-label="Payments checked" aria-valuenow={percent}
            className="h-2 overflow-hidden rounded-full bg-[var(--color-surface-muted)]">
            <div className="h-full rounded-full bg-[#42C251] transition-[width]" style={{ width: `${percent}%` }} />
          </div>
        </div>
      ) : null}

      <p className="text-xs text-[var(--color-ink-secondary)]">
        <span className="font-num font-semibold text-[var(--color-ink-primary)]">{p.rowsWithBills}</span> of{' '}
        <span className="font-num">{p.rowsTotal}</span> payments have a bill
        {p.billsFound ? ` · ${p.billsFound} document${p.billsFound === 1 ? '' : 's'} found in email` : ''}
        {p.billsReading ? (
          <>
            {' · '}
            <span className="font-num">{p.billsReading}</span> bill{p.billsReading === 1 ? '' : 's'} found in email still being read
          </>
        ) : null}
        {p.billsWithErrors ? ` · ${p.billsWithErrors} to review in Bills` : ''}
        {p.phase === 'done' && !statement.mailboxes?.length && p.rowsWithBills < p.rowsTotal
          ? ' · You can search connected Gmail for the remaining bills.' : ''}
      </p>

      {p.phase === 'failed' ? (
        <ErrorBanner
          title="Bill search stopped"
          message={statement.emailSearchError ?? statement.matchingError ?? 'The search can be resumed.'}
          onRetry={resuming ? undefined : onResume}
        />
      ) : null}
    </div>
  );
}
