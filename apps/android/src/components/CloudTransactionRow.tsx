import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ApiTransaction } from '../cloud/api';
import { formatINR, formatWhen, maskAccount } from '../format';
import { colors, radius } from '../theme';
import { categoryName, useCategories } from './ui';

export const SOURCE_LABELS: Record<ApiTransaction['source'], string> = {
  sms: 'SMS',
  email: 'Email',
  csv: 'CSV',
  manual: 'Manual',
  text: 'Pasted text',
  image: 'Receipt',
};

export function txTitle(tx: ApiTransaction): string {
  return tx.counterparty ?? (tx.direction === 'debit' ? 'Payment' : 'Money received');
}

export function CloudTransactionRow({ tx, onPress }: { tx: ApiTransaction; onPress: () => void }) {
  const categories = useCategories();
  const isDebit = tx.direction === 'debit';
  const title = txTitle(tx);
  const account = [tx.institution, maskAccount(tx.accountLast4)].filter(Boolean).join(' ');
  const meta = [categoryName(categories, tx.categoryId), account || SOURCE_LABELS[tx.source]].filter(Boolean).join(' · ');
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.row, pressed && { opacity: 0.85 }]} accessibilityRole="button">
      <View style={[styles.avatar, { backgroundColor: isDebit ? '#FEF3F2' : '#ECFDF3' }]}>
        <Text style={[styles.avatarText, { color: isDebit ? colors.debit : colors.credit }]}>{title.charAt(0).toUpperCase()}</Text>
      </View>
      <View style={styles.rowText}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.rowMeta} numberOfLines={1}>
          {meta}
        </Text>
        {tx.status === 'needs_review' && <Text style={styles.review}>Needs review</Text>}
      </View>
      <View style={styles.rowRight}>
        <Text style={[styles.rowAmount, { color: isDebit ? colors.debit : colors.credit }]}>
          {isDebit ? '−' : '+'}
          {formatINR(tx.amountPaise)}
        </Text>
        <Text style={styles.rowWhen}>{formatWhen(tx.occurredAt)}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    marginHorizontal: 16,
    marginTop: 8,
    borderRadius: radius.md,
    padding: 14,
  },
  avatar: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  avatarText: { fontSize: 16, fontWeight: '700' },
  rowText: { flex: 1, marginRight: 8 },
  rowTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  rowMeta: { fontSize: 12, color: colors.muted, marginTop: 3 },
  review: { fontSize: 11, fontWeight: '700', color: '#B54708', marginTop: 4 },
  rowRight: { alignItems: 'flex-end' },
  rowAmount: { fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] },
  rowWhen: { fontSize: 11, color: colors.muted, marginTop: 3 },
});
