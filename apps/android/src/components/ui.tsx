import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { CATEGORIES } from '@finobix/constants';
import { getCategories, type ApiCategory } from '../cloud/api';
import { colors, radius } from '../theme';

export function Chip({ label, active, onPress }: { label: string; active?: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.chip, active && styles.chipActive]}
      accessibilityRole="button"
      accessibilityState={{ selected: !!active }}
    >
      <Text style={[styles.chipText, active && styles.chipTextActive]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

export function Button({
  label,
  onPress,
  busy,
  disabled,
  tone = 'primary',
  style,
}: {
  label: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  tone?: 'primary' | 'secondary' | 'danger';
  style?: StyleProp<ViewStyle>;
}) {
  const off = disabled || busy;
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.button,
        tone === 'secondary' && styles.buttonSecondary,
        tone === 'danger' && styles.buttonDanger,
        off && styles.disabled,
        pressed && styles.pressed,
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={tone === 'primary' ? '#fff' : colors.primary} />
      ) : (
        <Text style={[styles.buttonText, tone === 'secondary' && { color: colors.text }, tone === 'danger' && { color: colors.debit }]}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

/** Loading / error (with retry) / empty placeholder for lists. */
export function StateView({
  loading,
  error,
  empty,
  onRetry,
}: {
  loading?: boolean;
  error?: string | null;
  empty?: string;
  onRetry?: () => void;
}) {
  if (loading) {
    return (
      <View style={styles.state}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  if (error) {
    return (
      <View style={styles.state}>
        <Text style={styles.stateError}>{error}</Text>
        {onRetry && (
          <Pressable onPress={onRetry} style={styles.retry} accessibilityRole="button">
            <Text style={styles.retryText}>Try again</Text>
          </Pressable>
        )}
      </View>
    );
  }
  return empty ? (
    <View style={styles.state}>
      <Text style={styles.stateEmpty}>{empty}</Text>
    </View>
  ) : null;
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function FieldLabel({ children }: { children: ReactNode }) {
  return <Text style={styles.label}>{children}</Text>;
}

const FALLBACK_CATEGORIES: ApiCategory[] = CATEGORIES.map((c) => ({ id: c.id, label: c.label }));
let categoryCache: ApiCategory[] | null = null;

/** Categories from GET /v1/categories, falling back to the bundled list when offline. */
export function useCategories(): ApiCategory[] {
  const [list, setList] = useState<ApiCategory[]>(categoryCache ?? FALLBACK_CATEGORIES);
  useEffect(() => {
    if (categoryCache) return;
    let live = true;
    getCategories()
      .then((c) => {
        if (!Array.isArray(c) || c.length === 0) return;
        categoryCache = c;
        if (live) setList(c);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return list;
}

export function categoryName(list: ApiCategory[], id: string): string {
  return list.find((c) => c.id === id)?.label ?? FALLBACK_CATEGORIES.find((c) => c.id === id)?.label ?? 'Uncategorized';
}

/** Bottom-sheet style list of categories. `allowAll` adds an "All categories" row (value null). */
export function CategoryPicker({
  visible,
  value,
  allowAll,
  onSelect,
  onClose,
}: {
  visible: boolean;
  value: string | null;
  allowAll?: boolean;
  onSelect: (id: string | null) => void;
  onClose: () => void;
}) {
  const categories = useCategories();
  const rows: { id: string | null; label: string }[] = allowAll ? [{ id: null, label: 'All categories' }, ...categories] : categories;
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close" />
      <View style={styles.sheet}>
        <Text style={styles.sheetTitle}>Choose category</Text>
        <FlatList
          data={rows}
          keyExtractor={(r) => r.id ?? '__all'}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => onSelect(item.id)}
              style={styles.sheetRow}
              accessibilityRole="button"
              accessibilityState={{ selected: item.id === value }}
            >
              <Text style={[styles.sheetRowText, item.id === value && styles.sheetRowActive]}>{item.label}</Text>
              {item.id === value ? <Text style={styles.sheetRowActive}>✓</Text> : null}
            </Pressable>
          )}
        />
      </View>
    </Modal>
  );
}

export const ui = StyleSheet.create({
  input: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: colors.text,
  },
  error: { color: colors.debit, fontSize: 14, lineHeight: 20, marginVertical: 8 },
  muted: { color: colors.muted, fontSize: 13, lineHeight: 19 },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
});

const styles = StyleSheet.create({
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
  button: { backgroundColor: colors.primary, paddingVertical: 14, paddingHorizontal: 16, borderRadius: radius.md, alignItems: 'center' },
  buttonSecondary: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  buttonDanger: { backgroundColor: colors.card, borderWidth: 1, borderColor: '#FECDCA' },
  buttonText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.85 },
  state: { alignItems: 'center', paddingVertical: 28, paddingHorizontal: 24 },
  stateError: { color: colors.debit, fontSize: 14, textAlign: 'center', lineHeight: 20 },
  stateEmpty: { color: colors.muted, fontSize: 14, textAlign: 'center', lineHeight: 20 },
  retry: { marginTop: 10, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  retryText: { color: colors.primary, fontWeight: '600', fontSize: 14 },
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: 14, borderWidth: 1, borderColor: colors.border },
  label: { fontSize: 12, fontWeight: '700', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 14, marginBottom: 6 },
  backdrop: { flex: 1, backgroundColor: 'rgba(16,24,40,0.4)' },
  sheet: {
    maxHeight: '70%',
    backgroundColor: colors.card,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingTop: 16,
    paddingBottom: 24,
  },
  sheetTitle: { fontSize: 17, fontWeight: '700', color: colors.text, marginHorizontal: 20, marginBottom: 8 },
  sheetRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  sheetRowText: { fontSize: 15, color: colors.text },
  sheetRowActive: { color: colors.primary, fontWeight: '700', fontSize: 15 },
});
