import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ApiTransaction } from '../lib/api';
import { formatIstDateTime } from '../lib/date';
import { formatTxAmount } from '../lib/money';
import { invalidateFinanceQueries } from '../lib/queries';
import { useToast } from './Toast';
import { FINOBIX_INPUT_CLASS, FINOBIX_SECONDARY_BTN_CLASS } from './ui';

const title = (t: ApiTransaction) => `${t.counterparty ?? t.institution ?? 'Payment'} · ${formatTxAmount(t)} · ${formatIstDateTime(t.occurredAt)}`;

/** What Finobix decided about a payment by itself (confirmed, transfer, refund), each with a way to take it back. */
export function TransactionLinks({ transaction: tx, onUpdated }: { transaction: ApiTransaction; onUpdated?: (t: ApiTransaction) => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState('');
  const otherId = tx.link?.transactionId ?? tx.refundOf;
  const other = useQuery({ queryKey: ['transactions', 'one', otherId], queryFn: () => api.getTransaction(otherId!), enabled: !!otherId });
  const purchases = useQuery({
    queryKey: ['transactions', 'purchases', tx.id, search],
    queryFn: async () => (await api.getTransactions({ direction: 'debit', to: tx.occurredAt, search, limit: 50 })).items.filter((p) => p.amountPaise >= tx.amountPaise && p.link?.kind !== 'self_transfer').slice(0, 8),
    enabled: picking,
  });
  const act = useMutation({
    mutationFn: ({ run }: { run: () => Promise<ApiTransaction>; done: string }) => run(),
    onSuccess: async (updated, { done }) => {
      setPicking(false);
      onUpdated?.(updated);
      toast({ title: done, variant: 'success' });
      await invalidateFinanceQueries(queryClient);
    },
    onError: (error) => toast({ title: 'Could not save', description: error.message, variant: 'error' }),
  });
  const button = (text: string, done: string, run: () => Promise<ApiTransaction>) => (
    <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={act.isPending} onClick={() => act.mutate({ run, done })}>{text}</button>
  );
  const canBeRefund = tx.direction === 'credit' && !tx.link && !tx.refundOf;
  if (!tx.confirmedBy && !otherId && !tx.notOnStatement && !canBeRefund) return null;

  const row = 'flex flex-wrap items-center justify-between gap-2 p-3';
  const otherLine = other.data ? <span className="block break-words text-xs text-[var(--color-ink-secondary)]">{title(other.data)}</span> : null;
  return (
    <section aria-label="About this payment" className="divide-y divide-[var(--color-border-faded)] rounded-[10px] border border-[var(--color-border-faded)] text-sm">
      {tx.confirmedBy === 'auto' ? (
        <p className="p-3">Read by AI and added automatically<span className="block text-xs text-[var(--color-ink-secondary)]">If something is wrong, correct it below or delete it.</span></p>
      ) : tx.confirmedBy ? (
        <div className={row}>
          <span className="min-w-0 flex-1">Confirmed automatically<span className="block text-xs text-[var(--color-ink-secondary)]">{tx.confirmedBy === 'statement' ? 'Your bank statement has it.' : 'A bank message and an email agree.'}</span></span>
          {button('Undo', 'Confirmation undone. It is not counted until you confirm it.', () => api.patchTransaction(tx.id, { status: 'needs_review' }))}
        </div>
      ) : null}
      {tx.link ? (
        <div className={row}>
          <span className="min-w-0 flex-1">{tx.link.kind === 'self_transfer' ? 'Transfer between your accounts, not counted as spending or income' : 'This payment seems to have been reversed'}{otherLine}</span>
          {button(tx.link.kind === 'self_transfer' ? 'Not a transfer' : 'Not a reversal', 'Link removed', () => api.unlinkTransaction(tx.id))}
        </div>
      ) : tx.refundOf ? (
        <div className={row}>
          <span className="min-w-0 flex-1">Refund for{otherLine}</span>
          {button('Not this refund', 'Refund link removed', () => api.setRefundOf(tx.id, null))}
        </div>
      ) : null}
      {tx.notOnStatement ? <p className="p-3 text-[var(--color-warning-text)]">Not on your bank statement for this period. Please check it.</p> : null}
      {canBeRefund ? (
        <div className="space-y-2 p-3">
          <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} aria-expanded={picking} onClick={() => setPicking(!picking)}>{picking ? 'Cancel' : 'This is a refund'}</button>
          {picking ? (
            <>
              <input aria-label="Find the purchase" className={FINOBIX_INPUT_CLASS} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Which purchase? Type the merchant" />
              {purchases.data?.length === 0 ? <p className="text-xs text-[var(--color-ink-secondary)]">No earlier purchase of this amount or more found.</p> : null}
              <ul className="space-y-1">
                {(purchases.data ?? []).map((p) => (
                  <li key={p.id}>
                    <button type="button" disabled={act.isPending} className="w-full break-words rounded-[8px] px-2 py-1.5 text-left text-xs hover:bg-[var(--color-surface-subtle)]" onClick={() => act.mutate({ run: () => api.setRefundOf(tx.id, p.id), done: 'Refund linked' })}>{title(p)}</button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
