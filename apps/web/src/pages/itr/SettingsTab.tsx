import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import type { ItrSettingsDto, ItrSettingsInput } from '@finobix/contracts';
import { useToast } from '../../components/Toast';
import { SectionTitle, errorText } from '../../components/itr/ItrUi';
import {
  ErrorBanner,
  FINOBIX_INPUT_CLASS,
  FINOBIX_PRIMARY_BTN_CLASS,
  FINOBIX_SECONDARY_BTN_CLASS,
  FINOBIX_SELECT_CLASS,
  FINOBIX_TEXTAREA_CLASS,
  Skeleton,
} from '../../components/ui';
import { api } from '../../lib/api';
import { ITR_SECTIONS, itrApi, itrKeys, type ItrSection } from '../../lib/itr';

const ICON_BTN =
  'rounded-[6px] p-2 text-[var(--color-ink-soft)] transition hover:bg-[var(--color-danger-bg)] hover:text-[var(--color-danger-text)]';

function SettingsForm({ settings }: { settings: ItrSettingsDto }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [domains, setDomains] = useState(settings.senderDomains.join('\n'));
  const [rules, setRules] = useState(settings.sectionRules.map((r) => ({ ...r })));
  const [aliases, setAliases] = useState(Object.entries(settings.merchantAliases).map(([from, to]) => ({ from, to })));
  const [newPasswords, setNewPasswords] = useState('');
  const [clearPasswords, setClearPasswords] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (input: ItrSettingsInput) => itrApi.saveSettings(input),
    onSuccess: async () => {
      setNewPasswords('');
      setClearPasswords(false);
      await queryClient.invalidateQueries({ queryKey: itrKeys.settings });
      toast({ title: 'ITR settings saved', description: 'Use “Match again” to apply new rules to existing bills.', variant: 'success' });
    },
    onError: (err) => setError(errorText(err, 'Could not save settings.')),
  });

  const submit = () => {
    setError(null);
    const senderDomains = [...new Set(domains.split(/[\s,]+/).map((d) => d.trim().toLowerCase()).filter(Boolean))];
    const bad = senderDomains.find((d) => !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(d));
    if (bad) {
      setError(`“${bad}” is not a domain like insurer.com.`);
      return;
    }
    const merchantAliases = Object.fromEntries(aliases.filter((a) => a.from.trim() && a.to.trim()).map((a) => [a.from.trim(), a.to.trim()]));
    const passwords = newPasswords.split('\n').map((p) => p.trim()).filter(Boolean);
    const input: ItrSettingsInput = {
      senderDomains,
      sectionRules: rules.filter((r) => r.match.trim()).map((r) => ({ match: r.match.trim(), section: r.section })),
      merchantAliases,
    };
    // Omitting pdfPasswords keeps the stored ones; a list replaces them.
    if (clearPasswords) input.pdfPasswords = [];
    else if (passwords.length) input.pdfPasswords = passwords;
    save.mutate(input);
  };

  return (
    <div className="space-y-6">
      <section className="finobix-card p-5">
        <SectionTitle>Extra sender domains</SectionTitle>
        <p className="mb-2 text-xs text-[var(--color-ink-secondary)]">
          The scan already knows common insurers, banks and billers. Add domains that send your bills, one per line (for example your
          landlord’s property manager or a school).
        </p>
        <textarea rows={4} value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="school.edu.in" className={FINOBIX_TEXTAREA_CLASS} />
      </section>

      <section className="finobix-card p-5">
        <SectionTitle
          action={
            <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={rules.length >= 80} onClick={() => setRules([...rules, { match: '', section: '80C' }])}>
              <Plus className="h-3.5 w-3.5" /> Add rule
            </button>
          }
        >
          Section rules
        </SectionTitle>
        <p className="mb-3 text-xs text-[var(--color-ink-secondary)]">When a bill’s vendor or title contains this text, suggest this section.</p>
        {rules.length ? (
          <ul className="space-y-2">
            {rules.map((rule, i) => (
              <li key={i} className="flex gap-2">
                <input
                  value={rule.match}
                  maxLength={200}
                  placeholder="e.g. LIC"
                  onChange={(e) => setRules(rules.map((r, j) => (j === i ? { ...r, match: e.target.value } : r)))}
                  className={FINOBIX_INPUT_CLASS}
                />
                <select
                  value={rule.section}
                  onChange={(e) => setRules(rules.map((r, j) => (j === i ? { ...r, section: e.target.value as ItrSection } : r)))}
                  className={`${FINOBIX_SELECT_CLASS} max-w-[260px]`}
                >
                  {ITR_SECTIONS.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
                <button type="button" aria-label="Remove rule" className={ICON_BTN} onClick={() => setRules(rules.filter((_, j) => j !== i))}>
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-[var(--color-ink-soft)]">No custom rules.</p>
        )}
      </section>

      <section className="finobix-card p-5">
        <SectionTitle
          action={
            <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={aliases.length >= 80} onClick={() => setAliases([...aliases, { from: '', to: '' }])}>
              <Plus className="h-3.5 w-3.5" /> Add alias
            </button>
          }
        >
          Merchant aliases
        </SectionTitle>
        <p className="mb-3 text-xs text-[var(--color-ink-secondary)]">
          Teach matching that a statement name means a vendor, e.g. “BILLDESK*HDFCLIFE” → “HDFC Life”.
        </p>
        {aliases.length ? (
          <ul className="space-y-2">
            {aliases.map((alias, i) => (
              <li key={i} className="flex items-center gap-2">
                <input
                  value={alias.from}
                  maxLength={100}
                  placeholder="As it appears on the statement"
                  onChange={(e) => setAliases(aliases.map((a, j) => (j === i ? { ...a, from: e.target.value } : a)))}
                  className={FINOBIX_INPUT_CLASS}
                />
                <span className="text-[var(--color-ink-soft)]">→</span>
                <input
                  value={alias.to}
                  maxLength={100}
                  placeholder="Vendor name on the bill"
                  onChange={(e) => setAliases(aliases.map((a, j) => (j === i ? { ...a, to: e.target.value } : a)))}
                  className={FINOBIX_INPUT_CLASS}
                />
                <button type="button" aria-label="Remove alias" className={ICON_BTN} onClick={() => setAliases(aliases.filter((_, j) => j !== i))}>
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-[var(--color-ink-soft)]">No aliases.</p>
        )}
      </section>

      <section className="finobix-card p-5">
        <SectionTitle>PDF passwords</SectionTitle>
        <p className="mb-2 text-xs text-[var(--color-ink-secondary)]">
          {settings.pdfPasswordCount
            ? `${settings.pdfPasswordCount} password${settings.pdfPasswordCount === 1 ? '' : 's'} stored (encrypted). Entering new ones below replaces them.`
            : 'No passwords stored. Banks often use your date of birth or part of your PAN.'}
        </p>
        <textarea
          rows={3}
          value={newPasswords}
          disabled={clearPasswords}
          onChange={(e) => setNewPasswords(e.target.value)}
          placeholder="One password per line (up to 20)"
          autoComplete="off"
          className={FINOBIX_TEXTAREA_CLASS}
        />
        {settings.pdfPasswordCount ? (
          <label className="mt-2 flex items-center gap-2 text-xs text-[var(--color-ink-secondary)]">
            <input type="checkbox" checked={clearPasswords} onChange={(e) => setClearPasswords(e.target.checked)} />
            Delete all stored passwords
          </label>
        ) : null}
      </section>

      {error ? <ErrorBanner title="Not saved" message={error} /> : null}
      <button type="button" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={save.isPending} onClick={submit}>
        {save.isPending ? 'Saving…' : 'Save ITR settings'}
      </button>
    </div>
  );
}

function PrimaryMailbox() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const accountsQuery = useQuery({ queryKey: ['email', 'accounts'], queryFn: api.getEmailAccounts });
  const primaryQuery = useQuery({ queryKey: itrKeys.primary, queryFn: itrApi.primaryMailbox });
  const [value, setValue] = useState('');
  useEffect(() => {
    setValue(primaryQuery.data?.accountId ?? '');
  }, [primaryQuery.data?.accountId]);

  const save = useMutation({
    mutationFn: (accountId: string) => itrApi.setPrimaryMailbox(accountId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: itrKeys.all });
      toast({ title: 'Primary mailbox saved', description: 'Duplicates and matches were recalculated.', variant: 'success' });
    },
    onError: (err) => toast({ title: 'Could not save', description: errorText(err, 'Try again.'), variant: 'error' }),
  });

  const accounts = accountsQuery.data ?? [];
  return (
    <section className="finobix-card p-5">
      <SectionTitle>Primary mailbox</SectionTitle>
      <p className="mb-3 text-xs text-[var(--color-ink-secondary)]">
        When the same invoice arrives in two connected mailboxes, keep the copy from this one.
      </p>
      {accountsQuery.isLoading || primaryQuery.isLoading ? (
        <Skeleton className="h-10 w-full" />
      ) : accounts.length < 2 ? (
        <p className="text-xs text-[var(--color-ink-soft)]">Connect more than one Gmail account in Settings to choose a primary mailbox.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <select value={value} onChange={(e) => setValue(e.target.value)} className={`${FINOBIX_SELECT_CLASS} max-w-sm`}>
            <option value="" disabled>
              Choose a mailbox
            </option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.email}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={FINOBIX_SECONDARY_BTN_CLASS}
            disabled={!value || value === primaryQuery.data?.accountId || save.isPending}
            onClick={() => save.mutate(value)}
          >
            {save.isPending ? 'Saving…' : 'Set primary'}
          </button>
        </div>
      )}
    </section>
  );
}

export function SettingsTab() {
  const query = useQuery({ queryKey: itrKeys.settings, queryFn: itrApi.settings });
  return (
    <div className="space-y-6">
      <PrimaryMailbox />
      {query.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : query.isError ? (
        <ErrorBanner message={errorText(query.error, 'Could not load settings.')} onRetry={() => void query.refetch()} />
      ) : query.data ? (
        <SettingsForm key={JSON.stringify(query.data)} settings={query.data} />
      ) : null}
    </div>
  );
}
