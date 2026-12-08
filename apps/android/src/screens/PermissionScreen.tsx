import { Ionicons } from '@expo/vector-icons';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import type { PermissionState } from '../useSmsTransactions';
import { colors, radius, shadows } from '../theme';

interface Props {
  permission: PermissionState;
  /** The user can enable financial SMS uploads in Settings. */
  uploads: boolean;
  onAllow: () => void;
}

function points(uploads: boolean) {
  return [
    'Only messages from bank and card senders are read. Personal chats and OTPs are skipped.',
    uploads
      ? 'You can enable background uploads of financial SMS and import two years of history in Settings.'
      : 'Messages are processed on this phone. You can enable financial SMS uploads in Settings after signing in.',
    'You can turn access off any time in Android Settings.',
  ];
}

/**
 * Prominent disclosure shown before the system SMS permission dialog.
 * Google Play requires an in-app explanation like this for SMS access.
 */
export function PermissionScreen({ permission, uploads, onAllow }: Props) {
  if (permission === 'unavailable') {
    return (
      <View style={styles.container}>
        <View style={styles.iconHero}>
          <Ionicons name="chatbox-ellipses-outline" size={26} color={colors.primary} />
        </View>
        <Text style={styles.title}>SMS reading isn't available</Text>
        <Text style={styles.body}>
          This build doesn't include the SMS module. Install the Finobix APK instead of running in Expo Go.
        </Text>
      </View>
    );
  }

  const blocked = permission === 'blocked';
  return (
    <View style={styles.container}>
      <View style={styles.eyebrowPill}>
        <Text style={styles.eyebrow}>STEP 1 OF 1</Text>
      </View>
      <Text style={styles.title}>See your spending from Bank SMS</Text>
      <Text style={styles.body}>
        Finobix reads the transaction alerts your bank already sends you and turns them into balances and categorized expenses.
      </Text>

      <View style={styles.card}>
        {points(uploads).map((p, idx) => (
          <View key={p} style={[styles.point, idx === 2 && { borderBottomWidth: 0, paddingBottom: 0 }]}>
            <View style={styles.badge}>
              <Ionicons name="shield-checkmark-outline" size={16} color={colors.credit} />
            </View>
            <Text style={styles.pointText}>{p}</Text>
          </View>
        ))}
      </View>

      {permission === 'denied' && (
        <View style={styles.warnBox}>
          <Ionicons name="alert-circle" size={18} color={colors.debit} />
          <Text style={styles.warn}>Permission was denied. Finobix can't show anything without SMS access.</Text>
        </View>
      )}

      <Pressable
        style={({ pressed }) => [styles.ctaButton, pressed && styles.buttonPressed]}
        onPress={blocked ? () => void Linking.openSettings() : onAllow}
        accessibilityRole="button"
      >
        <Text style={styles.buttonText}>{blocked ? 'OPEN SETTINGS TO ALLOW SMS' : 'ALLOW SMS ACCESS'}</Text>
        <Ionicons name="arrow-forward" size={17} color="#FFFFFF" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 22, justifyContent: 'center', backgroundColor: colors.bg },
  iconHero: {
    width: 52,
    height: 52,
    borderRadius: radius.pill,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
    ...shadows.subtle,
  },
  eyebrowPill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.sm,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    marginBottom: 14,
    ...shadows.subtle,
  },
  eyebrow: { color: colors.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0.7 },
  title: { fontSize: 28, fontWeight: '700', color: colors.text, marginBottom: 8, lineHeight: 34, letterSpacing: -0.4 },
  body: { fontSize: 14.5, color: colors.muted, lineHeight: 21 },
  card: {
    marginTop: 20,
    marginBottom: 20,
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    gap: 14,
    ...shadows.card,
  },
  point: {
    flexDirection: 'row',
    gap: 12,
    alignItems: 'flex-start',
    paddingBottom: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  badge: {
    width: 30,
    height: 30,
    borderRadius: radius.sm,
    backgroundColor: colors.creditSoft,
    borderWidth: 1,
    borderColor: colors.creditBorder,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  pointText: { flex: 1, fontSize: 14, color: colors.text, lineHeight: 20 },
  warnBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.debitSoft,
    borderWidth: 1,
    borderColor: colors.debitBorder,
    borderRadius: radius.md,
    padding: 12,
    marginBottom: 16,
  },
  warn: { flex: 1, color: colors.debit, fontSize: 13, lineHeight: 19 },
  ctaButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
    paddingVertical: 14,
    paddingHorizontal: 18,
    borderRadius: radius.sm,
    gap: 8,
    ...shadows.control,
  },
  buttonPressed: { opacity: 0.85 },
  buttonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700', letterSpacing: 0.5 },
});
