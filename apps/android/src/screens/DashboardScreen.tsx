import { useCallback, useEffect, useRef } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { institutionName } from '@finobix/constants';
import type { ApiBalance, ApiClient, ApiSummary, Page, ApiTransaction } from '../cloud/api';
import { useLoadable, useOnChange } from '../cloud/useLoadable';
import { CloudTransactionRow } from '../components/CloudTransactionRow';
import { StateView, categoryName, useCategories } from '../components/ui';
import { formatINR, formatWhen, maskAccount, periodRange } from '../format';
import { colors, radius } from '../theme';

interface Props {
  client: ApiClient;
  dataVersion: number;
  syncing: boolean;
  onRescanSms: () => void;
  onOpen: (id: string) => void;
  onReview: () => void;
  onSeeAll: () => void;
  onInsights: () => void;
  /** Reports the needs-review count so the tab bar can show a badge. */
  onReviewCount: (n: number) => void;
}

const STALE_MS = 7 * 86_400_000;

export function DashboardScreen({ client, dataVersion, syncing, onRescanSms, onOpen, onReview, onSeeAll, onInsights, onReviewCount }: Props) {
  const categories = useCategories();
  const [summary, reloadSummary] = useLoadable<ApiSummary>(() => {
    const { from, to } = periodRange('thisMonth');
    return client.summary(from, to);
  });
  const [balances, reloadBalances] = useLoadable<ApiBalance[]>(() => client.balances());
  const [recent, reloadRecent] = useLoadable<Page<ApiTransaction>>(() => client.listTransactions({ limit: 6 }));
  const [review, reloadReview] = useLoadable<Page<ApiTransaction>>(() => client.listTransactions({ status: 'needs_review', limit: 100 }));

  const reloadAll = useCallback(
    () => Promise.all([reloadSummary(), reloadBalances(), reloadRecent(), reloadReview()]).then(() => undefined),
    [reloadSummary, reloadBalances, reloadRecent, reloadReview],
  );
  useOnChange(dataVersion, () => void reloadAll());
  const wasSyncing = useRef(syncing);
  useEffect(() => {
    if (wasSyncing.current && !syncing) void reloadAll();
    wasSyncing.current = syncing;
  }, [syncing, reloadAll]);

  const reviewCount = review.data?.items.length ?? 0;
  useEffect(() => onReviewCount(reviewCount), [reviewCount, onReviewCount]);

  const s = summary.data;
  const net = s ? s.receivedPaise - s.spentPaise : 0;
  const topCats = s ? s.byCategory.slice(0, 5) : [];
  const maxCat = topCats[0]?.spentPaise ?? 1;
  const totalBalance = balances.data?.reduce((sum, b) => sum + b.balancePaise, 0) ?? 0;
  const monthName = new Date().toLocaleString('en-IN', { month: 'long' });

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={summary.loading && !!summary.data}
          onRefresh={() => {
            onRescanSms();
            void reloadAll();
          }}
          colors={[colors.primary]}
        />
      }
    >
      <View style={styles.hero}>
        <Text style={styles.heroLabel}>{monthName}</Text>
        {summary.error && !s ? (
          <Text style={styles.heroError}>Couldn't load the summary: {summary.error}</Text>
        ) : (
          <>
            <Text style={styles.heroCaption}>Net this month</Text>
            <Text style={[styles.heroNet, s && net < 0 && { color: '#FECDCA' }]}>
              {s ? `${net < 0 ? '−' : '+'}${formatINR(Math.abs(net))}` : '…'}
            </Text>
            <View style={styles.heroRow}>
              <View style={styles.heroCol}>
                <View style={styles.heroTag}>
                  <Ionicons name="arrow-up" size={14} color="#FECDCA" />
                  <Text style={styles.heroCaption}>Spent</Text>
                </View>
                <Text style={styles.heroAmount}>{s ? formatINR(s.spentPaise) : '…'}</Text>
              </View>
              <View style={styles.heroDivider} />
              <View style={styles.heroCol}>
                <View style={styles.heroTag}>
                  <Ionicons name="arrow-down" size={14} color="#A6F4C5" />
                  <Text style={styles.heroCaption}>Received</Text>
                </View>
                <Text style={styles.heroAmount}>{s ? formatINR(s.receivedPaise) : '…'}</Text>
              </View>
            </View>
          </>
        )}
      </View>

      {reviewCount > 0 && (
        <Pressable onPress={onReview} style={styles.reviewBanner} accessibilityRole="button">
          <Ionicons name="alert-circle" size={22} color="#B54708" />
          <Text style={styles.reviewText}>
            {review.data?.pagination.hasMore ? `${reviewCount}+` : reviewCount} {reviewCount === 1 ? 'transaction needs' : 'transactions need'} your review
          </Text>
          <Ionicons name="chevron-forward" size={20} color="#93370D" />
        </Pressable>
      )}

      <View style={styles.sectionRow}>
        <Text style={styles.section}>Balances</Text>
        {balances.data && balances.data.length > 1 && <Text style={styles.sectionMeta}>Total {formatINR(totalBalance)}</Text>}
      </View>
      {balances.loading && !balances.data ? (
        <ActivityIndicator color={colors.primary} style={{ marginVertical: 12 }} />
      ) : balances.error && !balances.data ? (
        <StateView error={`Couldn't load balances: ${balances.error}`} onRetry={() => void reloadBalances()} />
      ) : !balances.data || balances.data.length === 0 ? (
        <Text style={styles.empty}>No balance reported by your bank messages yet.</Text>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.balances}>
          {balances.data.map((b) => {
            const stale = Date.now() - new Date(b.reportedAt).getTime() > STALE_MS;
            return (
              <View key={`${b.institution}:${b.accountLast4}`} style={styles.balanceCard}>
                <View style={styles.balanceTop}>
                  <Ionicons name={b.accountKind === 'card' ? 'card-outline' : 'business-outline'} size={16} color={colors.primary} />
                  <Text style={styles.balanceBank} numberOfLines={1}>
                    {b.institution ? institutionName(b.institution) : 'Account'}
                  </Text>
                </View>
                <Text style={styles.balanceAcct}>
                  {b.accountKind === 'card' ? 'Card ' : 'A/c '}
                  {maskAccount(b.accountLast4) || '—'}
                </Text>
                <Text style={styles.balanceAmount}>{formatINR(b.balancePaise)}</Text>
                <Text style={[styles.balanceWhen, stale && { color: '#B54708' }]}>
                  {stale ? 'Old · ' : ''}as of {formatWhen(b.reportedAt)}
                </Text>
              </View>
            );
          })}
        </ScrollView>
      )}

      <View style={styles.sectionRow}>
        <Text style={styles.section}>Where your money went</Text>
        <Pressable onPress={onInsights} hitSlop={8} accessibilityRole="button">
          <Text style={styles.link}>Insights</Text>
        </Pressable>
      </View>
      <View style={styles.card}>
        {summary.loading && !s ? (
          <ActivityIndicator color={colors.primary} style={{ marginVertical: 12 }} />
        ) : topCats.length === 0 ? (
          <Text style={styles.emptyInCard}>No spending recorded this month yet.</Text>
        ) : (
          topCats.map((c) => (
            <View key={c.categoryId} style={styles.catRow}>
              <View style={styles.catHead}>
                <Text style={styles.catName} numberOfLines={1}>
                  {categoryName(categories, c.categoryId)}
                </Text>
                <Text style={styles.catAmount}>{formatINR(c.spentPaise)}</Text>
              </View>
              <View style={styles.track}>
                <View style={[styles.fill, { width: `${Math.max(3, Math.round((c.spentPaise / maxCat) * 100))}%` }]} />
              </View>
            </View>
          ))
        )}
      </View>

      <View style={styles.sectionRow}>
        <Text style={styles.section}>Recent transactions</Text>
        <Pressable onPress={onSeeAll} hitSlop={8} accessibilityRole="button">
          <Text style={styles.link}>See all</Text>
        </Pressable>
      </View>
      {recent.loading && !recent.data ? (
        <ActivityIndicator color={colors.primary} style={{ marginVertical: 12 }} />
      ) : recent.error && !recent.data ? (
        <StateView error={recent.error} onRetry={() => void reloadRecent()} />
      ) : !recent.data || recent.data.items.length === 0 ? (
        <Text style={styles.empty}>No transactions yet. Tap + to add one, or wait for your bank SMS to upload.</Text>
      ) : (
        recent.data.items.map((t) => <CloudTransactionRow key={t.id} tx={t} onPress={() => onOpen(t.id)} />)
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 32 },
  hero: { backgroundColor: colors.hero, margin: 16, marginBottom: 12, borderRadius: radius.lg, padding: 20 },
  heroLabel: { color: colors.heroMuted, fontSize: 13, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase', marginBottom: 10 },
  heroCaption: { color: colors.heroMuted, fontSize: 13 },
  heroNet: { color: colors.heroText, fontSize: 32, fontWeight: '800', fontVariant: ['tabular-nums'], marginTop: 2, marginBottom: 16 },
  heroRow: { flexDirection: 'row', alignItems: 'center' },
  heroCol: { flex: 1 },
  heroTag: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 4 },
  heroDivider: { width: 1, alignSelf: 'stretch', backgroundColor: '#1F5A58', marginHorizontal: 16 },
  heroAmount: { color: colors.heroText, fontSize: 20, fontWeight: '700', fontVariant: ['tabular-nums'] },
  heroError: { color: '#FECDCA', fontSize: 14 },
  reviewBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 16,
    marginBottom: 8,
    padding: 14,
    borderRadius: radius.md,
    backgroundColor: '#FFFAEB',
    borderWidth: 1,
    borderColor: '#FEDF89',
  },
  reviewText: { flex: 1, color: '#93370D', fontSize: 14, fontWeight: '600' },
  sectionRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginHorizontal: 16, marginTop: 18, marginBottom: 10 },
  section: { fontSize: 17, fontWeight: '700', color: colors.text },
  sectionMeta: { fontSize: 13, color: colors.muted, fontVariant: ['tabular-nums'] },
  link: { fontSize: 14, fontWeight: '700', color: colors.primary },
  balances: { paddingHorizontal: 16, gap: 10 },
  balanceCard: { width: 190, backgroundColor: colors.card, borderRadius: radius.md, padding: 14, borderWidth: 1, borderColor: colors.border },
  balanceTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  balanceBank: { flex: 1, fontSize: 13, fontWeight: '600', color: colors.text },
  balanceAcct: { fontSize: 12, color: colors.muted, marginTop: 4 },
  balanceAmount: { fontSize: 20, fontWeight: '700', color: colors.text, marginTop: 10, fontVariant: ['tabular-nums'] },
  balanceWhen: { fontSize: 11, color: colors.muted, marginTop: 4 },
  card: { backgroundColor: colors.card, borderRadius: radius.md, marginHorizontal: 16, padding: 14, borderWidth: 1, borderColor: colors.border, gap: 12 },
  catRow: { gap: 6 },
  catHead: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  catName: { flex: 1, fontSize: 14, color: colors.text, fontWeight: '500' },
  catAmount: { fontSize: 14, color: colors.text, fontWeight: '600', fontVariant: ['tabular-nums'] },
  track: { height: 8, borderRadius: 4, backgroundColor: colors.primarySoft, overflow: 'hidden' },
  fill: { height: 8, borderRadius: 4, backgroundColor: colors.primary },
  empty: { color: colors.muted, marginHorizontal: 16, marginVertical: 8, fontSize: 14, lineHeight: 20 },
  emptyInCard: { color: colors.muted, fontSize: 14 },
});
