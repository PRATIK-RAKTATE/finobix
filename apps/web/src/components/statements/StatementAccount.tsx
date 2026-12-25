import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FinanceAccount, FinanceAccountKind, StatementUpload } from '@finobix/contracts';
import { useAuth } from '../../lib/auth';
import { accountLabel, accountsApi, KIND_LABELS, useAccounts, useRefreshAccounts } from '../../lib/accounts';
import { statementsApi } from '../../lib/statements';
import { useToast } from '../Toast';
import { FINOBIX_INPUT_CLASS, FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS } from '../ui';

const mailboxes = (a: FinanceAccount) => a.mailboxes.filter((m) => m.status === 'confirmed').map((m) => m.email).join(', ');

/** The account a statement belongs to: shown when it matches exactly, otherwise the user confirms or chooses. */
export function StatementAccount({ statement }: { statement: StatementUpload }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const accounts = useAccounts();
  const refresh = useRefreshAccounts();
  const [changing, setChanging] = useState(false);
  const [chosen, setChosen] = useState('');
  const [kind, setKind] = useState<FinanceAccountKind>('bank');

  const save = useMutation({
    mutationFn: async (work: () => Promise<StatementUpload>) => work(),
    onSuccess: async (updated) => {
      queryClient.setQueryData(['statement', user?.id, statement.id], updated);
      setChanging(false);
      await refresh();
    },
    onError: (error) => toast({ title: 'Could not save the account', description: error.message, variant: 'error' }),
  });

  const link = statement.account;
  if (!link || !accounts.data) return null;
  const linked = link.state === 'linked' ? accounts.data.find((a) => a.id === link.financeAccountId) : undefined;

  if (linked && !changing) {
    return (
      <section aria-label="Account" className="finobix-card flex flex-wrap items-center gap-3 p-4 text-sm">
        <p className="min-w-0 flex-1 break-words">
          <span className="font-semibold">{accountLabel(linked)}</span>
          <span className="text-[var(--color-ink-secondary)]">{mailboxes(linked) ? ` → ${mailboxes(linked)}` : ' · no Gmail linked'}</span>
        </p>
        <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} onClick={() => setChanging(true)}>Change</button>
      </section>
    );
  }

  const isNew = link.state === 'new' && !changing;
  const choices = accounts.data.filter((a) => a.kind !== 'debit_card');
  // Accounts that fit what the statement prints come first.
  const fits = new Set(link.state === 'choose' ? link.options : []);
  choices.sort((a, b) => Number(fits.has(b.id)) - Number(fits.has(a.id)));

  return (
    <section aria-label="Account" className="finobix-card space-y-3 p-4 text-sm">
      {isNew ? (
        <>
          <p>This statement is for <span className="font-semibold">{accountLabel(link.proposed)}</span>. Correct?</p>
          <div className="flex flex-wrap items-center gap-2">
            {link.proposed.kind ? null : (
              <select aria-label="Account type" className={`${FINOBIX_INPUT_CLASS} w-auto`} value={kind} onChange={(e) => setKind(e.target.value as FinanceAccountKind)}>
                <option value="bank">{KIND_LABELS.bank}</option>
                <option value="credit_card">{KIND_LABELS.credit_card}</option>
              </select>
            )}
            <button
              type="button" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={save.isPending}
              onClick={() => save.mutate(async () => {
                const made = (await accountsApi.create({ ...link.proposed, kind: link.proposed.kind ?? kind })).data;
                return statementsApi.chooseAccount(statement.id, made.id);
              })}
            >
              Yes, save this account
            </button>
            {choices.length ? <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} onClick={() => setChanging(true)}>No, choose another</button> : null}
          </div>
        </>
      ) : choices.length ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => { event.preventDefault(); if (chosen) save.mutate(() => statementsApi.chooseAccount(statement.id, chosen)); }}
        >
          <label className="min-w-0 flex-1 space-y-1">
            <span className="block">Which account is this statement for?</span>
            <select className={FINOBIX_INPUT_CLASS} value={chosen} onChange={(e) => setChosen(e.target.value)}>
              <option value="">Choose an account</option>
              {choices.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
            </select>
          </label>
          <button type="submit" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={!chosen || save.isPending}>Save</button>
          {changing ? <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} onClick={() => setChanging(false)}>Cancel</button> : null}
        </form>
      ) : (
        <p>The account number was not found on this statement, and you have no saved accounts to choose from yet.</p>
      )}
    </section>
  );
}
