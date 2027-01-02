import { useEffect, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Landmark } from 'lucide-react';
import { useLocation } from 'react-router';
import type { FinanceAccount } from '@finobix/contracts';
import { accountLabel, accountsApi, useAccounts, useMailboxes, useRefreshAccounts } from '../../lib/accounts';
import { useToast } from '../Toast';
import { ConfirmDialog, ErrorBanner, FINOBIX_INPUT_CLASS, FINOBIX_SECONDARY_BTN_CLASS, FINOBIX_SELECT_CLASS, Skeleton, SkeletonRows } from '../ui';
import { AccountForm } from './AccountForm';
import { AccountGaps } from './AccountGaps';
import { AccountSuggestions } from './AccountSuggestions';

/** Settings → My accounts. */
export function AccountsSection() {
  const accounts = useAccounts();
  const { hash } = useLocation();
  const [adding, setAdding] = useState(false);
  // Links from "What is missing" point at a part of this page, which the router does not scroll to.
  useEffect(() => { if (hash) document.getElementById(hash.slice(1))?.scrollIntoView(); }, [hash, accounts.isLoading]);

  return (
    <section id="accounts" aria-labelledby="accounts-title" className="finobix-card space-y-5 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="accounts-title" className="flex items-center gap-2 text-base font-semibold tracking-tight"><Landmark className="h-4 w-4 text-[#42C251]" aria-hidden="true" /> My accounts</h2>
          <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">Your bank accounts and cards. Payments between them are not counted as spending. Only the last 4 digits are saved.</p>
        </div>
        <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} aria-expanded={adding} onClick={() => setAdding(!adding)}>{adding ? 'Close' : 'Add account'}</button>
      </div>
      {adding ? <AccountForm accounts={accounts.data ?? []} onDone={() => setAdding(false)} /> : null}
      {accounts.isError ? <ErrorBanner title="Could not load your accounts" message={accounts.error.message} onRetry={() => void accounts.refetch()} /> : null}
      {accounts.isLoading ? <div className="overflow-hidden rounded-[12px] border border-[var(--color-border-faded)]"><SkeletonRows rows={2} card={false} /></div> : null}
      {accounts.data?.length ? (
        <ul className="divide-y divide-[var(--color-border-faded)] rounded-[12px] border border-[var(--color-border-faded)]">
          {accounts.data.map((a) => <AccountRow key={a.id} account={a} accounts={accounts.data} />)}
        </ul>
      ) : accounts.data ? <p className="text-sm text-[var(--color-ink-secondary)]">No accounts saved yet.</p> : null}
      <AccountSuggestions />
      <AccountGaps />
    </section>
  );
}

