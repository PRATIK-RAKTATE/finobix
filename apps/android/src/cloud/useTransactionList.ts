import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient, ApiTransaction, TransactionQuery } from './api';

const PAGE_SIZE = 30;

export interface TransactionList {
  items: ApiTransaction[];
  /** First page loading (no items yet). */
  loading: boolean;
  /** Pull to refresh in progress. */
  refreshing: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  loadMore: () => void;
  /** Replace or drop one item locally after an edit, without refetching. */
  patchItem: (id: string, tx: ApiTransaction | null) => void;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Cursor-paged GET /v1/transactions. Reloads from the first page when `query` changes. */
export function useTransactionList(client: ApiClient, query: Omit<TransactionQuery, 'cursor' | 'limit'>): TransactionList {
  const [items, setItems] = useState<ApiTransaction[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Ignore responses from a superseded query. */
  const generation = useRef(0);
  const key = JSON.stringify(query);
  const queryRef = useRef(query);
  queryRef.current = query;

  const loadFirst = useCallback(
    async (mode: 'initial' | 'refresh') => {
      const gen = ++generation.current;
      if (mode === 'initial') setLoading(true);
      else setRefreshing(true);
      setError(null);
      try {
        const page = await client.listTransactions({ ...queryRef.current, limit: PAGE_SIZE });
        if (gen !== generation.current) return;
        setItems(page.items);
        setCursor(page.pagination.nextCursor);
        setHasMore(page.pagination.hasMore);
      } catch (e) {
        if (gen !== generation.current) return;
        setError(message(e));
      } finally {
        if (gen === generation.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [client],
  );

  useEffect(() => {
    setItems([]);
    void loadFirst('initial');
  }, [key, loadFirst]);

  const loadMore = useCallback(() => {
    if (!hasMore || !cursor || loadingMore || loading || refreshing) return;
    const gen = generation.current;
    setLoadingMore(true);
    client
      .listTransactions({ ...queryRef.current, limit: PAGE_SIZE, cursor })
      .then((page) => {
        if (gen !== generation.current) return;
        setItems((prev) => {
          const seen = new Set(prev.map((t) => t.id));
          return [...prev, ...page.items.filter((t) => !seen.has(t.id))];
        });
        setCursor(page.pagination.nextCursor);
        setHasMore(page.pagination.hasMore);
      })
      .catch((e) => {
        if (gen === generation.current) setError(message(e));
      })
      .finally(() => {
        if (gen === generation.current) setLoadingMore(false);
      });
  }, [client, cursor, hasMore, loading, loadingMore, refreshing]);

  const refresh = useCallback(() => loadFirst('refresh'), [loadFirst]);

  const patchItem = useCallback((id: string, tx: ApiTransaction | null) => {
    setItems((prev) => (tx ? prev.map((t) => (t.id === id ? tx : t)) : prev.filter((t) => t.id !== id)));
  }, []);

  return { items, loading, refreshing, loadingMore, hasMore, error, refresh, loadMore, patchItem };
}
