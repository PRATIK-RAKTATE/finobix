import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { FinanceAccountKind, FinanceAccountSuggestion } from '@finobix/contracts';
import { accountLabel, accountsApi, useAccounts, useAccountSuggestions, useRefreshAccounts } from '../../lib/accounts';
import { useToast } from '../Toast';
import { ErrorBanner, FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SELECT_CLASS } from '../ui';

const keyOf = (s: FinanceAccountSuggestion) => `${s.institution}|${s.kind}|${s.last4}`;

/** Accounts seen in the user's messages and statements; each is saved only when the user confirms it. */
export function AccountSuggestions({ emptyText, refetchInterval }: { emptyText?: string; refetchInterval?: number }) {
  const { toast } = useToast();
  const refresh = useRefreshAccounts();
  const accounts = useAccounts();
  const found = useAccountSuggestions(refetchInterval);
  const [kinds, setKinds] = useState<Record<string, FinanceAccountKind>>({});

  const add = useMutation({
    mutationFn: ({ s, kind }: { s: FinanceAccountSuggestion; kind: FinanceAccountKind }) => accountsApi.create({
      institution: s.institution, kind, last4: s.last4,
      parentAccountId: accounts.data?.find((a) => a.kind === 'bank' && a.last4 === s.parentLast4 && a.institution === s.institution)?.id ?? null,
    }),
    onSuccess: async () => { await refresh(); toast({ title: 'Account added', variant: 'success' }); },
    onError: (error) => toast({ title: 'Could not add the account', description: error.message, variant: 'error' }),
  });

  if (found.isError) return <ErrorBanner title="Could not look for accounts" message={found.error.message} onRetry={() => void found.refetch()} />;
  if (!found.data?.length) return emptyText && found.data ? <p className="text-sm text-[var(--color-ink-secondary)]">{emptyText}</p> : null;
  return (
    <ul className="divide-y divide-[var(--color-border-faded)] rounded-[12px] border border-[var(--color-border-faded)]">
      {found.data.map((s) => {
        const key = keyOf(s);
        const kind = s.kind ?? kinds[key];
        return (
          <li key={key} className="flex flex-wrap items-center gap-3 p-4 text-sm">
            <div className="min-w-0 flex-1 basis-[200px]">
              <p className="font-semibold">{accountLabel(s)}</p>
              <p className="text-xs text-[var(--color-ink-secondary)]">{s.transactions ? `Seen in ${s.transactions} payment${s.transactions === 1 ? '' : 's'}` : 'Seen in a statement'}{s.parentLast4 ? ` · on bank account ··${s.parentLast4}` : ''}</p>
            </div>
            {s.kind === null ? (
              <select aria-label={`Type of card ··${s.last4}`} className={`${FINOBIX_SELECT_CLASS} !w-auto`} value={kind ?? ''} onChange={(e) => setKinds({ ...kinds, [key]: e.target.value as FinanceAccountKind })}>
                <option value="" disabled>Which card?</option>
                <option value="credit_card">Credit card</option>
                <option value="debit_card">Debit card</option>
              </select>
            ) : null}
            <button type="button" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={!kind || add.isPending} onClick={() => kind && add.mutate({ s, kind })}>Yes, this is mine</button>
          </li>
        );
      })}
    </ul>
  );
}
