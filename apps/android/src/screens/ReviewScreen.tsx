import { useEffect, useMemo, useRef, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import type { ApiClient, ApiTransaction } from '../cloud/api';
import { useTransactionList } from '../cloud/useTransactionList';
import { SOURCE_LABELS, txTitle } from '../components/CloudTransactionRow';
import { Button, StateView, categoryName, useCategories } from '../components/ui';
import { formatDateTime, formatTxAmount } from '../format';
import { colors, radius, shadows } from '../theme';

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
      refreshControl={<RefreshControl refreshing={list.refreshing} onRefresh={() => void list.refresh()} colors={[colors.primary]} tintColor={colors.primary} />}
      onEndReached={list.loadMore}
      onEndReachedThreshold={0.5}
      ListHeaderComponent={
        <View>
          <View style={styles.introCard}>
            <View style={styles.introIcon}>
              <Ionicons name="sparkles-outline" size={16} color={colors.text} />
            </View>
            <Text style={styles.intro}>AI read these from your pasted text and receipts. Check each one, edit if needed, then confirm. They count in your totals only after you confirm.</Text>
          </View>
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
                <View style={styles.catPill}>
                  <Text style={styles.catPillText}>{categoryName(categories, item.categoryId)}</Text>
                </View>
              </View>
              <Text style={[styles.amount, { color: isDebit ? colors.text : colors.credit }]}>
                <Text style={styles.sign}>{isDebit ? '− ' : '+ '}</Text>
                {formatTxAmount(item)}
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
  introCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    marginHorizontal: 16,
    marginTop: 10,
    marginBottom: 4,
    padding: 12,
    ...shadows.subtle,
  },
  introIcon: {
    width: 28,
    height: 28,
    borderRadius: radius.sm,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  intro: { flex: 1, color: colors.muted, fontSize: 12.5, lineHeight: 18 },
  error: { color: colors.debit, marginHorizontal: 16, marginTop: 8 },
  card: {
    backgroundColor: colors.card,
    marginHorizontal: 16,
    marginTop: 10,
    borderRadius: radius.lg,
    padding: 16,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.subtle,
  },
  top: { flexDirection: 'row', gap: 12 },
  title: { fontSize: 16, fontWeight: '600', color: colors.text },
  meta: { fontSize: 12, color: colors.muted, marginTop: 4 },
  catPill: {
    alignSelf: 'flex-start',
    marginTop: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.xs,
    backgroundColor: colors.bg,
  },
  catPillText: { fontSize: 10.5, fontWeight: '700', color: colors.text, textTransform: 'uppercase', letterSpacing: 0.4 },
  amount: { fontSize: 19, fontWeight: '600', fontVariant: ['tabular-nums'] },
  sign: { fontSize: 14, color: colors.subtle },
  note: {
    fontSize: 13,
    color: colors.text,
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  actions: { flexDirection: 'row', gap: 10, marginTop: 14 },
});
