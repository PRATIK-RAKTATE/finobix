import { Link } from 'react-router';
import type { FinanceAccountGap } from '@finobix/contracts';
import { accountLabel, useAccountGaps, useAccounts, useBalanceGaps } from '../../lib/accounts';
import { formatIstDateTime } from '../../lib/date';
import { formatPaise } from '../../lib/money';
import { FINOBIX_SECONDARY_BTN_CLASS } from '../ui';

const month = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** What is missing for complete results, each with the screen that fixes it. */
export function AccountGaps() {
  const accounts = useAccounts();
  const gaps = useAccountGaps();
  const balances = useBalanceGaps();
  if (!gaps.data?.length && !balances.data?.length) return null;
  const name = (id: string) => { const a = accounts.data?.find((x) => x.id === id); return a ? accountLabel(a) : 'An account'; };

  const describe = (g: FinanceAccountGap): { key: string; text: string; to: string | null; action: string } => {
    switch (g.type) {
      case 'missing_statement': return { key: `${g.financeAccountId}${g.month}`, text: `${name(g.financeAccountId)}: no statement for ${month(g.month)}.`, to: '/statements', action: 'Upload statement' };
      case 'no_mailbox': return { key: `mailbox${g.financeAccountId}`, text: `${name(g.financeAccountId)}: no Gmail is linked.`, to: `/settings#account-${g.financeAccountId}`, action: 'Link Gmail' };
      case 'locked_bills': return { key: 'locked', text: `${g.count} email${g.count === 1 ? ' has' : 's have'} a password-protected PDF. Edit the account it belongs to and save its PDF password.`, to: null, action: '' };
      case 'locked_statement': return { key: g.statementId, text: `${g.filename} is password-protected.`, to: `/statements/${g.statementId}`, action: 'Enter password' };
      case 'mailbox_disconnected': return { key: g.mailboxId, text: `${g.email} is no longer connected.`, to: '/settings#gmail', action: 'Reconnect' };
    }
  };

  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">What is missing</h3>
      <ul className="divide-y divide-[var(--color-border-faded)] rounded-[12px] border border-[var(--color-warning-border)]">
        {(gaps.data ?? []).map(describe).map((g) => (
          <li key={g.key} className="flex flex-wrap items-center gap-3 p-3 text-sm">
            <span className="min-w-0 flex-1 basis-[200px] break-words">{g.text}</span>
            {g.to ? <Link to={g.to} className={FINOBIX_SECONDARY_BTN_CLASS}>{g.action}</Link> : null}
          </li>
        ))}
        {(balances.data ?? []).map((g) => (
          <li key={`${g.financeAccountId}${g.from}`} className="p-3 text-sm">
            {name(g.financeAccountId)}: {formatPaise(Math.abs(g.differencePaise))} {g.differencePaise < 0 ? 'left' : 'came in'} between {formatIstDateTime(g.from)} and {formatIstDateTime(g.to)} without a recorded payment.
          </li>
        ))}
      </ul>
    </div>
  );
}
