import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import type { ApiClient, ApiTransaction } from '../cloud/api';
import { useTransactionList } from '../cloud/useTransactionList';
import { SOURCE_LABELS, txTitle } from '../components/CloudTransactionRow';
import { Button, StateView, categoryName, useCategories } from '../components/ui';
import { formatDateTime, formatINR } from '../format';
import { colors, radius } from '../theme';

interface Props {
  client: ApiClient;
  dataVersion: number;
  onOpen: (id: string) => void;
  onChanged: (tx: ApiTransaction) => void;
}

/** AI-read transactions (from pasted text and receipt images) waiting for the user to confirm. */
export function ReviewScreen({ client, dataVersion, onOpen, onChanged }: Props) {
  const categories = useCategories();
  const query = useMemo(() => ({ status: 'needs_review' as const }), []);
  const list = useTransactionList(client, query);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void list.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion]);

  const confirm = async (tx: ApiTransaction) => {
    setConfirming(tx.id);
    setError(null);
    try {
      const updated = await client.updateTransaction(tx.id, { status: 'confirmed' });
      list.patchItem(tx.id, null);
      onChanged(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setConfirming(null);
    }
  };

  return (
    <FlatList
      data={list.items}
      keyExtractor={(t) => t.id}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={list.refreshing} onRefresh={() => void list.refresh()} colors={[colors.primary]} />}
      onEndReached={list.loadMore}
      onEndReachedThreshold={0.5}
      ListHeaderComponent={
        <View>
          <Text style={styles.intro}>AI read these from your pasted text and receipts. Check each one, edit if needed, then confirm. They count in your totals only after you confirm.</Text>
          {(error || (list.error && list.items.length > 0)) && <Text style={styles.error}>{error ?? list.error}</Text>}
        </View>
      }
      ListEmptyComponent={
        <StateView loading={list.loading} error={list.error} onRetry={() => void list.refresh()} empty="Nothing to review. You're all caught up." />
      }
      ListFooterComponent={list.loadingMore ? <ActivityIndicator color={colors.primary} style={{ marginVertical: 16 }} /> : undefined}
      renderItem={({ item }) => {
        const isDebit = item.direction === 'debit';
        return (
          <View style={styles.card}>
            <View style={styles.top}>
              <View style={styles.flex}>
                <Text style={styles.title} numberOfLines={1}>
                  {txTitle(item)}
                </Text>
                <Text style={styles.meta}>
                  {formatDateTime(item.occurredAt)} · {SOURCE_LABELS[item.source]}
                </Text>
                <Text style={styles.meta}>{categoryName(categories, item.categoryId)}</Text>
              </View>
              <Text style={[styles.amount, { color: isDebit ? colors.debit : colors.credit }]}>
                {isDebit ? '−' : '+'}
                {formatINR(item.amountPaise)}
              </Text>
            </View>
            {item.note ? <Text style={styles.note}>{item.note}</Text> : null}
            <View style={styles.actions}>
              <Button label="Edit" tone="secondary" onPress={() => onOpen(item.id)} disabled={!!confirming} style={styles.flex} />
              <Button label="Confirm" onPress={() => void confirm(item)} busy={confirming === item.id} disabled={!!confirming} style={styles.flex} />
            </View>
          </View>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingBottom: 40 },
  intro: { color: colors.muted, fontSize: 13, lineHeight: 19, marginHorizontal: 16, marginTop: 8, marginBottom: 4 },
  error: { color: colors.debit, marginHorizontal: 16, marginTop: 8 },
  card: { backgroundColor: colors.card, marginHorizontal: 16, marginTop: 10, borderRadius: radius.md, padding: 14, borderWidth: 1, borderColor: colors.border },
  top: { flexDirection: 'row', gap: 12 },
  title: { fontSize: 15, fontWeight: '600', color: colors.text },
  meta: { fontSize: 12, color: colors.muted, marginTop: 3 },
  amount: { fontSize: 17, fontWeight: '700', fontVariant: ['tabular-nums'] },
  note: { fontSize: 13, color: colors.text, marginTop: 8 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 12 },
});
