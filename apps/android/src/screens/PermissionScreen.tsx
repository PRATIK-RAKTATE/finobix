import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import type { PermissionState } from '../useSmsTransactions';
import { colors, radius } from '../theme';

interface Props {
  permission: PermissionState;
  /** Signed in, so bank SMS will be uploaded to the user's account. */
  uploads: boolean;
  onAllow: () => void;
}

function points(uploads: boolean) {
  return [
    'Only messages from bank and card senders are read. Personal chats and OTPs are skipped.',
    uploads
      ? 'Bank SMS with an amount are uploaded to your Finobix account. Settings shows exactly how many were sent.'
      : 'Messages are processed on this phone. Nothing is uploaded until you sign in.',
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
      <Text style={styles.eyebrow}>Step 1 of 1</Text>
      <Text style={styles.title}>See your spending from bank SMS</Text>
      <Text style={styles.body}>
        Finobix reads the transaction alerts your bank already sends you and turns them into balances and
        categorized expenses.
      </Text>
      <View style={styles.points}>
        {points(uploads).map((p) => (
          <View key={p} style={styles.point}>
            <View style={styles.dot} />
            <Text style={styles.pointText}>{p}</Text>
          </View>
        ))}
      </View>
      {permission === 'denied' && (
        <Text style={styles.warn}>Permission was denied. Finobix can't show anything without SMS access.</Text>
      )}
      <Pressable
        style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
        onPress={blocked ? () => void Linking.openSettings() : onAllow}
        accessibilityRole="button"
      >
        <Text style={styles.buttonText}>{blocked ? 'Open Settings to allow SMS' : 'Allow SMS access'}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 24, justifyContent: 'center' },
  eyebrow: { color: colors.primary, fontWeight: '600', marginBottom: 8, letterSpacing: 0.5 },
  title: { fontSize: 28, fontWeight: '700', color: colors.text, marginBottom: 12, lineHeight: 34 },
  body: { fontSize: 16, color: colors.muted, lineHeight: 23 },
  points: { marginTop: 24, marginBottom: 24, gap: 14 },
  point: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary, marginTop: 7 },
  pointText: { flex: 1, fontSize: 15, color: colors.text, lineHeight: 21 },
  warn: { color: colors.debit, marginBottom: 16, fontSize: 14 },
  button: {
    backgroundColor: colors.primary,
    paddingVertical: 16,
    borderRadius: radius.md,
    alignItems: 'center',
  },
  buttonPressed: { opacity: 0.85 },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
});
