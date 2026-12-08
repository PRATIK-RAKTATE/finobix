import { historyStart } from '../cloud/sms-sync';
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import type { useAppLock } from '../cloud/useAppLock';
import type { useCloud } from '../cloud/useCloud';
import { AccountActions } from '../components/AccountActions';
import { formatWhen } from '../format';
import { colors, radius, shadows } from '../theme';

type Cloud = ReturnType<typeof useCloud>;

interface Props {
  cloud: Cloud;
  lock: ReturnType<typeof useAppLock>;
  /** From the last on-phone scan. */
  scannedCount: number;
  transactionCount: number;
  lastScanAt: string | null;
}

const num = (n: number) => n.toLocaleString('en-IN');

function Row({ label, value, hint, tone, last }: { label: string; value: string; hint?: string; tone?: 'bad'; last?: boolean }) {
  return (
    <View style={[styles.row, last && { borderBottomWidth: 0 }]}>
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        {hint && <Text style={styles.rowHint}>{hint}</Text>}
      </View>
      <Text style={[styles.rowValue, tone === 'bad' && { color: colors.debit }]} selectable>
        {value}
      </Text>
    </View>
  );
}

export function SettingsScreen({ cloud, lock, scannedCount, transactionCount, lastScanAt }: Props) {
  const { auth, session } = cloud;
  const signedIn = auth === 'signedIn';

  const confirmImport = () => {
    const end = Date.now();
    const start = new Date(historyStart(end)).toLocaleString();
    const cutoff = new Date(end).toLocaleString();
    Alert.alert('Import financial SMS?', `Upload financial alerts from recognized banks from ${start} through ${cutoff} and sync new alerts in the background. Finobix checks them for transactions and balances. Personal messages and OTPs stay on your phone.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Enable and import', onPress: () => void cloud.startImport(end).catch(e => Alert.alert('Import unavailable', String(e))) },
    ]);
  };

  const confirmSignOut = () =>
    Alert.alert('Sign out?', 'Uploading stops and the upload counters on this phone are reset. Data already on the server stays there.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void cloud.signOut() },
    ]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.section}>ACCOUNT</Text>
      <View style={styles.card}>
        {signedIn && session ? (
          <>
            <Row label="Signed in as" value={session.email} />
            <Row label="Server" value={cloud.serverUrl} />
            <Pressable onPress={confirmSignOut} style={styles.textButton} accessibilityRole="button">
              <Text style={[styles.textButtonLabel, { color: colors.debit }]}>Sign out</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text style={styles.note}>Not signed in. Nothing has been sent to the cloud from this phone.</Text>
            <Pressable onPress={() => void cloud.showLogin()} style={styles.primary} accessibilityRole="button">
              <Text style={styles.primaryLabel}>SIGN IN TO SYNC</Text>
            </Pressable>
          </>
        )}
      </View>

      {signedIn && (
        <>
          <Text style={styles.section}>YOUR DATA</Text>
          <AccountActions client={cloud.client} onAccountDeleted={() => cloud.signOut()} />
        </>
      )}

      <Text style={styles.section}>SECURITY</Text>
      <View style={styles.card}>
        <View style={styles.row}>
          <View style={styles.rowText}>
            <Text style={styles.rowLabel}>Lock with fingerprint / face</Text>
            {lock.available === false && <Text style={styles.rowHint}>Set up a device screen lock to turn this on.</Text>}
            {lock.error && <Text style={styles.rowHint}>{lock.error}</Text>}
          </View>
          <Switch accessibilityLabel="Lock with fingerprint / face" value={lock.enabled}
            disabled={lock.available !== true || lock.busy} onValueChange={value => void lock.setLock(value)} />
        </View>
      </View>

      {signedIn && <View style={styles.card}>
        <Row label="Financial SMS sync" value={cloud.smsImport?.status ?? 'Off'} />
        {cloud.smsImport && <Row label="Messages uploaded" value={num(cloud.smsImport.uploaded)} />}
        <Pressable accessibilityRole="button" style={styles.primary} disabled={cloud.syncing}
          onPress={cloud.smsImport ? () => void cloud.sync() : confirmImport}>
          <Text style={styles.primaryLabel}>{cloud.smsImport ? 'Sync now' : 'Import last 2 years'}</Text>
        </Pressable>
        {cloud.smsImport && <Pressable accessibilityRole="button" style={styles.textButton}
          onPress={() => void cloud.stopImport().catch(e => Alert.alert('Sync settings', String(e)))}>
          <Text style={styles.textButtonLabel}>Turn off SMS uploads</Text>
        </Pressable>}
        <Row label="Manual entries and captures waiting" value={num(cloud.outbox.count)} />
        {cloud.outbox.error && <Text style={styles.error}>{cloud.outbox.error}</Text>}
        {cloud.outbox.count > 0 && <Pressable style={styles.textButton} onPress={() => void cloud.outbox.flush(true)}>
          <Text style={styles.textButtonLabel}>Retry waiting entries</Text>
        </Pressable>}
      </View>}

      <Text style={styles.section}>ON THIS PHONE</Text>
      <View style={styles.card}>
        {!signedIn && <>
          <Row label="Business SMS read" value={num(scannedCount)} hint="Last 180 days" />
          <Row label="Transactions found" value={num(transactionCount)} />
          <Row label="Last scan" value={lastScanAt ? formatWhen(lastScanAt) : '—'} />
        </>}
        <Row label="Device ID" value={cloud.deviceId} last />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 40 },
  section: { fontSize: 11, fontWeight: '700', color: colors.muted, letterSpacing: 0.7, marginTop: 18, marginBottom: 8, marginLeft: 4 },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    paddingHorizontal: 14,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.subtle,
  },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, gap: 12 },
  rowText: { flex: 1 },
  rowLabel: { fontSize: 15, color: colors.text, fontWeight: '500' },
  rowHint: { fontSize: 12, color: colors.muted, marginTop: 2 },
  rowValue: { fontSize: 14, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'], maxWidth: '55%', textAlign: 'right' },
  note: { color: colors.muted, fontSize: 13, lineHeight: 19, paddingVertical: 10 },
  error: { color: colors.debit, fontSize: 13, lineHeight: 19, paddingVertical: 10 },
  primary: {
    backgroundColor: colors.primary,
    borderRadius: radius.sm,
    paddingVertical: 13,
    alignItems: 'center',
    marginVertical: 10,
    ...shadows.control,
  },
  primaryLabel: { color: '#FFFFFF', fontSize: 12.5, fontWeight: '700', letterSpacing: 0.6 },
  disabled: { opacity: 0.5 },
  textButton: { paddingVertical: 13, alignItems: 'flex-start' },
  textButtonLabel: { fontSize: 14, fontWeight: '700' },
});
