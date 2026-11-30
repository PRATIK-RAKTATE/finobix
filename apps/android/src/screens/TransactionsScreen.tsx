import { useEffect, useMemo, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, Alert, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { ApiClient, TransactionQuery } from '../cloud/api';
import { useOnChange } from '../cloud/useLoadable';
import { useTransactionList } from '../cloud/useTransactionList';
import { CloudTransactionRow } from '../components/CloudTransactionRow';
import { CategoryPicker, Chip, StateView, categoryName, useCategories } from '../components/ui';
import { fetchAllTransactions, shareTextFile, transactionsToCsv } from '../export';
import { PERIOD_LABELS, periodRange, type Period } from '../format';
import { colors, radius, shadows } from '../theme';

type Direction = 'all' | 'debit' | 'credit';
const PERIODS: Period[] = ['all', 'thisMonth', 'lastMonth', 'last3Months'];

interface Props {
  client: ApiClient;
  dataVersion: number;
  onRescanSms: () => void;
  onOpen: (id: string) => void;
}

/** Full transaction list (expense statement) with search, filters and CSV export of the current filter. */
export function TransactionsScreen({ client, dataVersion, onRescanSms, onOpen }: Props) {
  const categories = useCategories();
  const [direction, setDirection] = useState<Direction>('all');
  const [period, setPeriod] = useState<Period>('all');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [exporting, setExporting] = useState(false);

  // Search after the user stops typing.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchText.trim()), 400);
    return () => clearTimeout(t);
  }, [searchText]);

  const query = useMemo<Omit<TransactionQuery, 'cursor' | 'limit'>>(
    () => ({
      ...periodRange(period),
      direction: direction === 'all' ? undefined : direction,
      categoryId: categoryId ?? undefined,
      search: search || undefined,
    }),
    [direction, period, categoryId, search],
  );
  const list = useTransactionList(client, query);
  useOnChange(dataVersion, () => void list.refresh());

  const filtered = direction !== 'all' || period !== 'all' || !!categoryId || !!search;

  const exportCsv = async () => {
    setExporting(true);
    try {
      const items = await fetchAllTransactions(client, query);
      if (items.length === 0) {
        Alert.alert('Nothing to export', 'No transactions match the current filters.');
        return;
      }
      const stamp = new Date().toISOString().slice(0, 10);
      await shareTextFile(`finobix-transactions-${period}-${stamp}.csv`, transactionsToCsv(items, categories), 'text/csv');
    } catch (e) {
      Alert.alert("Couldn't export", e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };

  const header = (
    <View style={styles.header}>
      <View style={styles.searchRow}>
        <View style={styles.search}>
          <Ionicons name="search" size={17} color={colors.subtle} />
          <TextInput
            value={searchText}
            onChangeText={setSearchText}
            placeholder="Search payee, note, reference"
            placeholderTextColor={colors.subtle}
            style={styles.searchInput}
            returnKeyType="search"
            autoCorrect={false}
          />
          {searchText ? (
            <Pressable onPress={() => setSearchText('')} hitSlop={8} accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={17} color={colors.muted} />
            </Pressable>
          ) : null}
        </View>
        <Pressable
          onPress={() => void exportCsv()}
          disabled={exporting}
          style={({ pressed }) => [styles.exportBtn, pressed && { opacity: 0.85 }]}
          accessibilityRole="button"
          accessibilityLabel="Export as CSV"
        >
          {exporting ? <ActivityIndicator color="#FFFFFF" size="small" /> : <Ionicons name="download-outline" size={19} color="#FFFFFF" />}
        </Pressable>
      </View>
      <View style={styles.chips}>
        {(['all', 'debit', 'credit'] as const).map((f) => (
          <Chip key={f} label={f === 'all' ? 'All' : f === 'debit' ? 'Spent' : 'Received'} active={direction === f} onPress={() => setDirection(f)} />
        ))}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsScroll}>
        <Chip
          label={categoryId ? `${categoryName(categories, categoryId)} ✕` : 'Category ▾'}
          active={!!categoryId}
          onPress={() => (categoryId ? setCategoryId(null) : setPickerOpen(true))}
        />
        {PERIODS.map((p) => (
          <Chip key={p} label={PERIOD_LABELS[p]} active={period === p} onPress={() => setPeriod(p)} />
        ))}
      </ScrollView>
      {list.error && list.items.length > 0 && <Text style={styles.error}>{list.error}</Text>}
    </View>
  );

  return (
    <View style={styles.flex}>
      <FlatList
        data={list.items}
        keyExtractor={(t) => t.id}
        ListHeaderComponent={header}
        stickyHeaderIndices={[0]}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={list.refreshing}
            onRefresh={() => {
              onRescanSms();
              void list.refresh();
            }}
            colors={[colors.primary]}
            tintColor={colors.primary}
          />
        }
        onEndReached={list.loadMore}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={
          <StateView
            loading={list.loading}
            error={list.error}
            onRetry={() => void list.refresh()}
            empty={filtered ? 'No transactions match these filters.' : 'No transactions yet. Tap + to add one, or wait for your bank SMS to upload.'}
          />
        }
        ListFooterComponent={
          list.loadingMore ? (
            <ActivityIndicator color={colors.primary} style={{ marginVertical: 16 }} />
          ) : list.items.length > 0 && !list.hasMore ? (
            <Text style={styles.footer}>{list.items.length} transactions</Text>
          ) : undefined
        }
        renderItem={({ item }) => <CloudTransactionRow tx={item} onPress={() => onOpen(item.id)} />}
      />
      <CategoryPicker
        visible={pickerOpen}
        value={categoryId}
        allowAll
        onClose={() => setPickerOpen(false)}
        onSelect={(id) => {
          setCategoryId(id);
          setPickerOpen(false);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingBottom: 24 },
  header: { backgroundColor: colors.bg, paddingTop: 8, paddingBottom: 4, borderBottomWidth: 1, borderBottomColor: colors.border },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 16, marginBottom: 10 },
  search: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.card,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    paddingHorizontal: 12,
    height: 44,
    ...shadows.subtle,
  },
  searchInput: { flex: 1, fontSize: 15, color: colors.text, paddingVertical: 0 },
  exportBtn: {
    width: 44,
    height: 44,
    borderRadius: radius.sm,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadows.control,
  },
  chips: { flexDirection: 'row', gap: 8, marginHorizontal: 16, marginBottom: 8 },
  chipsScroll: { gap: 8, paddingHorizontal: 16, paddingBottom: 8 },
  error: { color: colors.debit, marginHorizontal: 16, marginBottom: 8 },
  footer: { textAlign: 'center', color: colors.muted, fontSize: 12, marginTop: 20 },
});
