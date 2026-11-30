import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ApiTransaction } from '../cloud/api';
import { formatTxAmount, formatWhen, maskAccount } from '../format';
import { colors, radius, shadows } from '../theme';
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
  const sub = [account || SOURCE_LABELS[tx.source], formatWhen(tx.occurredAt)].filter(Boolean).join(' · ');

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { opacity: 0.85 }]}
      accessibilityRole="button"
    >
      <View style={styles.topRow}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.rowWhen}>{sub}</Text>
      </View>

      <View style={styles.bottomRow}>
        <Text style={[styles.rowAmount, { color: isDebit ? colors.text : colors.credit }]}>
          <Text style={styles.sign}>{isDebit ? '− ' : '+ '}</Text>
          {formatTxAmount(tx)}
        </Text>

        <View style={styles.tags}>
          {tx.status === 'needs_review' && (
            <View style={styles.reviewPill}>
              <Text style={styles.review}>REVIEW</Text>
            </View>
          )}
          <View style={styles.catPill}>
            <Text style={styles.catText} numberOfLines={1}>
              {categoryName(categories, tx.categoryId)}
            </Text>
          </View>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    backgroundColor: colors.card,
    marginHorizontal: 16,
    marginTop: 8,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 10,
    ...shadows.subtle,
  },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  rowTitle: { flex: 1, fontSize: 15, fontWeight: '500', color: colors.muted },
  rowWhen: { fontSize: 12, color: colors.muted },
  bottomRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  rowAmount: { fontSize: 18, fontWeight: '600', fontVariant: ['tabular-nums'] },
  sign: { fontSize: 13, fontWeight: '500', color: colors.subtle },
  tags: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  catPill: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radius.xs,
    backgroundColor: colors.bg,
    maxWidth: 140,
  },
  catText: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.text,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  reviewPill: {
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: radius.xs,
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: colors.warningBorder,
  },
  review: { fontSize: 10, fontWeight: '700', color: colors.warning, letterSpacing: 0.4 },
});
