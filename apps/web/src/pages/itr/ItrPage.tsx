import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { FileStack, GitCompareArrows, LayoutGrid, Receipt, RefreshCw, Settings2, ShieldAlert } from 'lucide-react';
import { useToast } from '../../components/Toast';
import { DownloadButton, errorText } from '../../components/itr/ItrUi';
import { EmptyState, ErrorBanner, FINOBIX_SECONDARY_BTN_CLASS, FINOBIX_SELECT_CLASS, PageHeader, Skeleton } from '../../components/ui';
import { ApiClientError } from '../../lib/api';
import { fyFor, fyLabel, fyOptions, itrApi, itrKeys } from '../../lib/itr';
import { BillsTab } from './BillsTab';
import { MatchesTab } from './MatchesTab';
import { OverviewTab } from './OverviewTab';
import { SettingsTab } from './SettingsTab';
import { StatementsTab } from './StatementsTab';

const TABS = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid },
  { id: 'bills', label: 'Bills', icon: Receipt },
  { id: 'statements', label: 'Statements', icon: FileStack },
  { id: 'payments', label: 'Payment matches', icon: GitCompareArrows },
  { id: 'settings', label: 'Settings', icon: Settings2 },
] as const;
type TabId = (typeof TABS)[number]['id'];

export function ItrPage() {
  const [params, setParams] = useSearchParams();
  const fy = params.get('fy') && /^20\d{2}-\d{2}$/.test(params.get('fy')!) ? params.get('fy')! : fyFor();
  const tab: TabId = (TABS.find((t) => t.id === params.get('tab'))?.id ?? 'overview') as TabId;
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    next.set(key, value);
    if (key === 'fy' || (key === 'tab' && value !== 'bills')) next.delete('bill');
    setParams(next, { replace: true });
  };

  const consentQuery = useQuery({ queryKey: itrKeys.consent, queryFn: itrApi.consent, staleTime: Infinity, retry: false });

  const reconcile = useMutation({
    mutationFn: () => itrApi.reconcile(fy),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: itrKeys.all });
      toast({
        title: 'Matching finished',
        description: `${result.matched ?? 0} matched · ${result.needsReview ?? 0} to review · ${result.unmatched ?? 0} unmatched`,
        variant: 'success',
      });
    },
    onError: (err) => toast({ title: 'Match again failed', description: errorText(err, 'Try again shortly.'), variant: 'error' }),
  });

  const years = fyOptions(6);
  if (!years.includes(fy)) years.push(fy);

  const header = (
    <PageHeader
      eyebrow="Tax filing assistant"
      title="ITR Help"
      subtitle="Find tax-relevant bills in Gmail and uploads, match them to your bank and card statements, and export a pack for your CA."
      action={
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Financial year"
            value={fy}
            onChange={(e) => setParam('fy', e.target.value)}
            className={`${FINOBIX_SELECT_CLASS} w-auto min-w-[230px]`}
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {fyLabel(y)}
              </option>
            ))}
          </select>
          {consentQuery.isSuccess ? (
            <>
              <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={reconcile.isPending} onClick={() => reconcile.mutate()}>
                <RefreshCw className={`h-3.5 w-3.5 ${reconcile.isPending ? 'animate-spin' : ''}`} />
                Match again
              </button>
              <DownloadButton path={itrApi.exportPath(fy)} filename={`finobix-itr-${fy}.zip`}>
                Export FY ZIP
              </DownloadButton>
            </>
          ) : null}
        </div>
      }
    />
  );

  if (consentQuery.isLoading) {
    return (
      <div className="finobix-page-in space-y-6">
        {header}
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (consentQuery.isError) {
    const err = consentQuery.error;
    const disabled = err instanceof ApiClientError && err.status === 404;
    return (
      <div className="finobix-page-in space-y-6">
        {header}
        {disabled ? (
          <EmptyState
            icon={<ShieldAlert className="h-5 w-5" />}
            title="ITR Help is not enabled on this server"
            description="This is an internal prototype. Start the API with ITR_ENABLED=true (and a connected Gmail email module) to use bill discovery, statement matching and exports."
          />
        ) : (
          <ErrorBanner message={errorText(err, 'Could not reach the ITR service.')} onRetry={() => void consentQuery.refetch()} />
        )}
      </div>
    );
  }

  const notice = consentQuery.data?.notice ?? '';

  return (
    <div className="finobix-page-in space-y-6">
      {header}

      <nav aria-label="ITR sections" className="finobix-pill-tray flex w-full flex-wrap gap-1.5 rounded-[10px] bg-[var(--color-surface-pill)] p-[6px] sm:w-fit">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = t.id === tab;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setParam('tab', t.id)}
              aria-current={active ? 'page' : undefined}
              className={`inline-flex h-[34px] items-center gap-1.5 rounded-[6px] px-3 text-[11px] font-semibold uppercase tracking-[0.04em] transition ${
                active
                  ? 'bg-[#20294C] text-white shadow-control dark:bg-white dark:text-[#20294C]'
                  : 'bg-[var(--color-surface)] text-[var(--color-ink-primary)] shadow-subtle hover:shadow-control'
              }`}
            >
              <Icon className="h-[14px] w-[14px]" strokeWidth={1.85} />
              {t.label}
            </button>
          );
        })}
      </nav>

      {tab === 'overview' ? <OverviewTab fy={fy} notice={notice} onNavigate={(t) => setParam('tab', t)} /> : null}
      {tab === 'bills' ? <BillsTab fy={fy} /> : null}
      {tab === 'statements' ? <StatementsTab fy={fy} /> : null}
      {tab === 'payments' ? <MatchesTab fy={fy} notice={notice} /> : null}
      {tab === 'settings' ? <SettingsTab /> : null}

      <p className="text-center text-[11px] text-[var(--color-ink-soft)]">
        Suggested ITR sections are hints, not tax advice — confirm with your CA before filing.
      </p>
    </div>
  );
}
