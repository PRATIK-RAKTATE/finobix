import { useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { ApiClient, ApiSummary } from '../cloud/api';
import { useLoadable, useOnChange } from '../cloud/useLoadable';
import { Chip, StateView, categoryName, useCategories } from '../components/ui';
import { formatINR, PERIOD_LABELS, periodRange, type Period } from '../format';
import { colors, radius } from '../theme';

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
        />
      }
    >
      <Text style={styles.section}>Last {MONTHS} months</Text>
      <View style={styles.card}>
        {trend.loading && !trend.data ? (
          <ActivityIndicator color={colors.primary} style={{ marginVertical: 24 }} />
        ) : trend.error && !trend.data ? (
          <StateView error={trend.error} onRetry={() => void reloadTrend()} />
        ) : (
          <>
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
            <View style={styles.legend}>
              <View style={[styles.dot, styles.barSpent]} />
              <Text style={styles.legendText}>Spent</Text>
              <View style={[styles.dot, styles.barReceived, { marginLeft: 16 }]} />
              <Text style={styles.legendText}>Received</Text>
            </View>
          </>
        )}
      </View>

      <Text style={styles.section}>Spending by category</Text>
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
                <Text style={styles.totalLabel}>Spent</Text>
                <Text style={[styles.totalValue, { color: colors.debit }]}>{formatINR(s?.spentPaise ?? 0)}</Text>
              </View>
              <View style={styles.totalBox}>
                <Text style={styles.totalLabel}>Received</Text>
                <Text style={[styles.totalValue, { color: colors.credit }]}>{formatINR(s?.receivedPaise ?? 0)}</Text>
              </View>
              <View style={styles.totalBox}>
                <Text style={styles.totalLabel}>Transactions</Text>
                <Text style={styles.totalValue}>{s?.count ?? 0}</Text>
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
                      <Text style={styles.catAmount}>{formatINR(c.spentPaise)}</Text>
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
  section: { fontSize: 17, fontWeight: '700', color: colors.text, marginHorizontal: 16, marginTop: 18, marginBottom: 10 },
  card: { backgroundColor: colors.card, borderRadius: radius.md, marginHorizontal: 16, padding: 14, borderWidth: 1, borderColor: colors.border, gap: 12 },
  chart: { flexDirection: 'row', height: 170, alignItems: 'flex-end', gap: 6 },
  monthCol: { flex: 1, alignItems: 'center', height: '100%' },
  bars: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', gap: 3, width: '100%', justifyContent: 'center' },
  bar: { width: 12, borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  barSpent: { backgroundColor: colors.debit },
  barReceived: { backgroundColor: colors.credit },
  monthValue: { fontSize: 10, color: colors.muted, marginTop: 4, fontVariant: ['tabular-nums'] },
  monthLabel: { fontSize: 12, color: colors.text, fontWeight: '600' },
  legend: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5, marginRight: 6 },
  legendText: { fontSize: 12, color: colors.muted },
  chips: { gap: 8, paddingHorizontal: 16, paddingBottom: 10 },
  totals: { flexDirection: 'row', gap: 8 },
  totalBox: { flex: 1, backgroundColor: colors.bg, borderRadius: radius.sm, padding: 10 },
  totalLabel: { fontSize: 12, color: colors.muted },
  totalValue: { fontSize: 15, fontWeight: '700', color: colors.text, marginTop: 2, fontVariant: ['tabular-nums'] },
  catRow: { gap: 6 },
  catHead: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  catName: { flex: 1, fontSize: 14, color: colors.text, fontWeight: '500' },
  catMeta: { fontSize: 12, color: colors.muted },
  catAmount: { fontSize: 14, color: colors.text, fontWeight: '600', fontVariant: ['tabular-nums'] },
  track: { height: 8, borderRadius: 4, backgroundColor: colors.primarySoft, overflow: 'hidden' },
  fill: { height: 8, borderRadius: 4, backgroundColor: colors.primary },
  empty: { color: colors.muted, fontSize: 14 },
});
