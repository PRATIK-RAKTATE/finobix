import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type FreeAiJob } from '../lib/api';
import { useToast } from './Toast';
import { ConfirmDialog, ErrorBanner, FINOBIX_SECONDARY_BTN_CLASS, SkeletonCard } from './ui';

const JOB_LABELS: Record<FreeAiJob, string> = {
  decision: 'Sorting mail, reading payments and checking bills',
  text: 'Reading statements',
  vision: 'Reading images and scans',
};
const JOBS = Object.keys(JOB_LABELS) as FreeAiJob[];
const STATE_LABELS = { ready: 'ready', not_tested: 'accuracy not tested', unavailable: 'not available now' } as const;
const num = new Intl.NumberFormat('en-IN');

/** Admins only: switches every AI call, for every user, between paid and free models. */
export function FreeModelsSwitch() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [asking, setAsking] = useState(false);
  const q = useQuery({ queryKey: ['ai-mode'], queryFn: () => api.getAiMode(), refetchInterval: 30_000 });
  const change = useMutation({
    mutationFn: (mode: 'paid' | 'free') => api.setAiMode(mode),
    onSuccess: async (view) => {
      queryClient.setQueryData(['ai-mode'], view);
      toast({ title: view.mode === 'free' ? 'AI now uses free models only' : 'AI uses the paid models again', variant: 'success' });
      await Promise.all(['ai-settings', 'ai-settings-history', 'ai-summary'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
    },
    onError: (e) => toast({ title: 'Could not switch models', description: e.message, variant: 'error' }),
    onSettled: () => setAsking(false),
  });

  if (q.isLoading) return <SkeletonCard lines={2} />;
  if (!q.data) return <ErrorBanner title="Could not load the free models switch" message="Try again in a moment." onRetry={() => void q.refetch()} />;

  const { mode, waiting, free } = q.data;
  const on = mode === 'free';
  const unavailable = !on && !free.ready;
  const usedUp = on && free.requestsLeftToday === 0;

  return (
    <section className="finobix-card p-5" aria-labelledby="free-models-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="free-models-title" className="text-base font-semibold">Free models</h2>
          <p id="free-models-hint" className="mt-1 text-xs text-[var(--color-ink-secondary)]">
            {unavailable
              ? 'No free model is available right now, so this cannot be turned on.'
              : on
                ? 'Every AI call, for every user, uses free models only. Nothing is charged.'
                : 'Switch every AI call, for every user, to free models.'}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Free models"
          aria-describedby="free-models-hint"
          disabled={unavailable || change.isPending}
          className={FINOBIX_SECONDARY_BTN_CLASS}
          onClick={() => (on ? change.mutate('paid') : setAsking(true))}
        >
          {on ? 'On' : 'Off'}
        </button>
      </div>

      {on ? (
        <p className="mt-3 text-sm">
          {free.requestsLeftToday === null ? 'Requests left today: unknown' : `${num.format(free.requestsLeftToday)} of ${num.format(free.requestsPerDay ?? 0)} requests left today`}
          {' · '}{num.format(waiting)} waiting
          {usedUp ? ' · AI continues tomorrow (5:30 AM IST)' : ''}
        </p>
      ) : null}

      <details className="mt-3 text-xs text-[var(--color-ink-secondary)]">
        <summary className="cursor-pointer font-medium">Models for each job</summary>
        <dl className="mt-2 space-y-2">
          {JOBS.map((job) => {
            const models = free.models.filter((m) => m.job === job);
            const rest = free.resting.find((r) => r.job === job);
            return (
              <div key={job}>
                <dt className="font-semibold text-[var(--color-ink-primary)]">{JOB_LABELS[job]}</dt>
                <dd className="break-words">
                  {models.length ? models.map((m) => `${m.id} (${STATE_LABELS[m.state]})`).join(', then ') : 'No free model yet. These wait until paid models are used.'}
                  {rest ? <span className="text-[var(--color-danger-text)]"> Not answering right now ({rest.reason}).</span> : null}
                </dd>
              </div>
            );
          })}
          {free.availableToTest.length ? (
            <div>
              <dt className="font-semibold text-[var(--color-ink-primary)]">Free models Finobix has not tested</dt>
              <dd className="break-words">{free.availableToTest.join(', ')}</dd>
            </div>
          ) : null}
        </dl>
      </details>

      <ConfirmDialog
        open={asking}
        title="Switch to free models?"
        description="Slower, up to 1,000 requests a day for all users, and these models have not been tested for accuracy, so check amounts and dates. Images and scanned statements wait until you switch back."
        confirmLabel="Switch to free models"
        isPending={change.isPending}
        onConfirm={() => change.mutate('free')}
        onCancel={() => setAsking(false)}
      />
    </section>
  );
}
