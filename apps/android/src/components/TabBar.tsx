import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, radius, shadows } from '../theme';

export type Tab = 'dashboard' | 'insights' | 'transactions';

type IconName = keyof typeof Ionicons.glyphMap;

const TABS: { key: Tab; label: string; icon: IconName; iconActive: IconName }[] = [
  { key: 'dashboard', label: 'Home', icon: 'home-outline', iconActive: 'home' },
  { key: 'insights', label: 'Insights', icon: 'pie-chart-outline', iconActive: 'pie-chart' },
  { key: 'transactions', label: 'Ledger', icon: 'receipt-outline', iconActive: 'receipt' },
];

interface Props {
  active: Tab;
  onChange: (tab: Tab) => void;
  onAdd: () => void;
}

/** Bottom navigation: crisp pill tray with navy active tabs and a + action at the end. */
export function TabBar({ active, onChange, onAdd }: Props) {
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
        accessibilityLabel={t.label}
      >
        <View style={[styles.iconWrap, on && styles.iconWrapActive]}>
          <Ionicons name={on ? t.iconActive : t.icon} size={18} color={on ? '#FFFFFF' : colors.muted} />
        </View>
        <Text style={[styles.label, on && styles.labelActive]} numberOfLines={1}>
          {t.label}
        </Text>
      </Pressable>
    );
  };

  return (
    <View style={[styles.dockWrap, { paddingBottom: Math.max(insets.bottom, 10) }]}>
      <View style={styles.tray}>
        <View style={styles.bar}>
          {TABS.map(item)}
          <View style={styles.centerSlot}>
            <Pressable
              onPress={onAdd}
              style={({ pressed }) => [styles.add, pressed && { transform: [{ scale: 0.94 }] }]}
              accessibilityRole="button"
              accessibilityLabel="Add transaction"
            >
              <Ionicons name="add" size={26} color="#FFFFFF" />
            </Pressable>
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  dockWrap: {
    backgroundColor: colors.bg,
    paddingHorizontal: 14,
    paddingTop: 6,
  },
  tray: {
    backgroundColor: colors.tray,
    borderRadius: radius.lg,
    padding: 5,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 4,
    paddingVertical: 6,
    ...shadows.subtle,
  },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  iconWrap: {
    width: 40,
    height: 30,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconWrapActive: {
    backgroundColor: colors.primary,
  },
  label: { fontSize: 10, color: colors.muted, fontWeight: '600', letterSpacing: 0.3, textTransform: 'uppercase' },
  labelActive: { color: colors.text, fontWeight: '700' },
  centerSlot: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  add: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: colors.tray,
    ...shadows.control,
  },
});
