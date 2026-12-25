import { useQuery, useQueryClient } from '@tanstack/react-query';
import { INSTITUTIONS } from '@finobix/constants';
import type { FinanceAccount, FinanceAccountBalanceGap, FinanceAccountGap, FinanceAccountKind, FinanceAccountSuggestion } from '@finobix/contracts';
import { api, ApiClientError, request } from './api';
import { useAuth } from './auth';
import { invalidateFinanceQueries } from './queries';

export type AccountFields = Pick<FinanceAccount, 'institution' | 'kind' | 'last4'> & Partial<Pick<FinanceAccount, 'name' | 'parentAccountId' | 'olderLast4' | 'upiIds'>>;

const base = '/v1/finance-accounts';
const one = (id: string) => `${base}/${encodeURIComponent(id)}`;
const send = (path: string, method: string, body: unknown) => request<FinanceAccount>(path, { method, body: JSON.stringify(body) });

export const accountsApi = {
  list: async () => (await request<FinanceAccount[]>(base)).data,
  suggestions: async () => (await request<FinanceAccountSuggestion[]>(`${base}/suggestions`)).data,
  gaps: async () => (await request<FinanceAccountGap[]>(`${base}/gaps`)).data,
  balanceGaps: async () => (await request<FinanceAccountBalanceGap[]>(`${base}/balance-gaps`)).data,
  create: (fields: AccountFields) => send(base, 'POST', fields),
  update: (id: string, fields: AccountFields) => send(one(id), 'PATCH', fields),
  remove: (id: string) => request<void>(one(id), { method: 'DELETE' }),
  merge: (id: string, fromId: string) => send(`${one(id)}/merge`, 'POST', { fromId }),
  decideMailbox: (id: string, mailboxId: string, decision: 'confirmed' | 'rejected' | null) =>
    send(`${one(id)}/mailboxes/${encodeURIComponent(mailboxId)}`, 'PUT', { decision }),
  /** Write only: the server never returns a password. */
  setPassword: (id: string, password: string | null) => send(`${one(id)}/statement-password`, 'PUT', { password }),
};

export const KIND_LABELS: Record<FinanceAccountKind, string> = { bank: 'Bank account', credit_card: 'Credit card', debit_card: 'Debit card' };
const bankName = (institution: string | null) => INSTITUTIONS.find((i) => i.code === institution)?.name ?? institution ?? 'Unknown bank';

export const accountLabel = (a: { institution: string | null; kind: FinanceAccountKind | null; last4: string; name?: string | null }) =>
  `${a.name ? `${a.name}: ` : ''}${bankName(a.institution)} ${a.kind ? KIND_LABELS[a.kind].toLowerCase() : 'card'} ··${a.last4}`.replace('Bank bank', 'Bank');

/** Everything about the user's accounts shares this key, so one change refreshes all of it. */
const useAccountQuery = <T>(name: string, queryFn: () => Promise<T>, refetchInterval?: number) => {
  const { user } = useAuth();
  return useQuery({ queryKey: ['finance-accounts', user?.id, name], queryFn, refetchInterval });
};
export const useAccounts = () => useAccountQuery('list', accountsApi.list);
export const useAccountSuggestions = (refetchInterval?: number) => useAccountQuery('suggestions', accountsApi.suggestions, refetchInterval);
export const useAccountGaps = () => useAccountQuery('gaps', accountsApi.gaps);
export const useBalanceGaps = () => useAccountQuery('balance-gaps', accountsApi.balanceGaps);

/** Connected Gmail mailboxes; none when this server has no Google sign-in set up. */
export const useMailboxes = () => useQuery({
  queryKey: ['email', 'accounts', 'connected'],
  queryFn: () => api.getEmailAccounts().catch((error: unknown) => {
    if (error instanceof ApiClientError && error.code === 'EMAIL_NOT_CONFIGURED') return [];
    throw error;
  }),
});

/** Saved accounts decide which payments are transfers, so totals change with them. */
export function useRefreshAccounts() {
  const queryClient = useQueryClient();
  return () => Promise.all([queryClient.invalidateQueries({ queryKey: ['finance-accounts'] }), invalidateFinanceQueries(queryClient)]);
}
