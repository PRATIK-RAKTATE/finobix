import { useEffect, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { AccountForm } from '../components/accounts/AccountForm';
import { AccountSuggestions } from '../components/accounts/AccountSuggestions';
import { StatementUploader } from '../components/statements/StatementUploader';
import { useToast } from '../components/Toast';
import { FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS, PageHeader } from '../components/ui';
import { accountLabel, useAccounts, useMailboxes } from '../lib/accounts';
import { api } from '../lib/api';

function Step({ n, title, text, children }: { n: number; title: string; text: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`setup-${n}`} className="finobix-card space-y-4 p-6">
      <div>
        <h2 id={`setup-${n}`} className="text-base font-semibold tracking-tight">{n}. {title}</h2>
        <p className="mt-1 text-sm text-[var(--color-ink-secondary)]">{text}</p>
      </div>
      {children}
    </section>
  );
}

/** First screen after signing up. Every step is optional and also in Settings. */
export function SetupPage() {
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  const accounts = useAccounts();
  const mailboxes = useMailboxes();
  const connect = useMutation({
    mutationFn: () => api.createGmailOauthUrl('/setup'),
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (error) => toast({ title: 'Could not connect Gmail', description: error.message, variant: 'error' }),
  });
  const gmail = params.get('gmail');
  useEffect(() => {
    if (!gmail) return;
    toast(gmail === 'connected' ? { title: 'Gmail connected', description: 'Your accounts appear below as emails are read.', variant: 'success' } : { title: 'Gmail was not connected', description: 'Please try again.', variant: 'error' });
    setParams({}, { replace: true });
  }, [gmail, setParams, toast]);
  const connected = mailboxes.data ?? [];

  return (
    <div className="finobix-page-in mx-auto w-full max-w-3xl space-y-6">
      <PageHeader title="Set up Finobix" subtitle="Skip anything you like. You can finish it later in Settings." action={<Link to="/" className={FINOBIX_SECONDARY_BTN_CLASS}>Skip for now</Link>} />
      <Step n={1} title="Connect Gmail" text="Finobix only reads bank alerts, bills and receipts. It can never send or delete email.">
        {connected.length ? <ul className="space-y-1 text-sm">{connected.map((m) => <li key={m.id} className="break-words font-semibold">{m.email}</li>)}</ul> : null}
        <button type="button" className={connected.length ? FINOBIX_SECONDARY_BTN_CLASS : FINOBIX_PRIMARY_BTN_CLASS} disabled={connect.isPending} onClick={() => connect.mutate()}>{connected.length ? 'Connect another Gmail' : 'Connect Gmail'}</button>
      </Step>
      <Step n={2} title="Confirm your accounts" text="Accounts and cards found in your messages and statements.">
        {accounts.data?.length ? <ul className="space-y-1 text-sm">{accounts.data.map((a) => <li key={a.id}>✓ {accountLabel(a)}</li>)}</ul> : null}
        <AccountSuggestions refetchInterval={15_000} emptyText={accounts.data?.length ? 'No other accounts found.' : 'None found yet. They appear here while your emails are read.'} />
      </Step>
      <Step n={3} title="Add what is missing" text="Only the bank, the type and the last 4 digits.">
        <AccountForm accounts={accounts.data ?? []} />
      </Step>
      <Step n={4} title="Upload statements" text="Finobix checks them against your payments and shows what is missing.">
        <StatementUploader />
      </Step>
      <div className="flex justify-end"><Link to="/" className={FINOBIX_PRIMARY_BTN_CLASS}>Finish</Link></div>
    </div>
  );
}
