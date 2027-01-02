import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { StatementUpload } from '@finobix/contracts';
import { api, type ApiTransaction } from '../../lib/api';
import { formatIstDateTime } from '../../lib/date';
import { formatTxAmount } from '../../lib/money';
import { TransactionDrawer } from '../TransactionDrawer';
import { useAuth } from '../../lib/auth';
import { statementsApi } from '../../lib/statements';
import { useToast } from '../Toast';
import { FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS, SkeletonCard } from '../ui';

const payments = (n: number) => `${n} payment${n === 1 ? '' : 's'}`;

/** How the statement compares with the recorded transactions; missing payments are added only when the user agrees. */
export function StatementReconciliation({ statement }: { statement: StatementUpload }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const accountId = statement.account?.state === 'linked' ? statement.account.financeAccountId : null;
  const queryKey = ['statement-reconciliation', user?.id, statement.id, accountId, statement.extraction.updatedAt];
  const result = useQuery({ queryKey, queryFn: () => statementsApi.reconciliation(statement.id), enabled: accountId !== null && statement.extraction.status === 'verified' });
  const add = useMutation({
    mutationFn: () => statementsApi.addMissing(statement.id),
    onSuccess: async (updated) => {
      queryClient.setQueryData(queryKey, updated);
      toast({ title: 'Payments added', variant: 'success' });
      await queryClient.invalidateQueries({ predicate: (q) => ['transactions', 'summary'].includes(String(q.queryKey[0])) });
    },
    onError: (error) => toast({ title: 'Could not add the payments', description: error.message, variant: 'error' }),
  });
  const [showing, setShowing] = useState(false);
  const [opened, setOpened] = useState<ApiTransaction | null>(null);
  const r = result.data;
  const ids = r?.notOnStatement.slice(0, 30) ?? [];
  const unproven = useQuery({ queryKey: ['transactions', 'not-on-statement', ids], queryFn: () => Promise.all(ids.map((id) => api.getTransaction(id))), enabled: showing && ids.length > 0 });
  if (result.isLoading) return <SkeletonCard lines={1} />;
  if (!r?.rows) return null;
  return (
    <section aria-label="Recorded transactions" className="finobix-card flex flex-wrap items-center gap-3 p-4 text-sm">
      <div className="min-w-0 flex-1 basis-[240px] space-y-1">
        <p>{r.missing.length ? `${r.matched} of ${payments(r.rows)} on this statement are in your transactions.` : 'Every payment on this statement is in your transactions.'}</p>
        {r.notOnStatement.length ? <p className="text-[var(--color-warning-text)]">{payments(r.notOnStatement.length)} from your SMS or Gmail {r.notOnStatement.length === 1 ? 'is' : 'are'} not on this statement. Please check {r.notOnStatement.length === 1 ? 'it' : 'them'}.</p> : null}
      </div>
      {r.notOnStatement.length ? (
        <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} aria-expanded={showing} onClick={() => setShowing(!showing)}>{showing ? 'Hide' : 'Show'}</button>
      ) : null}
      {r.missing.length ? (
        <button type="button" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={add.isPending} onClick={() => add.mutate()}>
          {add.isPending ? 'Adding…' : `Add ${payments(r.missing.length)}`}
        </button>
      ) : null}
      {showing ? (
        <ul className="w-full divide-y divide-[var(--color-border-faded)] text-xs">
          {(unproven.data ?? []).map((t) => (
            <li key={t.id}><button type="button" className="w-full break-words py-2 text-left hover:underline" onClick={() => setOpened(t)}>{t.counterparty ?? 'Payment'} · {formatTxAmount(t)} · {formatIstDateTime(t.occurredAt)}</button></li>
          ))}
        </ul>
      ) : null}
      <TransactionDrawer transaction={opened} onClose={() => setOpened(null)} onUpdated={setOpened} />
    </section>
  );
}