function AccountRow({ account, accounts }: { account: FinanceAccount; accounts: FinanceAccount[] }) {
  const { toast } = useToast();
  const refresh = useRefreshAccounts();
  const mailboxes = useMailboxes();
  const { hash, key } = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => { if (hash === `#account-${account.id}`) setOpen(true); }, [hash, key, account.id]);
  const [password, setPassword] = useState('');
  const [mergeId, setMergeId] = useState('');
  const [asking, setAsking] = useState<'remove' | 'merge' | null>(null);
  const act = useMutation({
    mutationFn: ({ run }: { run: () => Promise<unknown>; done: string }) => run(),
    onSuccess: async (_result, { done }) => { setAsking(null); setPassword(''); setMergeId(''); toast({ title: done, variant: 'success' }); await refresh(); },
    onError: (error) => { setAsking(null); toast({ title: 'Could not save', description: error.message, variant: 'error' }); },
  });
  const decide = (mailboxId: string, decision: 'confirmed' | 'rejected' | null, done: string) => act.mutate({ run: () => accountsApi.decideMailbox(account.id, mailboxId, decision), done });

  // Mailboxes with evidence first, then every other connected one, so the user can always link by hand.
  const boxes = [
    ...account.mailboxes,
    ...(mailboxes.data ?? []).filter((m) => !account.mailboxes.some((x) => x.mailboxId === m.id)).map((m) => ({ mailboxId: m.id, email: m.email, status: null, reason: null })),
  ];
  const linked = account.mailboxes.filter((m) => m.status === 'confirmed').map((m) => m.email);
  const suggested = account.mailboxes.filter((m) => m.status === 'suggested');
  const mergeable = accounts.filter((a) => a.id !== account.id && a.kind === account.kind && (!a.institution || !account.institution || a.institution === account.institution));
  const btn = FINOBIX_SECONDARY_BTN_CLASS;

  const box = (m: (typeof boxes)[number]) => (
    <li key={m.mailboxId} className="flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-0 flex-1 break-words">{m.email}{m.status === 'confirmed' ? ' · linked' : m.status === 'rejected' ? ' · not used for this account' : ''}{m.reason ? <span className="block text-xs text-[var(--color-ink-secondary)]">{m.reason}</span> : null}</span>
      {m.status === 'confirmed' || m.status === 'rejected'
        ? <button type="button" className={btn} disabled={act.isPending} onClick={() => decide(m.mailboxId, null, 'Link choice removed')}>Undo</button>
        : <button type="button" className={btn} disabled={act.isPending} onClick={() => decide(m.mailboxId, 'confirmed', 'Gmail linked')}>Link</button>}
      {m.status === 'suggested' ? <button type="button" className={btn} disabled={act.isPending} onClick={() => decide(m.mailboxId, 'rejected', 'Suggestion removed')}>Not this one</button> : null}
    </li>
  );

  return (
    <li id={`account-${account.id}`} className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{accountLabel(account)}</p>
          <p className="break-words text-xs text-[var(--color-ink-secondary)]">
            {linked.length ? `Gmail: ${linked.join(', ')}` : 'No Gmail linked'}{account.olderLast4.length ? ` · before: ··${account.olderLast4.join(', ··')}` : ''}
          </p>
        </div>
        <button type="button" className={btn} aria-expanded={open} aria-label={`${open ? 'Close' : 'Edit'} ${accountLabel(account)}`} onClick={() => setOpen(!open)}>{open ? 'Close' : 'Edit'}</button>
      </div>
      {!open && suggested.length ? <ul className="space-y-2">{suggested.map(box)}</ul> : null}
      {open ? (
        <div className="space-y-5 border-t border-[var(--color-border-faded)] pt-4">
          <AccountForm account={account} accounts={accounts} onDone={() => setOpen(false)} />
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Gmail that gets this account&apos;s emails</h3>
            {boxes.length ? <ul className="space-y-2">{boxes.map(box)}</ul> : <p className="text-sm text-[var(--color-ink-secondary)]">Connect a Gmail first.</p>}
          </div>
          <form className="space-y-2" onSubmit={(e: FormEvent) => { e.preventDefault(); act.mutate({ run: () => accountsApi.setPassword(account.id, password), done: 'Password saved' }); }}>
            <h3 className="text-sm font-semibold">Password of its PDFs</h3>
            <p className="text-xs text-[var(--color-ink-secondary)]">{account.hasStatementPassword ? 'A password is saved. It is encrypted and never shown.' : 'Opens locked statements and bills. It is encrypted and never shown again.'}</p>
            <div className="flex flex-wrap gap-2">
              <input type="password" aria-label="PDF password" autoComplete="off" className={`${FINOBIX_INPUT_CLASS} !w-60`} value={password} onChange={(e) => setPassword(e.target.value)} maxLength={200} required />
              <button type="submit" className={btn} disabled={!password || act.isPending}>{account.hasStatementPassword ? 'Replace' : 'Save'}</button>
              {account.hasStatementPassword ? <button type="button" className={btn} disabled={act.isPending} onClick={() => act.mutate({ run: () => accountsApi.setPassword(account.id, null), done: 'Password removed' })}>Remove password</button> : null}
            </div>
          </form>
          <div className="flex flex-wrap items-center gap-2">
            {mergeable.length ? (
              <>
                <select aria-label="Account that is the same as this one" className={`${FINOBIX_SELECT_CLASS} !w-auto max-w-full`} value={mergeId} onChange={(e) => setMergeId(e.target.value)}>
                  <option value="">Same as another account?</option>
                  {mergeable.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                </select>
                <button type="button" className={btn} disabled={!mergeId || act.isPending} onClick={() => setAsking('merge')}>Merge</button>
              </>
            ) : null}
            <button type="button" className={`${btn} !text-[var(--color-danger-text)]`} disabled={act.isPending} onClick={() => setAsking('remove')}>Remove account</button>
          </div>
        </div>
      ) : null}
      <ConfirmDialog
        open={asking !== null}
        title={asking === 'merge' ? 'Merge these accounts?' : 'Remove this account?'}
        description={asking === 'merge'
          ? `${accountLabel(mergeable.find((a) => a.id === mergeId) ?? account)} becomes part of ${accountLabel(account)}. Its payments move with it.`
          : `${accountLabel(account)} is removed from your list. Its payments stay.`}
        confirmLabel={asking === 'merge' ? 'Merge' : 'Remove'}
        destructive={asking === 'remove'}
        isPending={act.isPending}
        onCancel={() => setAsking(null)}
        onConfirm={() => act.mutate(asking === 'merge'
          ? { run: () => accountsApi.merge(account.id, mergeId), done: 'Accounts merged' }
          : { run: () => accountsApi.remove(account.id), done: 'Account removed' })}
      />
    </li>
  );
}
