import { useMemo, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { AccountBalance, Transaction } from '@finobix/contracts';
import { categoryLabel, institutionName } from '@finobix/constants';
import { summarize } from '@finobix/parsers';
import { formatINR, formatWhen, maskAccount } from '../format';
import { colors, radius, shadows } from '../theme';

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
        <View style={styles.heroTop}>
          <Text style={styles.heroLabel}>THIS MONTH</Text>
          <View style={styles.heroBadge}>
            <Ionicons name="phone-portrait-outline" size={13} color={colors.muted} />
            <Text style={styles.heroBadgeText}>ON DEVICE</Text>
          </View>
        </View>
        <View style={styles.heroRow}>
          <View style={styles.heroCol}>
            <View style={styles.heroTag}>
              <View style={[styles.tagDot, { backgroundColor: colors.text }]} />
              <Text style={styles.heroCaption}>SPENT</Text>
            </View>
            <Text style={styles.heroAmount}>{formatINR(month.spentPaise)}</Text>
          </View>
          <View style={styles.heroDivider} />
          <View style={styles.heroCol}>
            <View style={styles.heroTag}>
              <View style={[styles.tagDot, { backgroundColor: colors.creditBright }]} />
              <Text style={styles.heroCaption}>RECEIVED</Text>
            </View>
            <Text style={[styles.heroAmount, { color: colors.credit }]}>{formatINR(month.receivedPaise)}</Text>
          </View>
        </View>
      </View>

      <Text style={styles.section}>BALANCES</Text>
      {balances.length === 0 ? (
        <Text style={styles.empty}>No balance found in your bank SMS yet.</Text>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.balances}>
          {balances.map((b) => (
            <View key={`${b.institution}:${b.accountLast4}`} style={styles.balanceCard}>
              <View style={styles.balanceTop}>
                <View style={styles.balanceIcon}>
                  <Ionicons name={b.accountKind === 'card' ? 'card-outline' : 'business-outline'} size={14} color={colors.text} />
                </View>
                <Text style={styles.balanceBank} numberOfLines={1}>
                  {institutionName(b.institution)}
                </Text>
              </View>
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
        <Text style={styles.section}>TRANSACTIONS</Text>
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
      refreshControl={<RefreshControl refreshing={loading} onRefresh={onRefresh} colors={[colors.primary]} tintColor={colors.primary} />}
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
    <Pressable onPress={onPress} style={({ pressed }) => [styles.row, pressed && { opacity: 0.85 }]} accessibilityRole="button">
      <View style={styles.rowTop}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.rowWhen}>{formatWhen(tx.occurredAt)}</Text>
      </View>

      <View style={styles.rowBottom}>
        <Text style={[styles.rowAmount, { color: isDebit ? colors.text : colors.credit }]}>
          <Text style={styles.sign}>{isDebit ? '− ' : '+ '}</Text>
          {formatINR(tx.amountPaise)}
        </Text>
        <View style={styles.catPill}>
          <Text style={styles.catText} numberOfLines={1}>
            {categoryLabel(tx.categoryId)}
          </Text>
        </View>
      </View>

      <Text style={styles.rowMeta} numberOfLines={1}>
        {tx.institution} {maskAccount(tx.accountLast4)} · {tx.channel.toUpperCase()}
      </Text>

      {expanded && raw && (
        <View style={styles.raw}>
          <Text style={styles.rawLabel}>ORIGINAL SMS</Text>
          <Text style={styles.rawText}>{raw}</Text>
          {tx.reference && <Text style={styles.rawLabel}>Ref: {tx.reference}</Text>}
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 32 },
  hero: {
    backgroundColor: colors.card,
    margin: 16,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 18,
    ...shadows.card,
  },
  heroTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 },
  heroLabel: { color: colors.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0.7 },
  heroBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.xs + 2,
    backgroundColor: colors.bg,
  },
  heroBadgeText: { color: colors.muted, fontSize: 10, fontWeight: '700', letterSpacing: 0.5 },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
  },
  heroCol: { flex: 1 },
  heroTag: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
  tagDot: { width: 7, height: 7, borderRadius: 4 },
  heroDivider: { width: 1, alignSelf: 'stretch', backgroundColor: colors.border, marginHorizontal: 14 },
  heroCaption: { color: colors.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
  heroAmount: { color: colors.text, fontSize: 22, fontWeight: '600', fontVariant: ['tabular-nums'] },
  section: { fontSize: 12, fontWeight: '700', color: colors.muted, letterSpacing: 0.7, marginHorizontal: 16, marginTop: 10, marginBottom: 10 },
  balances: { paddingHorizontal: 16, gap: 10 },
  balanceCard: {
    width: 188,
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.subtle,
  },
  balanceTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  balanceIcon: {
    width: 26,
    height: 26,
    borderRadius: radius.sm,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  balanceBank: { flex: 1, fontSize: 12, fontWeight: '700', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.4 },
  balanceAcct: { fontSize: 12, color: colors.muted, marginTop: 8 },
  balanceAmount: { fontSize: 22, fontWeight: '600', color: colors.text, marginTop: 4, fontVariant: ['tabular-nums'] },
  balanceWhen: { fontSize: 11, color: colors.muted, marginTop: 4 },
  listHeader: { marginTop: 16 },
  chips: { flexDirection: 'row', gap: 8, marginHorizontal: 16, marginBottom: 8 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: radius.sm,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    ...shadows.subtle,
  },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 12, color: colors.text, fontWeight: '600' },
  chipTextActive: { color: '#FFFFFF', fontWeight: '700' },
  row: {
    backgroundColor: colors.card,
    marginHorizontal: 16,
    marginTop: 8,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 8,
    ...shadows.subtle,
  },
  rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  rowTitle: { flex: 1, fontSize: 15, fontWeight: '500', color: colors.muted },
  rowWhen: { fontSize: 12, color: colors.muted },
  rowBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  rowAmount: { fontSize: 18, fontWeight: '600', fontVariant: ['tabular-nums'] },
  sign: { fontSize: 13, fontWeight: '500', color: colors.subtle },
  catPill: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: radius.xs, backgroundColor: colors.bg },
  catText: { fontSize: 11, fontWeight: '700', color: colors.text, textTransform: 'uppercase', letterSpacing: 0.4 },
  rowMeta: { fontSize: 11.5, color: colors.muted },
  raw: {
    marginTop: 6,
    padding: 12,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 6,
  },
  rawLabel: { fontSize: 10, fontWeight: '700', color: colors.muted, letterSpacing: 0.6 },
  rawText: { fontSize: 13, color: colors.text, lineHeight: 19 },
  empty: { color: colors.muted, marginHorizontal: 16, marginVertical: 12, fontSize: 14, lineHeight: 20 },
  error: { color: colors.debit, marginHorizontal: 16, marginBottom: 8 },
  footer: { textAlign: 'center', color: colors.muted, fontSize: 12, marginTop: 20 },
});
