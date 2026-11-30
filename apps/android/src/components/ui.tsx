import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { CATEGORIES } from '@finobix/constants';
import { getCategories, type ApiCategory } from '../cloud/api';
import { colors, radius, shadows } from '../theme';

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
        <ActivityIndicator color={tone === 'primary' ? '#fff' : tone === 'danger' ? colors.debit : colors.primary} />
      ) : (
        <Text
          style={[
            styles.buttonText,
            tone === 'secondary' && { color: colors.text },
            tone === 'danger' && { color: colors.debit },
          ]}
        >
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
        <View style={styles.sheetHandle} />
        <Text style={styles.sheetTitle}>Choose category</Text>
        <FlatList
          data={rows}
          keyExtractor={(r) => r.id ?? '__all'}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => onSelect(item.id)}
              style={({ pressed }) => [styles.sheetRow, item.id === value && styles.sheetRowSelected, pressed && { opacity: 0.75 }]}
              accessibilityRole="button"
              accessibilityState={{ selected: item.id === value }}
            >
              <Text style={[styles.sheetRowText, item.id === value && styles.sheetRowActive]}>{item.label}</Text>
              {item.id === value ? (
                <View style={styles.sheetCheck}>
                  <Text style={styles.sheetCheckText}>✓</Text>
                </View>
              ) : null}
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
    borderColor: colors.borderStrong,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 15,
    color: colors.text,
  },
  error: { color: colors.debit, fontSize: 13, lineHeight: 19, marginVertical: 8 },
  muted: { color: colors.muted, fontSize: 13, lineHeight: 19 },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
});

const styles = StyleSheet.create({
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.sm,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    ...shadows.subtle,
  },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary, ...shadows.control },
  chipText: { fontSize: 12, color: colors.text, fontWeight: '600' },
  chipTextActive: { color: '#FFFFFF', fontWeight: '700' },
  button: {
    backgroundColor: colors.primary,
    paddingVertical: 13,
    paddingHorizontal: 18,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadows.control,
  },
  buttonSecondary: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    ...shadows.subtle,
  },
  buttonDanger: {
    backgroundColor: colors.debitSoft,
    borderWidth: 1,
    borderColor: colors.debitBorder,
    elevation: 0,
    shadowOpacity: 0,
  },
  buttonText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.85 },
  state: { alignItems: 'center', paddingVertical: 32, paddingHorizontal: 24 },
  stateError: { color: colors.debit, fontSize: 14, textAlign: 'center', lineHeight: 20 },
  stateEmpty: { color: colors.muted, fontSize: 14, textAlign: 'center', lineHeight: 20 },
  retry: {
    marginTop: 12,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.card,
    ...shadows.subtle,
  },
  retryText: { color: colors.primary, fontWeight: '700', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.5 },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    padding: 16,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.subtle,
  },
  label: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.7,
    marginTop: 14,
    marginBottom: 6,
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(32, 41, 76, 0.35)' },
  sheet: {
    maxHeight: '72%',
    backgroundColor: colors.card,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderTopWidth: 1,
    borderColor: colors.borderStrong,
    paddingTop: 10,
    paddingBottom: 24,
  },
  sheetHandle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.borderStrong,
    alignSelf: 'center',
    marginBottom: 12,
  },
  sheetTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.7,
    marginHorizontal: 20,
    marginBottom: 10,
  },
  sheetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  sheetRowSelected: { backgroundColor: colors.tray },
  sheetRowText: { fontSize: 15, color: colors.text, fontWeight: '500' },
  sheetRowActive: { color: colors.primary, fontWeight: '700', fontSize: 15 },
  sheetCheck: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetCheckText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
});
