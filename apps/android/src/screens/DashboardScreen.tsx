import { useCallback, useEffect, useRef } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { institutionName } from '@finobix/constants';
import type { ApiBalance, ApiClient, ApiSummary, Page, ApiTransaction } from '../cloud/api';
import { useLoadable, useOnChange } from '../cloud/useLoadable';
import { CloudTransactionRow } from '../components/CloudTransactionRow';
import { StateView, categoryName, useCategories } from '../components/ui';
import { formatINR, formatWhen, maskAccount, periodRange } from '../format';
import { colors, radius, shadows } from '../theme';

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
  const monthName = new Date().toLocaleString('en-IN', { month: 'long' }).toUpperCase();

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
          tintColor={colors.primary}
        />
      }
    >
      {/* Hero Cash Flow Card matching ui_reference */}
      <View style={styles.hero}>
        <View style={styles.heroTopRow}>
          <View style={styles.heroEyebrowWrap}>
            <Ionicons name="swap-vertical" size={14} color={colors.muted} />
            <Text style={styles.heroLabel}>CASH FLOW · {monthName}</Text>
          </View>
          <Pressable onPress={onInsights} hitSlop={8} style={styles.heroActionPill} accessibilityRole="button">
            <Text style={styles.heroActionText}>INSIGHTS</Text>
            <Ionicons name="arrow-forward" size={12} color={colors.text} />
          </Pressable>
        </View>

        {summary.error && !s ? (
          <Text style={styles.heroError}>Couldn't load the summary: {summary.error}</Text>
        ) : (
          <>
            <Text style={styles.heroCaption}>NET THIS MONTH</Text>
            <Text style={[styles.heroNet, s && net < 0 && { color: colors.debit }]}>
              {s ? `${net < 0 ? '−' : '+'}${formatINR(Math.abs(net))}` : '…'}
            </Text>

            <View style={styles.heroFlowList}>
              <View style={styles.heroFlowRow}>
                <Text style={[styles.heroAmount, { color: colors.credit }]}>
                  <Text style={styles.heroSign}>+ </Text>
                  {s ? formatINR(s.receivedPaise) : '…'}
                </Text>
                <Text style={styles.heroFlowLabel}>INCOMING</Text>
              </View>
              <View style={[styles.heroFlowRow, styles.heroFlowRowLast]}>
                <Text style={styles.heroAmount}>
                  <Text style={styles.heroSign}>− </Text>
                  {s ? formatINR(s.spentPaise) : '…'}
                </Text>
                <Text style={styles.heroFlowLabel}>OUTGOING</Text>
              </View>
            </View>
          </>
        )}
      </View>

      {reviewCount > 0 && (
        <Pressable onPress={onReview} style={({ pressed }) => [styles.reviewBanner, pressed && { opacity: 0.85 }]} accessibilityRole="button">
          <View style={styles.reviewIcon}>
            <Ionicons name="alert-circle" size={18} color={colors.warning} />
          </View>
          <Text style={styles.reviewText}>
            {review.data?.pagination.hasMore ? `${reviewCount}+` : reviewCount} {reviewCount === 1 ? 'transaction needs' : 'transactions need'} review
          </Text>
          <View style={styles.reviewCta}>
            <Text style={styles.reviewCtaText}>REVIEW</Text>
          </View>
        </Pressable>
      )}

      <View style={styles.sectionRow}>
        <Text style={styles.section}>BALANCES</Text>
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
                  <View style={styles.balanceIconWrap}>
                    <Ionicons name={b.accountKind === 'card' ? 'card-outline' : 'business-outline'} size={14} color={colors.text} />
                  </View>
                  <Text style={styles.balanceBank} numberOfLines={1}>
                    {b.institution ? institutionName(b.institution) : 'Account'}
                  </Text>
                </View>
                <Text style={styles.balanceAcct}>
                  {b.accountKind === 'card' ? 'Card ' : 'A/c '}
                  {maskAccount(b.accountLast4) || '—'}
                </Text>
                <Text style={styles.balanceAmount}>{formatINR(b.balancePaise)}</Text>
                <View style={styles.balanceFooter}>
                  <View style={[styles.freshDot, stale && { backgroundColor: colors.warning }]} />
                  <Text style={[styles.balanceWhen, stale && { color: colors.warning }]}>
                    {stale ? 'Old · ' : ''}as of {formatWhen(b.reportedAt)}
                  </Text>
                </View>
              </View>
            );
          })}
        </ScrollView>
      )}

      <View style={styles.sectionRow}>
        <Text style={styles.section}>SPENDING SUMMARY</Text>
        <Pressable onPress={onInsights} hitSlop={8} accessibilityRole="button">
          <Text style={styles.link}>INSIGHTS</Text>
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
                <Text style={styles.catAmount}>−{formatINR(c.spentPaise)}</Text>
              </View>
              <View style={styles.track}>
                <View style={[styles.fill, { width: `${Math.max(3, Math.round((c.spentPaise / maxCat) * 100))}%` }]} />
              </View>
            </View>
          ))
        )}
      </View>

      <View style={styles.sectionRow}>
        <Text style={styles.section}>RECENT TRANSACTIONS</Text>
        <Pressable onPress={onSeeAll} hitSlop={8} accessibilityRole="button">
          <Text style={styles.link}>SEE ALL</Text>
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
  content: { paddingBottom: 28 },
  hero: {
    backgroundColor: colors.card,
    margin: 16,
    marginBottom: 12,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 18,
    ...shadows.card,
  },
  heroTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 },
  heroEyebrowWrap: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  heroLabel: { color: colors.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0.7 },
  heroActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.card,
    ...shadows.subtle,
  },
  heroActionText: { color: colors.text, fontSize: 10, fontWeight: '700', letterSpacing: 0.5 },
  heroCaption: { color: colors.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0.6 },
  heroNet: { color: colors.text, fontSize: 38, fontWeight: '600', fontVariant: ['tabular-nums'], marginTop: 4, marginBottom: 16, letterSpacing: -0.8 },
  heroFlowList: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 12,
    gap: 10,
  },
  heroFlowRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  heroFlowRowLast: { paddingTop: 2 },
  heroSign: { fontSize: 14, color: colors.subtle, fontWeight: '500' },
  heroFlowLabel: { fontSize: 11, fontWeight: '700', color: colors.muted, letterSpacing: 0.6 },
  heroAmount: { color: colors.text, fontSize: 20, fontWeight: '600', fontVariant: ['tabular-nums'] },
  heroError: { color: colors.debit, fontSize: 14 },
  reviewBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 16,
    marginBottom: 8,
    padding: 12,
    borderRadius: radius.md,
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: colors.warningBorder,
  },
  reviewIcon: {
    width: 28,
    height: 28,
    borderRadius: radius.sm,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reviewText: { flex: 1, color: colors.warning, fontSize: 13, fontWeight: '600' },
  reviewCta: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.xs + 2,
    backgroundColor: colors.primary,
  },
  reviewCtaText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700', letterSpacing: 0.5 },
  sectionRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginHorizontal: 16, marginTop: 18, marginBottom: 10 },
  section: { fontSize: 12, fontWeight: '700', color: colors.muted, letterSpacing: 0.7 },
  sectionMeta: { fontSize: 12, color: colors.text, fontWeight: '600', fontVariant: ['tabular-nums'] },
  link: { fontSize: 11, fontWeight: '700', color: colors.text, letterSpacing: 0.6 },
  balances: { paddingHorizontal: 16, gap: 10 },
  balanceCard: {
    width: 192,
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.subtle,
  },
  balanceTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  balanceIconWrap: {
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
  balanceFooter: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  freshDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.creditBright },
  balanceWhen: { fontSize: 11, color: colors.muted },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    marginHorizontal: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 12,
    ...shadows.subtle,
  },
  catRow: { gap: 6 },
  catHead: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  catName: { flex: 1, fontSize: 13, color: colors.text, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.3 },
  catAmount: { fontSize: 13, color: colors.muted, fontWeight: '600', fontVariant: ['tabular-nums'] },
  track: { height: 6, borderRadius: 3, backgroundColor: colors.bg, overflow: 'hidden' },
  fill: { height: 6, borderRadius: 3, backgroundColor: colors.creditBright },
  empty: { color: colors.muted, marginHorizontal: 16, marginVertical: 8, fontSize: 14, lineHeight: 20 },
  emptyInCard: { color: colors.muted, fontSize: 14 },
});
