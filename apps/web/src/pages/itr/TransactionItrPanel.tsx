import { useState } from 'react';
import { Link } from 'react-router';
import { useQueries, useQuery } from '@tanstack/react-query';
import { fyFor, itrApi, itrKeys } from '../../lib/itr';
import { billAmount } from './billUi';
import { MatchActions, MatchStatusPill } from './MatchActions';

/**
 * ITR bill link for one Finobix transaction. Renders nothing when the ITR API
 * is disabled (its routes 404) so the drawer looks unchanged.
 */
export function TransactionItrPanel({ transactionId, occurredAt, direction }: { transactionId: string; occurredAt: string; direction: 'debit' | 'credit' }) {
  const consentQuery = useQuery({ queryKey: itrKeys.consent, queryFn: itrApi.consent, staleTime: Infinity, retry: false });
  const detailQuery = useQuery({
    queryKey: itrKeys.match('finance', transactionId),
    queryFn: () => itrApi.matchDetail('finance', transactionId),
    enabled: consentQuery.isSuccess && direction === 'debit',
    retry: false,
  });
  const match = detailQuery.data?.match ?? null;
  const linked = detailQuery.data?.bills ?? [];
  const candidateIds = (match?.candidates ?? []).map((c) => c.billId).filter((id) => !linked.some((b) => b.id === id)).slice(0, 3);
  const candidates = useQueries({ queries: candidateIds.map((id) => ({ queryKey: itrKeys.bill(id), queryFn: () => itrApi.bill(id) })) });
  const options = [...linked, ...candidates.flatMap((q) => (q.data ? [q.data] : []))];
  const [choice, setChoice] = useState<string | null>(null);
  const selected = choice ?? options[0]?.id ?? null;

  if (!consentQuery.isSuccess || direction !== 'debit' || !detailQuery.data) return null;
  const fy = match?.fy ?? fyFor(new Date(occurredAt));

  return (
    <div className="rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">ITR bill</p>
        {match ? <MatchStatusPill status={match.status} /> : null}
      </div>
      {options.length ? (
        <ul className="mb-3 space-y-1.5">
          {options.map((bill) => (
            <li key={bill.id}>
              <label className="flex items-center justify-between gap-2 text-xs">
                <span className="flex min-w-0 items-center gap-2">
                  {options.length > 1 ? <input type="radio" checked={selected === bill.id} onChange={() => setChoice(bill.id)} /> : null}
                  <span className="truncate font-medium text-[var(--color-ink-primary)]">{bill.fields?.title || bill.fields?.vendorName || bill.filename}</span>
                  {linked.some((b) => b.id === bill.id) ? <span className="text-[var(--color-positive-text)]">linked</span> : null}
                </span>
                <span className="font-num shrink-0 text-[var(--color-ink-secondary)]">{billAmount(bill)}</span>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-xs text-[var(--color-ink-secondary)]">No bill linked to this payment yet.</p>
      )}
      <MatchActions
        source="finance"
        transactionId={transactionId}
        status={match?.status ?? null}
        selectedBillIds={selected ? [selected] : []}
        hasCandidates={options.length > 0}
        notice={consentQuery.data.notice}
      />
      <Link to={`/itr?tab=payments&fy=${fy}`} className="mt-3 inline-block text-xs font-semibold underline">
        Open in ITR Help
      </Link>
    </div>
  );
}
