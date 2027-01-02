import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { api } from './api';
import { getCurrentMonthRange } from './date';

export const queryKeys = {
  summary: (from?: string, to?: string) => ['summary', from ?? '', to ?? ''] as const,
  balances: ['balances'] as const,
  accounts: ['accounts'] as const,
  categoryRules: ['categoryRules'] as const,
  transactions: (filters: Record<string, unknown>) => ['transactions', filters] as const,
  recentTransactions: ['transactions', 'recent'] as const,
  captures: ['captures'] as const,
  capture: (id: string) => ['capture', id] as const,
  emailAccounts: ['email', 'accounts'] as const,
};

export function invalidateFinanceQueries(queryClient: QueryClient): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['summary'] }),
    queryClient.invalidateQueries({ queryKey: queryKeys.balances }),
    queryClient.invalidateQueries({ queryKey: queryKeys.accounts }),
    queryClient.invalidateQueries({ queryKey: ['transactions'] }),
  ]);
}

export const summaryOptions = (range: { from: string; to: string }) =>
  queryOptions({
    queryKey: queryKeys.summary(range.from, range.to),
    queryFn: () => api.getSummary({ from: range.from, to: range.to }),
  });

export const balancesOptions = queryOptions({ queryKey: queryKeys.balances, queryFn: () => api.getBalances() });

export const recentTransactionsOptions = queryOptions({
  queryKey: queryKeys.recentTransactions,
  queryFn: () => api.getTransactions({ limit: 10 }),
});

/** Starts Home's main requests; the page picks up the same ones. */
export function prefetchHome(queryClient: QueryClient): void {
  void queryClient.prefetchQuery(summaryOptions(getCurrentMonthRange()));
  void queryClient.prefetchQuery(balancesOptions);
  void queryClient.prefetchQuery(recentTransactionsOptions);
}
