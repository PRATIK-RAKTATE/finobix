import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api } from './api';

export const queryKeys = {
  summary: (from?: string, to?: string) => ['summary', from ?? '', to ?? ''] as const,
  balances: ['balances'] as const,
  accounts: ['accounts'] as const,
  categoryRules: ['categoryRules'] as const,
  transactions: (filters: Record<string, unknown>) => ['transactions', filters] as const,
  recentTransactions: ['transactions', 'recent'] as const,
  needsReview: ['transactions', 'needs_review'] as const,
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

export function useNeedsReviewTransactions() {
  return useQuery({
    queryKey: queryKeys.needsReview,
    queryFn: () => api.getTransactions({ status: 'needs_review', limit: 100 }),
  });
}
