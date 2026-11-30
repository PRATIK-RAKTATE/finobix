import { useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { ApiClient, ApiSummary } from '../cloud/api';
import { useLoadable, useOnChange } from '../cloud/useLoadable';
import { Chip, StateView, categoryName, useCategories } from '../components/ui';
import { formatINR, PERIOD_LABELS, periodRange, type Period } from '../format';
import { colors, radius, shadows } from '../theme';

interface Props {
  client: ApiClient;
  dataVersion: number;
}

const PERIODS: Period[] = ['thisMonth', 'lastMonth', 'last3Months', 'all'];
const MONTHS = 6;

/** Compact rupees for chart labels: ₹950, ₹12.4k, ₹3.2L. */
function short(paise: number): string {
  const r = paise / 100;
  if (r >= 100_000) return `₹${(r / 100_000).toFixed(1)}L`;
  if (r >= 1_000) return `₹${(r / 1_000).toFixed(1)}k`;
  return `₹${Math.round(r)}`;
}

interface MonthPoint {
  label: string;
  spentPaise: number;
  receivedPaise: number;
}

export function InsightsScreen({ client, dataVersion }: Props) {
  const categories = useCategories();
  const [period, setPeriod] = useState<Period>('thisMonth');

  const [summary, reloadSummary] = useLoadable<ApiSummary>(() => {
    const { from, to } = periodRange(period);
    return client.summary(from, to);
  });
  const [trend, reloadTrend] = useLoadable<MonthPoint[]>(async () => {
    const now = new Date();
    const months = Array.from({ length: MONTHS }, (_, i) => {
      const start = new Date(now.getFullYear(), now.getMonth() - (MONTHS - 1 - i), 1);
      const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
      return { start, end };
    });
    const results = await Promise.all(months.map((m) => client.summary(m.start.toISOString(), m.end.toISOString())));
    return results.map((r, i) => ({
      label: months[i]!.start.toLocaleString('en-IN', { month: 'short' }),
      spentPaise: r.spentPaise,
      receivedPaise: r.receivedPaise,
    }));
  });

  const choose = (p: Period) => setPeriod(p);
  useOnChange(period, () => void reloadSummary());
  useOnChange(dataVersion, () => {
    void reloadSummary();
    void reloadTrend();
  });

  const s = summary.data;
  const cats = s?.byCategory ?? [];
  const totalSpent = s?.spentPaise ?? 0;
  const maxMonth = Math.max(1, ...(trend.data ?? []).flatMap((m) => [m.spentPaise, m.receivedPaise]));

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={false}
          onRefresh={() => {
            void reloadSummary();
            void reloadTrend();
          }}
          colors={[colors.primary]}
          tintColor={colors.primary}
        />
      }
    >
      <Text style={styles.section}>LAST {MONTHS} MONTHS</Text>
      <View style={styles.card}>
        {trend.loading && !trend.data ? (
          <ActivityIndicator color={colors.primary} style={{ marginVertical: 24 }} />
        ) : trend.error && !trend.data ? (
          <StateView error={trend.error} onRetry={() => void reloadTrend()} />
        ) : (
          <>
            <View style={styles.chartWell}>
              <View style={styles.chart}>
                {(trend.data ?? []).map((m) => (
                  <View key={m.label} style={styles.monthCol}>
                    <View style={styles.bars}>
                      <View style={[styles.bar, styles.barSpent, { height: `${Math.max(2, (m.spentPaise / maxMonth) * 100)}%` }]} />
                      <View style={[styles.bar, styles.barReceived, { height: `${Math.max(2, (m.receivedPaise / maxMonth) * 100)}%` }]} />
                    </View>
                    <Text style={styles.monthValue}>{short(m.spentPaise)}</Text>
                    <Text style={styles.monthLabel}>{m.label}</Text>
                  </View>
                ))}
              </View>
            </View>
            <View style={styles.legend}>
              <View style={styles.legendItem}>
                <View style={[styles.dot, styles.barSpent]} />
                <Text style={styles.legendText}>Spent</Text>
              </View>
              <View style={styles.legendItem}>
                <View style={[styles.dot, styles.barReceived]} />
                <Text style={styles.legendText}>Received</Text>
              </View>
            </View>
          </>
        )}
      </View>

      <Text style={styles.section}>SPENDING BY CATEGORY</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {PERIODS.map((p) => (
          <Chip key={p} label={PERIOD_LABELS[p]} active={period === p} onPress={() => choose(p)} />
        ))}
      </ScrollView>
      <View style={styles.card}>
        {summary.loading && !s ? (
          <ActivityIndicator color={colors.primary} style={{ marginVertical: 24 }} />
        ) : summary.error && !s ? (
          <StateView error={summary.error} onRetry={() => void reloadSummary()} />
        ) : (
          <>
            <View style={styles.totals}>
              <View style={styles.totalBox}>
                <View style={[styles.totalIcon, { backgroundColor: colors.debitSoft }]}>
                  <Ionicons name="arrow-up" size={14} color={colors.debit} />
                </View>
                <Text style={styles.totalValue}>{formatINR(s?.spentPaise ?? 0)}</Text>
                <Text style={styles.totalLabel}>SPENT</Text>
              </View>
              <View style={styles.totalBox}>
                <View style={[styles.totalIcon, { backgroundColor: colors.creditSoft }]}>
                  <Ionicons name="arrow-down" size={14} color={colors.credit} />
                </View>
                <Text style={[styles.totalValue, { color: colors.credit }]}>{formatINR(s?.receivedPaise ?? 0)}</Text>
                <Text style={styles.totalLabel}>RECEIVED</Text>
              </View>
              <View style={styles.totalBox}>
                <View style={[styles.totalIcon, { backgroundColor: colors.bg }]}>
                  <Ionicons name="swap-horizontal" size={14} color={colors.text} />
                </View>
                <Text style={styles.totalValue}>{s?.count ?? 0}</Text>
                <Text style={styles.totalLabel}>TXNS</Text>
              </View>
            </View>
            {cats.length === 0 ? (
              <Text style={styles.empty}>No spending in this period.</Text>
            ) : (
              cats.map((c) => {
                const pct = totalSpent > 0 ? Math.round((c.spentPaise / totalSpent) * 100) : 0;
                return (
                  <View key={c.categoryId} style={styles.catRow}>
                    <View style={styles.catHead}>
                      <Text style={styles.catName} numberOfLines={1}>
                        {categoryName(categories, c.categoryId)}
                      </Text>
                      <Text style={styles.catMeta}>
                        {c.count} · {pct}%
                      </Text>
                      <Text style={styles.catAmount}>−{formatINR(c.spentPaise)}</Text>
                    </View>
                    <View style={styles.track}>
                      <View style={[styles.fill, { width: `${Math.max(2, pct)}%` }]} />
                    </View>
                  </View>
                );
              })
            )}
          </>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 32 },
  section: { fontSize: 12, fontWeight: '700', color: colors.muted, letterSpacing: 0.7, marginHorizontal: 16, marginTop: 18, marginBottom: 10 },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    marginHorizontal: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 14,
    ...shadows.subtle,
  },
  chartWell: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 10,
    paddingTop: 14,
    paddingBottom: 10,
  },
  chart: { flexDirection: 'row', height: 166, alignItems: 'flex-end', gap: 6 },
  monthCol: { flex: 1, alignItems: 'center', height: '100%' },
  bars: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', gap: 4, width: '100%', justifyContent: 'center' },
  bar: { width: 11, borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  barSpent: { backgroundColor: colors.primary },
  barReceived: { backgroundColor: colors.creditBright },
  monthValue: { fontSize: 10, color: colors.muted, marginTop: 6, fontVariant: ['tabular-nums'] },
  monthLabel: { fontSize: 11, color: colors.text, fontWeight: '700', marginTop: 2 },
  legend: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 18 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  legendText: { fontSize: 12, color: colors.muted, fontWeight: '600' },
  chips: { gap: 8, paddingHorizontal: 16, paddingBottom: 10 },
  totals: { flexDirection: 'row', gap: 8 },
  totalBox: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    alignItems: 'center',
  },
  totalIcon: {
    width: 26,
    height: 26,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  totalLabel: { fontSize: 10, color: colors.muted, fontWeight: '700', marginTop: 3, letterSpacing: 0.5 },
  totalValue: { fontSize: 14, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'], textAlign: 'center' },
  catRow: { gap: 6 },
  catHead: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  catName: { flex: 1, fontSize: 13, color: colors.text, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.3 },
  catMeta: { fontSize: 12, color: colors.muted },
  catAmount: { fontSize: 13.5, color: colors.text, fontWeight: '600', fontVariant: ['tabular-nums'] },
  track: { height: 6, borderRadius: 3, backgroundColor: colors.bg, overflow: 'hidden' },
  fill: { height: 6, borderRadius: 3, backgroundColor: colors.creditBright },
  empty: { color: colors.muted, fontSize: 14 },
});
