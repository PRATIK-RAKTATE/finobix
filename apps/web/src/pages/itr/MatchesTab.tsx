import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useInfiniteQuery, useQueries, useQuery } from '@tanstack/react-query';
import { GitCompareArrows } from 'lucide-react';
import type { ItrBillDto, ItrMatchDto, ItrReviewInvoice } from '@finobix/contracts';
import { Drawer, FilePreview, LoadMore, Pill, SectionTitle, errorText } from '../../components/itr/ItrUi';
import { EmptyState, ErrorBanner, FINOBIX_SELECT_CLASS, Skeleton } from '../../components/ui';
import { formatIstDate, formatRelativeTime } from '../../lib/date';
import { ITR_MATCH_STATUSES, itrApi, itrKeys, type ItrMatchDetail } from '../../lib/itr';
import { formatSignedPaise } from '../../lib/money';
import { InvoiceCard, MatchActions, MatchStatusPill, Reasons } from './MatchActions';

function toInvoice(bill: ItrBillDto, score?: number, reasons: ItrMatchDto['reasons'] = []): ItrReviewInvoice {
  return {
    id: bill.id,
    vendor: bill.fields?.vendorName || bill.fields?.title || '',
    invoiceNumber: bill.fields?.invoiceNumber ?? null,
    invoiceDate: bill.fields?.invoiceDate ?? null,
    amountPaise: bill.fields?.totalPaise ?? null,
    filename: bill.filename,
    fileUrl: bill.hasOriginal ? itrApi.billFilePath(bill.id) : null,
    foundIn: bill.foundIn ?? null,
    score,
    reasons,
  };
}

/** Normalises a finance transaction or a statement row for display. */
function describe(detail: ItrMatchDetail) {
  const t = detail.transaction as Record<string, unknown>;
  const amount = typeof t.amountPaise === 'number' ? t.amountPaise : 0;
  const direction = t.direction === 'credit' ? 'credit' : 'debit';
  const date = typeof t.date === 'string' ? t.date : typeof t.occurredAt === 'string' ? formatIstDate(t.occurredAt) : '';
  const title = (t.merchant ?? t.counterparty ?? t.narration ?? 'Payment') as string;
  const sub = (detail.source === 'statement' ? t.narration : t.reference) as string | undefined;
  return { amount, direction: direction as 'debit' | 'credit', date, title, sub, statementId: t.statementId as string | undefined };
}

function MatchDrawer({ target, notice, onClose }: { target: { source: ItrMatchDto['source']; id: string } | null; notice: string; onClose: () => void }) {
  const detailQuery = useQuery({
    queryKey: itrKeys.match(target?.source ?? '', target?.id ?? ''),
    queryFn: () => itrApi.matchDetail(target!.source, target!.id),
    enabled: !!target,
  });
  const detail = detailQuery.data;
  const match = detail?.match ?? null;
  const linkedIds = new Set(detail?.bills.map((b) => b.id));
  const candidateIds = (match?.candidates ?? []).map((c) => c.billId).filter((id) => !linkedIds.has(id));
  const candidateQueries = useQueries({
    queries: candidateIds.map((id) => ({ queryKey: itrKeys.bill(id), queryFn: () => itrApi.bill(id) })),
  });
  const invoices: ItrReviewInvoice[] = [
    ...(detail?.bills.map((b) => toInvoice(b, match?.score, match?.reasons)) ?? []),
    ...candidateQueries.flatMap((q, i) => {
      const c = match?.candidates.find((x) => x.billId === candidateIds[i]);
      return q.data ? [toInvoice(q.data, c?.score, c?.reasons)] : [];
    }),
  ];
  const [choice, setChoice] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  useEffect(() => {
    setChoice(null);
    setPreviewId(null);
  }, [target?.id]);
  const selected = choice ?? invoices[0]?.id ?? null;
  const preview = invoices.find((i) => i.id === previewId);
  const info = detail ? describe(detail) : null;

  return (
    <Drawer
      open={!!target}
      onClose={onClose}
      wide={!!preview}
      title={info?.title ?? 'Payment'}
      subtitle={
        info ? (
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-num font-semibold">{formatSignedPaise(info.amount, info.direction)}</span>
            <span>· {info.date}</span>
            <Pill>{detail!.source === 'finance' ? 'Finobix transaction' : 'Statement row'}</Pill>
            {match ? <MatchStatusPill status={match.status} /> : null}
          </span>
        ) : null
      }
    >
      {detailQuery.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : detailQuery.isError ? (
        <ErrorBanner message={errorText(detailQuery.error, 'Could not load this payment.')} onRetry={() => void detailQuery.refetch()} />
      ) : detail && target ? (
        <div className={preview ? 'grid gap-5 lg:grid-cols-2' : 'space-y-5'}>
          {preview?.fileUrl ? (
            <div>
              <SectionTitle action={<button type="button" className="text-xs font-semibold underline" onClick={() => setPreviewId(null)}>Close preview</button>}>
                {preview.filename}
              </SectionTitle>
              <FilePreview path={preview.fileUrl} filename={preview.filename} className="h-[560px]" />
            </div>
          ) : null}
          <div className="space-y-4">
            {info?.sub ? <p className="text-xs text-[var(--color-ink-secondary)]">{info.sub}</p> : null}
            {info?.statementId ? (
              <Link to={`/itr/statements/${info.statementId}?fy=${match?.fy ?? ''}`} className="text-xs font-semibold underline">
                Open statement review
              </Link>
            ) : null}
            {match?.reasons.length ? <Reasons reasons={match.reasons} /> : null}
            <SectionTitle>Invoices</SectionTitle>
            {invoices.length ? (
              <div className="space-y-2">
                {invoices.map((inv) => (
                  <InvoiceCard
                    key={inv.id}
                    invoice={inv}
                    linked={linkedIds.has(inv.id)}
                    selected={selected === inv.id}
                    onSelect={invoices.length > 1 ? () => setChoice(inv.id) : undefined}
                    onPreview={() => setPreviewId(inv.id)}
                  />
                ))}
              </div>
            ) : (
              <p className="text-xs text-[var(--color-ink-secondary)]">No candidate invoices. Try “Find in email”.</p>
            )}
            {match?.rejectedBillIds.length ? (
              <p className="text-[11px] text-[var(--color-ink-soft)]">{match.rejectedBillIds.length} invoice(s) previously rejected for this payment.</p>
            ) : null}
            <MatchActions
              source={target.source}
              transactionId={target.id}
              status={match?.status ?? null}
              selectedBillIds={selected ? [selected] : []}
              hasCandidates={invoices.length > 0}
              notice={notice}
            />
          </div>
        </div>
      ) : null}
    </Drawer>
  );
}

