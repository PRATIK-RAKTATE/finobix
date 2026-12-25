import { useId, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { INSTITUTIONS } from '@finobix/constants';
import type { FinanceAccount, FinanceAccountKind } from '@finobix/contracts';
import { accountLabel, accountsApi, KIND_LABELS, useRefreshAccounts, type AccountFields } from '../../lib/accounts';
import { useToast } from '../Toast';
import { FINOBIX_INPUT_CLASS, FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS, FINOBIX_SELECT_CLASS } from '../ui';

const words = (text: string) => text.split(/[\s,]+/).filter(Boolean);

/** Adds an account, or edits `account`. Only the last 4 digits are ever asked for. */
export function AccountForm({ account, accounts, onDone }: { account?: FinanceAccount; accounts: FinanceAccount[]; onDone?: () => void }) {
  const id = useId();
  const { toast } = useToast();
  const refresh = useRefreshAccounts();
  const [institution, setInstitution] = useState(account?.institution ?? '');
  const [kind, setKind] = useState<FinanceAccountKind>(account?.kind ?? 'bank');
  const [last4, setLast4] = useState(account?.last4 ?? '');
  const [name, setName] = useState(account?.name ?? '');
  const [parent, setParent] = useState(account?.parentAccountId ?? '');
  const [older, setOlder] = useState(account?.olderLast4.join(', ') ?? '');
  const [upi, setUpi] = useState(account?.upiIds.join(', ') ?? '');

  const save = useMutation({
    mutationFn: (fields: AccountFields) => (account ? accountsApi.update(account.id, fields) : accountsApi.create(fields)),
    onSuccess: async () => {
      toast({ title: account ? 'Account updated' : 'Account added', variant: 'success' });
      if (!account) { setLast4(''); setName(''); setOlder(''); setUpi(''); setParent(''); }
      onDone?.();
      await refresh();
    },
    onError: (error) => toast({ title: 'Could not save the account', description: error.message, variant: 'error' }),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate({
      institution: institution || null, kind, last4, name: name.trim() || null,
      parentAccountId: kind === 'debit_card' && parent ? parent : null, olderLast4: words(older), upiIds: words(upi),
    });
  }

  const banks = accounts.filter((a) => a.kind === 'bank' && a.id !== account?.id);
  const label = 'block space-y-1 text-xs font-semibold text-[var(--color-ink-secondary)]';
  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className={label}><label htmlFor={`${id}-bank`}>Bank</label>
          <select id={`${id}-bank`} className={FINOBIX_SELECT_CLASS} value={institution} onChange={(e) => setInstitution(e.target.value)}>
            <option value="">Not in this list</option>
            {institution && !INSTITUTIONS.some((i) => i.code === institution) ? <option value={institution}>{institution}</option> : null}
            {INSTITUTIONS.map((i) => <option key={i.code} value={i.code}>{i.name}</option>)}
          </select>
        </div>
        <div className={label}><label htmlFor={`${id}-kind`}>Type</label>
          <select id={`${id}-kind`} className={FINOBIX_SELECT_CLASS} value={kind} onChange={(e) => setKind(e.target.value as FinanceAccountKind)}>
            {Object.entries(KIND_LABELS).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
        </div>
        <div className={label}><label htmlFor={`${id}-last4`}>Last 4 digits only</label>
          <input id={`${id}-last4`} className={FINOBIX_INPUT_CLASS} value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, ''))} inputMode="numeric" autoComplete="off" pattern="\d{4}" maxLength={4} required />
        </div>
      </div>
      <details open={!!account}>
        <summary className="cursor-pointer text-xs font-semibold">More details (optional)</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className={label}><label htmlFor={`${id}-name`}>Name</label>
            <input id={`${id}-name`} className={FINOBIX_INPUT_CLASS} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Salary account" />
          </div>
          {kind === 'debit_card' ? (
            <div className={label}><label htmlFor={`${id}-parent`}>Bank account of this card</label>
              <select id={`${id}-parent`} className={FINOBIX_SELECT_CLASS} value={parent} onChange={(e) => setParent(e.target.value)}>
                <option value="">Not chosen</option>
                {banks.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
              </select>
            </div>
          ) : null}
          <div className={label}><label htmlFor={`${id}-older`}>Last 4 digits of replaced cards</label>
            <input id={`${id}-older`} className={FINOBIX_INPUT_CLASS} value={older} onChange={(e) => setOlder(e.target.value)} placeholder="1234, 5678" />
          </div>
          <div className={label}><label htmlFor={`${id}-upi`}>Your UPI IDs</label>
            <input id={`${id}-upi`} className={FINOBIX_INPUT_CLASS} value={upi} onChange={(e) => setUpi(e.target.value)} placeholder="name@bank" />
          </div>
        </div>
      </details>
      <div className="flex gap-2">
        <button type="submit" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={save.isPending}>{save.isPending ? 'Saving…' : account ? 'Save changes' : 'Add account'}</button>
        {account ? <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} onClick={onDone}>Cancel</button> : null}
      </div>
    </form>
  );
}
