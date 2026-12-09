import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { Copy, FileText, Receipt } from 'lucide-react';
import type { ItrBillDto, ItrSourceAmount } from '@finobix/contracts';
import { DownloadButton, Drawer, FilePreview, LoadMore, Pill, errorText } from '../../components/itr/ItrUi';
import { EmptyState, ErrorBanner, FINOBIX_SELECT_CLASS, Skeleton } from '../../components/ui';
import { formatIstDate } from '../../lib/date';
import { ITR_BILL_STATUSES, ITR_SECTIONS, documentTypeLabel, formatForeign, itrApi, itrKeys, sectionLabel } from '../../lib/itr';
import { formatPaise } from '../../lib/money';
import { BillDrawer } from './BillDrawer';
import { BillStatusPill, billAmount } from './billUi';

function sourceAmount(amount: ItrSourceAmount | null | undefined) {
  if (amount?.amountPaise != null) return formatPaise(amount.amountPaise);
  return amount?.foreignAmount ? formatForeign(amount.foreignAmount) : '—';
}

const AMOUNT_CELL = 'font-num whitespace-nowrap px-4 py-3 text-right text-xs text-[var(--color-ink-primary)]';

export function BillsTab({ fy }: { fy: string }) {
  const [status, setStatus] = useState('');
  const [section, setSection] = useState('');
  const [duplicates, setDuplicates] = useState<'' | 'true' | 'false'>('false');
  const [pdf, setPdf] = useState<ItrBillDto | null>(null);
  const [params, setParams] = useSearchParams();
  const openId = params.get('bill');
  const setOpenId = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set('bill', id);
    else next.delete('bill');
    setParams(next, { replace: true });
  };

  const filters = { status, section, duplicates };
  const query = useInfiniteQuery({
    queryKey: itrKeys.bills(fy, filters),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      itrApi.bills({ fy, status: status || undefined, section: section || undefined, duplicates: duplicates || undefined, limit: 50, cursor: pageParam }),
    getNextPageParam: (last) => last.pagination.nextCursor ?? undefined,
    refetchInterval: (q) => (q.state.data?.pages.some((p) => p.items.some((b) => ['candidate', 'processing'].includes(b.status))) ? 4000 : false),
  });
  const bills = query.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="space-y-4">
      <div className="finobix-card flex flex-wrap items-end gap-3 p-4">
        <label className="min-w-[180px] flex-1">
          <span className="mb-1 block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={FINOBIX_SELECT_CLASS}>
            <option value="">All statuses</option>
            {ITR_BILL_STATUSES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-[220px] flex-1">
          <span className="mb-1 block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">Section</span>
          <select value={section} onChange={(e) => setSection(e.target.value)} className={FINOBIX_SELECT_CLASS}>
            <option value="">All sections</option>
            {ITR_SECTIONS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-[180px] flex-1">
          <span className="mb-1 block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">Duplicates</span>
          <select value={duplicates} onChange={(e) => setDuplicates(e.target.value as '' | 'true' | 'false')} className={FINOBIX_SELECT_CLASS}>
            <option value="false">Hide duplicates</option>
            <option value="true">Only duplicates</option>
            <option value="">Show all</option>
          </select>
        </label>
      </div>

      {query.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : query.isError ? (
        <ErrorBanner message={errorText(query.error, 'Could not load bills.')} onRetry={() => void query.refetch()} />
      ) : !bills.length ? (
        <EmptyState
          icon={<Receipt className="h-5 w-5" />}
          title="No bills found"
          description={`Run a Gmail scan or upload bills for ${fy} from the Overview tab.`}
        />
      ) : (
        <div className="finobix-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-[var(--color-surface-subtle)]">
                <tr className="text-left text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                  <th className="px-4 py-2.5">Bill</th>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Section</th>
                  <th className="px-4 py-2.5">Payment</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right">Statement amount</th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right">Email amount</th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right">PDF / document amount</th>
                </tr>
              </thead>
              <tbody>
                {bills.map((bill) => {
                  const emailBill = bill.documentSource === 'email_body';
                  const storedAmount = billAmount(bill);
                  const emailAmount = bill.sourceAmounts ? sourceAmount(bill.sourceAmounts.email) : emailBill ? storedAmount : '—';
                  const documentAmount = bill.sourceAmounts ? sourceAmount(bill.sourceAmounts.document) : emailBill ? '—' : storedAmount;
                  const editedAmount = storedAmount !== '—' && storedAmount !== (emailBill ? emailAmount : documentAmount);
                  const isPdf = bill.hasOriginal && (/^application\/(?:x-)?pdf\b/i.test(bill.mimeType) || /\.pdf$/i.test(bill.filename));
                  return (
                    <tr
                      key={bill.id}
                      tabIndex={0}
                      onClick={() => setOpenId(bill.id)}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && e.key === 'Enter') setOpenId(bill.id);
                      }}
                      className="cursor-pointer border-t border-[var(--color-border-faded)] transition hover:bg-[var(--color-surface-subtle)]"
                    >
                      <td className="min-w-[210px] max-w-[320px] px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          {isPdf ? (
                            <button
                              type="button"
                              title="Open PDF"
                              aria-label={`Open PDF: ${bill.filename}`}
                              className="grid size-9 shrink-0 place-items-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-accent-navy)] transition hover:border-[var(--color-border-focus)] hover:bg-[var(--color-surface-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]"
                              onClick={(event) => {
                                event.stopPropagation();
                                setPdf(bill);
                              }}
                            >
                              <FileText className="size-4" aria-hidden="true" />
                            </button>
                          ) : null}
                          <div className="min-w-0">
                            <p className="truncate font-medium text-[var(--color-ink-primary)]">
                              {bill.fields?.title || bill.fields?.vendorName || bill.filename}
                            </p>
                            <p className="truncate text-xs text-[var(--color-ink-secondary)]">
                              {bill.fields ? documentTypeLabel(bill.fields.documentType) : bill.filename}
                              {bill.origin === 'gmail' ? ` · ${bill.fromEmail}` : bill.origin === 'capture' ? ' · receipt capture' : ' · upload'}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-[var(--color-ink-secondary)]">
                        {bill.fields?.invoiceDate ?? formatIstDate(bill.emailDate)}
                      </td>
                      <td className="px-4 py-3 text-xs text-[var(--color-ink-primary)]">{bill.fields ? sectionLabel(bill.fields.itrSection).split(' · ')[0] : '—'}</td>
                      <td className="px-4 py-3">
                        {bill.payment?.status === 'found' ? (
                          <Pill tone="positive">Paid</Pill>
                        ) : bill.payment?.status === 'suggested' ? (
                          <Pill tone="info">Suggested</Pill>
                        ) : (
                          <Pill>Not found</Pill>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span className="flex flex-wrap gap-1">
                          <BillStatusPill status={bill.status} />
                          {bill.duplicateOf ? (
                            <Pill tone="warning">
                              <Copy className="h-3 w-3" /> Dup
                            </Pill>
                          ) : null}
                        </span>
                      </td>
                      <td className={AMOUNT_CELL}>
                        {bill.sourceAmounts?.statement.length ? (
                          <ul className="space-y-1">
                            {bill.sourceAmounts.statement.map((payment) => (
                              <li key={payment.rowId} className="flex items-center justify-end gap-1.5">
                                {payment.suggested ? <span className="text-[var(--color-ink-secondary)]">Suggested</span> : null}
                                <Link
                                  to={`/itr/statements/${payment.statementId}?fy=${fy}`}
                                  onClick={(event) => event.stopPropagation()}
                                  className="font-semibold underline decoration-[var(--color-border-focus)] underline-offset-4"
                                  title="Open statement"
                                >
                                  {formatPaise(payment.amountPaise)}
                                </Link>
                              </li>
                            ))}
                          </ul>
                        ) : '—'}
                      </td>
                      <td className={AMOUNT_CELL}>
                        {emailAmount}
                        {editedAmount && emailBill ? <p className="mt-1 text-[var(--color-ink-secondary)]">Saved {storedAmount}</p> : null}
                      </td>
                      <td className={`${AMOUNT_CELL} font-semibold`}>
                        {documentAmount}
                        {editedAmount && !emailBill ? <p className="mt-1 font-normal text-[var(--color-ink-secondary)]">Saved {storedAmount}</p> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="p-3">
            <LoadMore hasMore={!!query.hasNextPage} loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} />
          </div>
        </div>
      )}

      <BillDrawer billId={openId} onClose={() => setOpenId(null)} onOpenBill={setOpenId} />
      <Drawer
        open={!!pdf}
        onClose={() => setPdf(null)}
        title={pdf?.filename ?? 'PDF'}
        wide
        footer={pdf ? (
          <DownloadButton path={itrApi.billFilePath(pdf.id)} filename={pdf.filename}>Download PDF</DownloadButton>
        ) : null}
      >
        {pdf ? (
          <FilePreview path={itrApi.billFilePath(pdf.id)} filename={pdf.filename} mimeType="application/pdf" className="h-full min-h-80" />
        ) : null}
      </Drawer>
    </div>
  );
}