export function MatchesTab({ fy, notice }: { fy: string; notice: string }) {
  const [status, setStatus] = useState('suggested');
  const [target, setTarget] = useState<{ source: ItrMatchDto['source']; id: string } | null>(null);
  const query = useInfiniteQuery({
    queryKey: itrKeys.matches(fy, status),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => itrApi.matches({ fy, status: status || undefined, limit: 50, cursor: pageParam }),
    getNextPageParam: (last) => last.pagination.nextCursor ?? undefined,
  });
  const matches = query.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="space-y-4">
      <div className="finobix-card flex flex-wrap items-end justify-between gap-3 p-4">
        <p className="max-w-xl text-xs text-[var(--color-ink-secondary)]">
          Every Finobix transaction and statement debit in {fy} that Finobix tried to pair with a bill. Confirm the right invoice, reject wrong
          ones, or ignore payments that aren’t tax-relevant.
        </p>
        <select aria-label="Match status" value={status} onChange={(e) => setStatus(e.target.value)} className={`${FINOBIX_SELECT_CLASS} w-auto`}>
          <option value="">All statuses</option>
          {ITR_MATCH_STATUSES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </div>

      {query.isLoading ? (
        <Skeleton className="h-48 w-full" />
      ) : query.isError ? (
        <ErrorBanner message={errorText(query.error, 'Could not load matches.')} onRetry={() => void query.refetch()} />
      ) : !matches.length ? (
        <EmptyState icon={<GitCompareArrows className="h-5 w-5" />} title="Nothing here" description="No payments with this status. Use “Match again” after editing bills." />
      ) : (
        <div className="finobix-card overflow-hidden">
          <ul>
            {matches.map((m) => (
              <li key={`${m.source}:${m.transactionId}`}>
                <button
                  type="button"
                  onClick={() => setTarget({ source: m.source, id: m.transactionId })}
                  className="flex w-full flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border-faded)] px-4 py-3 text-left transition first:border-t-0 hover:bg-[var(--color-surface-subtle)]"
                >
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <Pill>{m.source === 'finance' ? 'Transaction' : 'Statement'}</Pill>
                    <MatchStatusPill status={m.status} />
                    <span className="truncate text-xs text-[var(--color-ink-secondary)]">
                      {m.billIds.length ? `${m.billIds.length} linked bill${m.billIds.length === 1 ? '' : 's'}` : `${m.candidates.length} candidate${m.candidates.length === 1 ? '' : 's'}`}
                      {m.reasons[0] ? ` · ${m.reasons[0].detail}` : ''}
                    </span>
                  </span>
                  <span className="flex items-center gap-3 text-xs text-[var(--color-ink-secondary)]">
                    {m.score !== undefined ? <span className="font-num">{Math.round(m.score * 100)}%</span> : null}
                    <span>{formatRelativeTime(m.updatedAt)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="p-3">
            <LoadMore hasMore={!!query.hasNextPage} loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} />
          </div>
        </div>
      )}

      <MatchDrawer target={target} notice={notice} onClose={() => setTarget(null)} />
    </div>
  );
}
