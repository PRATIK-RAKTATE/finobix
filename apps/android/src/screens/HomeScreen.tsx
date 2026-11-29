import { useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { AccountBalance, Transaction } from '@finobix/contracts';
import { categoryLabel, institutionName } from '@finobix/constants';
import { summarize } from '@finobix/parsers';
import { formatINR, formatWhen, maskAccount } from '../format';
import { colors, radius } from '../theme';

type Filter = 'all' | 'debit' | 'credit';

interface Props {
  transactions: Transaction[];
  balances: AccountBalance[];
  rawById: Record<string, string>;
  scannedCount: number;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

function startOfMonth(): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
}

export function HomeScreen({ transactions, balances, rawById, scannedCount, loading, error, onRefresh }: Props) {
  const [filter, setFilter] = useState<Filter>('all');
  const [expanded, setExpanded] = useState<string | null>(null);

  const month = useMemo(() => {
    const from = startOfMonth();
    return summarize(transactions.filter((t) => t.occurredAt >= from));
  }, [transactions]);

  const visible = useMemo(
    () => (filter === 'all' ? transactions : transactions.filter((t) => t.direction === filter)),
    [transactions, filter],
  );

  const header = (
    <View>
      <View style={styles.hero}>
        <Text style={styles.heroLabel}>This month</Text>
        <View style={styles.heroRow}>
          <View style={styles.heroCol}>
            <Text style={styles.heroCaption}>Spent</Text>
            <Text style={styles.heroAmount}>{formatINR(month.spentPaise)}</Text>
          </View>
          <View style={styles.heroDivider} />
          <View style={styles.heroCol}>
            <Text style={styles.heroCaption}>Received</Text>
            <Text style={styles.heroAmount}>{formatINR(month.receivedPaise)}</Text>
          </View>
        </View>
      </View>

      <Text style={styles.section}>Balances</Text>
      {balances.length === 0 ? (
        <Text style={styles.empty}>No balance found in your bank SMS yet.</Text>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.balances}>
          {balances.map((b) => (
            <View key={`${b.institution}:${b.accountLast4}`} style={styles.balanceCard}>
              <Text style={styles.balanceBank} numberOfLines={1}>
                {institutionName(b.institution)}
              </Text>
              <Text style={styles.balanceAcct}>
                {b.accountKind === 'card' ? 'Card ' : 'A/c '}
                {maskAccount(b.accountLast4) || '—'}
              </Text>
              <Text style={styles.balanceAmount}>{formatINR(b.balancePaise)}</Text>
              <Text style={styles.balanceWhen}>as of {formatWhen(b.reportedAt)}</Text>
            </View>
          ))}
        </ScrollView>
      )}

      <View style={styles.listHeader}>
        <Text style={styles.section}>Transactions</Text>
        <View style={styles.chips}>
          {(['all', 'debit', 'credit'] as const).map((f) => (
            <Pressable
              key={f}
              onPress={() => setFilter(f)}
              style={[styles.chip, filter === f && styles.chipActive]}
              accessibilityRole="button"
              accessibilityState={{ selected: filter === f }}
            >
              <Text style={[styles.chipText, filter === f && styles.chipTextActive]}>
                {f === 'all' ? 'All' : f === 'debit' ? 'Spent' : 'Received'}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
      {error && <Text style={styles.error}>Couldn't read SMS: {error}</Text>}
    </View>
  );

  return (
    <FlatList
      data={visible}
      keyExtractor={(t) => t.id}
      ListHeaderComponent={header}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={onRefresh} colors={[colors.primary]} />}
      ListEmptyComponent={
        loading ? undefined : (
          <Text style={styles.empty}>
            No bank transactions found in the last 180 days ({scannedCount} business SMS checked).
          </Text>
        )
      }
      ListFooterComponent={
        visible.length > 0 ? (
          <Text style={styles.footer}>
            {transactions.length} transactions from {scannedCount} business SMS · last 180 days
          </Text>
        ) : undefined
      }
      renderItem={({ item }) => (
        <TransactionRow
          tx={item}
          raw={rawById[item.id]}
          expanded={expanded === item.id}
          onPress={() => setExpanded(expanded === item.id ? null : item.id)}
        />
      )}
    />
  );
}

function TransactionRow({
  tx,
  raw,
  expanded,
  onPress,
}: {
  tx: Transaction;
  raw: string | undefined;
  expanded: boolean;
  onPress: () => void;
}) {
  const isDebit = tx.direction === 'debit';
  const title = tx.counterparty ?? (isDebit ? 'Payment' : 'Money received');
  return (
    <Pressable onPress={onPress} style={styles.row} accessibilityRole="button">
      <View style={styles.rowMain}>
        <View style={[styles.avatar, { backgroundColor: isDebit ? '#FEF3F2' : '#ECFDF3' }]}>
          <Text style={[styles.avatarText, { color: isDebit ? colors.debit : colors.credit }]}>
            {title.charAt(0).toUpperCase()}
          </Text>
        </View>
        <View style={styles.rowText}>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {title}
          </Text>
          <Text style={styles.rowMeta} numberOfLines={1}>
            {categoryLabel(tx.categoryId)} · {tx.institution} {maskAccount(tx.accountLast4)} · {tx.channel.toUpperCase()}
          </Text>
        </View>
        <View style={styles.rowRight}>
          <Text style={[styles.rowAmount, { color: isDebit ? colors.debit : colors.credit }]}>
            {isDebit ? '−' : '+'}
            {formatINR(tx.amountPaise)}
          </Text>
          <Text style={styles.rowWhen}>{formatWhen(tx.occurredAt)}</Text>
        </View>
      </View>
      {expanded && raw && (
        <View style={styles.raw}>
          <Text style={styles.rawLabel}>Original SMS</Text>
          <Text style={styles.rawText}>{raw}</Text>
          {tx.reference && <Text style={styles.rawLabel}>Ref: {tx.reference}</Text>}
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 32 },
  hero: { backgroundColor: colors.hero, margin: 16, borderRadius: radius.lg, padding: 20 },
  heroLabel: { color: colors.heroMuted, fontSize: 13, fontWeight: '600', letterSpacing: 0.5, marginBottom: 12 },
  heroRow: { flexDirection: 'row', alignItems: 'center' },
  heroCol: { flex: 1 },
  heroDivider: { width: 1, alignSelf: 'stretch', backgroundColor: '#1F5A58', marginHorizontal: 16 },
  heroCaption: { color: colors.heroMuted, fontSize: 13, marginBottom: 4 },
  heroAmount: { color: colors.heroText, fontSize: 24, fontWeight: '700', fontVariant: ['tabular-nums'] },
  section: { fontSize: 17, fontWeight: '700', color: colors.text, marginHorizontal: 16, marginTop: 8, marginBottom: 10 },
  balances: { paddingHorizontal: 16, gap: 10 },
  balanceCard: {
    width: 180,
    backgroundColor: colors.card,
    borderRadius: radius.md,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.border,
  },
  balanceBank: { fontSize: 13, fontWeight: '600', color: colors.text },
  balanceAcct: { fontSize: 12, color: colors.muted, marginTop: 2 },
  balanceAmount: { fontSize: 20, fontWeight: '700', color: colors.text, marginTop: 10, fontVariant: ['tabular-nums'] },
  balanceWhen: { fontSize: 11, color: colors.muted, marginTop: 4 },
  listHeader: { marginTop: 18 },
  chips: { flexDirection: 'row', gap: 8, marginHorizontal: 16, marginBottom: 8 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 13, color: colors.text, fontWeight: '500' },
  chipTextActive: { color: '#fff' },
  row: {
    backgroundColor: colors.card,
    marginHorizontal: 16,
    marginTop: 8,
    borderRadius: radius.md,
    padding: 14,
  },
  rowMain: { flexDirection: 'row', alignItems: 'center' },
  avatar: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  avatarText: { fontSize: 16, fontWeight: '700' },
  rowText: { flex: 1, marginRight: 8 },
  rowTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  rowMeta: { fontSize: 12, color: colors.muted, marginTop: 3 },
  rowRight: { alignItems: 'flex-end' },
  rowAmount: { fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] },
  rowWhen: { fontSize: 11, color: colors.muted, marginTop: 3 },
  raw: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border, gap: 6 },
  rawLabel: { fontSize: 11, fontWeight: '600', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.5 },
  rawText: { fontSize: 13, color: colors.text, lineHeight: 19 },
  empty: { color: colors.muted, marginHorizontal: 16, marginVertical: 12, fontSize: 14, lineHeight: 20 },
  error: { color: colors.debit, marginHorizontal: 16, marginBottom: 8 },
  footer: { textAlign: 'center', color: colors.muted, fontSize: 12, marginTop: 20 },
});
