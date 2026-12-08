import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, EyeOff, Link2Off, Mail, X } from 'lucide-react';
import type { ItrMatchDto, ItrReviewInvoice } from '@finobix/contracts';
import { useToast } from '../../components/Toast';
import { ConsentDialog, Pill, errorText } from '../../components/itr/ItrUi';
import { formatPaise } from '../../lib/money';
import { itrApi, itrKeys, matchStatusLabel, type ItrSource } from '../../lib/itr';

const SMALL_BTN =
  'inline-flex h-[30px] items-center gap-1 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--color-ink-primary)] shadow-subtle transition hover:border-[var(--color-border-focus)] disabled:pointer-events-none disabled:opacity-50';
const SMALL_PRIMARY =
  'inline-flex h-[30px] items-center gap-1 rounded-[6px] bg-[#20294C] px-2.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-white shadow-control transition hover:bg-[#0A2D67] disabled:pointer-events-none disabled:opacity-50 dark:bg-white dark:text-[#20294C]';

export function MatchStatusPill({ status }: { status: ItrMatchDto['status'] }) {
  const tone = status === 'confirmed' ? 'positive' : status === 'auto_matched' ? 'info' : status === 'suggested' ? 'warning' : 'neutral';
  return <Pill tone={tone}>{matchStatusLabel(status)}</Pill>;
}

export function Reasons({ reasons }: { reasons: ItrMatchDto['reasons'] }) {
  if (!reasons.length) return null;
  return (
    <ul className="flex flex-wrap gap-1">
      {reasons.map((r, i) => (
        <li
          key={i}
          title={r.code}
          className={`rounded-[4px] px-1.5 py-0.5 text-[10px] ${
            r.positive ? 'bg-[#42C251]/12 text-[var(--color-positive-text)]' : 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
          }`}
        >
          {r.positive ? '✓' : '✗'} {r.detail}
        </li>
      ))}
    </ul>
  );
}

/** One invoice option for a payment: vendor, number, date, amount, where it was found. */
export function InvoiceCard({
  invoice,
  selected,
  onSelect,
  onPreview,
  linked,
}: {
  invoice: ItrReviewInvoice;
  selected?: boolean;
  onSelect?: () => void;
  onPreview?: () => void;
  linked?: boolean;
}) {
  return (
    <div
      className={`rounded-[10px] border p-3 text-xs transition ${
        selected ? 'border-[var(--color-border-focus)] bg-[#375390]/8' : 'border-[var(--color-border-faded)] bg-[var(--color-surface)]'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <label className="flex min-w-0 items-start gap-2">
          {onSelect ? <input type="radio" className="mt-0.5" checked={!!selected} onChange={onSelect} /> : null}
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold text-[var(--color-ink-primary)]">{invoice.vendor || invoice.filename}</span>
            <span className="block truncate text-[var(--color-ink-secondary)]">
              {[invoice.invoiceNumber && `#${invoice.invoiceNumber}`, invoice.invoiceDate, invoice.foundIn && `Found in ${invoice.foundIn}`]
                .filter(Boolean)
                .join(' · ') || invoice.filename}
            </span>
          </span>
        </label>
        <span className="shrink-0 text-right">
          <span className="font-num block font-semibold text-[var(--color-ink-primary)]">
            {invoice.amountPaise != null ? formatPaise(invoice.amountPaise) : '—'}
          </span>
          {invoice.score !== undefined ? <span className="font-num text-[var(--color-ink-soft)]">{Math.round(invoice.score * 100)}% match</span> : null}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {linked ? <Pill tone="positive">Linked</Pill> : null}
        {onPreview && invoice.fileUrl ? (
          <button type="button" onClick={onPreview} className="font-semibold text-[var(--color-ink-primary)] underline">
            Preview side by side
          </button>
        ) : null}
      </div>
      {invoice.reasons.length ? (
        <div className="mt-2">
          <Reasons reasons={invoice.reasons} />
        </div>
      ) : null}
    </div>
  );
}

/** Confirm / reject / ignore / unlink a payment's bill link, or search Gmail for its invoice. */
export function MatchActions({
  source,
  transactionId,
  status,
  selectedBillIds,
  hasCandidates,
  notice,
  onDone,
}: {
  source: ItrSource;
  transactionId: string;
  status: ItrMatchDto['status'] | null;
  selectedBillIds: string[];
  hasCandidates: boolean;
  notice: string;
  onDone?: () => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [consent, setConsent] = useState(false);

  const act = useMutation({
    mutationFn: (action: 'confirm' | 'reject' | 'ignore' | 'unlink') => itrApi.matchAction(source, transactionId, action, action === 'confirm' || action === 'reject' ? selectedBillIds : []),
    onSuccess: async (_r, action) => {
      await queryClient.invalidateQueries({ queryKey: itrKeys.all });
      toast({
        title: { confirm: 'Match confirmed', reject: 'Match rejected', ignore: 'Payment ignored', unlink: 'Bill unlinked' }[action],
        variant: 'success',
      });
      onDone?.();
    },
    onError: (err) => toast({ title: 'Action failed', description: errorText(err, 'Try again.'), variant: 'error' }),
  });
  const find = useMutation({
    mutationFn: () => itrApi.findInEmail(source, transactionId),
    onSuccess: async () => {
      setConsent(false);
      await queryClient.invalidateQueries({ queryKey: itrKeys.all });
      toast({ title: 'Searching Gmail for this invoice', description: 'Progress shows on the Overview tab.', variant: 'success' });
    },
    onError: (err) => {
      setConsent(false);
      toast({ title: 'Search failed', description: errorText(err, 'Try again.'), variant: 'error' });
    },
  });

  const busy = act.isPending || find.isPending;
  return (
    <div className="flex flex-wrap gap-1.5">
      {status !== 'confirmed' && hasCandidates ? (
        <button type="button" className={SMALL_PRIMARY} disabled={busy || !selectedBillIds.length} onClick={() => act.mutate('confirm')}>
          <Check className="h-3 w-3" /> Confirm
        </button>
      ) : null}
      {hasCandidates && status !== 'rejected' ? (
        <button type="button" className={SMALL_BTN} disabled={busy} onClick={() => act.mutate('reject')}>
          <X className="h-3 w-3" /> Reject
        </button>
      ) : null}
      {status === 'confirmed' || status === 'auto_matched' ? (
        <button type="button" className={SMALL_BTN} disabled={busy} onClick={() => act.mutate('unlink')}>
          <Link2Off className="h-3 w-3" /> Unlink
        </button>
      ) : null}
      {status !== 'ignored' ? (
        <button type="button" className={SMALL_BTN} disabled={busy} onClick={() => act.mutate('ignore')} title="Not a tax-relevant payment">
          <EyeOff className="h-3 w-3" /> Ignore
        </button>
      ) : null}
      <button type="button" className={SMALL_BTN} disabled={busy} onClick={() => setConsent(true)}>
        <Mail className="h-3 w-3" /> Find in email
      </button>
      <ConsentDialog
        open={consent}
        notice={notice}
        title="Search Gmail for this invoice"
        confirmLabel="Search"
        pending={find.isPending}
        onConfirm={() => find.mutate()}
        onCancel={() => setConsent(false)}
      />
    </div>
  );
}
