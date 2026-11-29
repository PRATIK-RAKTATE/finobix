import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors } from '../theme';

export type Tab = 'dashboard' | 'review' | 'insights' | 'transactions';

type IconName = keyof typeof Ionicons.glyphMap;

const TABS: { key: Tab; label: string; icon: IconName; iconActive: IconName }[] = [
  { key: 'dashboard', label: 'Dashboard', icon: 'home-outline', iconActive: 'home' },
  { key: 'review', label: 'Review', icon: 'checkmark-done-circle-outline', iconActive: 'checkmark-done-circle' },
  { key: 'insights', label: 'Insights', icon: 'pie-chart-outline', iconActive: 'pie-chart' },
  { key: 'transactions', label: 'Transactions', icon: 'list-outline', iconActive: 'list' },
];

interface Props {
  active: Tab;
  onChange: (tab: Tab) => void;
  onAdd: () => void;
  /** Count shown on the Review tab; 0 hides the badge. */
  reviewCount: number;
}

/** Bottom navigation: two tabs, a raised + in the centre, two tabs. Transactions is rightmost. */
export function TabBar({ active, onChange, onAdd, reviewCount }: Props) {
  const insets = useSafeAreaInsets();
  const item = (t: (typeof TABS)[number]) => {
    const on = active === t.key;
    return (
      <Pressable
        key={t.key}
        onPress={() => onChange(t.key)}
        style={styles.tab}
        accessibilityRole="tab"
        accessibilityState={{ selected: on }}
        accessibilityLabel={t.key === 'review' && reviewCount > 0 ? `${t.label}, ${reviewCount} to review` : t.label}
      >
        <View>
          <Ionicons name={on ? t.iconActive : t.icon} size={24} color={on ? colors.primary : colors.muted} />
          {t.key === 'review' && reviewCount > 0 && (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{reviewCount > 99 ? '99+' : reviewCount}</Text>
            </View>
          )}
        </View>
        <Text style={[styles.label, on && styles.labelActive]} numberOfLines={1}>
          {t.label}
        </Text>
      </Pressable>
    );
  };

  return (
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 8) }]}>
      {item(TABS[0]!)}
      {item(TABS[1]!)}
      <View style={styles.centerSlot}>
        <Pressable
          onPress={onAdd}
          style={({ pressed }) => [styles.add, pressed && { transform: [{ scale: 0.95 }] }]}
          accessibilityRole="button"
          accessibilityLabel="Add transaction"
        >
          <Ionicons name="add" size={34} color="#fff" />
        </Pressable>
      </View>
      {item(TABS[2]!)}
      {item(TABS[3]!)}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    backgroundColor: colors.card,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: 6,
    elevation: 12,
  },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', paddingVertical: 4, gap: 2 },
  label: { fontSize: 11, color: colors.muted, fontWeight: '500' },
  labelActive: { color: colors.primary, fontWeight: '700' },
  centerSlot: { flex: 1, alignItems: 'center' },
  add: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: -28,
    borderWidth: 4,
    borderColor: colors.bg,
    elevation: 6,
  },
  badge: {
    position: 'absolute',
    top: -4,
    right: -12,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    backgroundColor: colors.debit,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: '#fff', fontSize: 10, fontWeight: '700' },
});
