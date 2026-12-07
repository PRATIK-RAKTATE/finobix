import { useEffect } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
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
  const { stats, auth, session } = cloud;
  const signedIn = auth === 'signedIn';

  useEffect(() => {
    void cloud.refreshPending();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

      <Text style={styles.section}>SENT TO CLOUD</Text>
      <View style={styles.hero}>
        <View style={styles.heroPill}>
          <Ionicons name="cloud-done-outline" size={14} color={colors.credit} />
          <Text style={styles.heroPillText}>CLOUD SYNC</Text>
        </View>
        <Text style={styles.heroValue}>{num(stats.sent)}</Text>
        <Text style={styles.heroLabel}>messages accepted by the server</Text>
        <Text style={styles.heroMeta}>
          {stats.lastSyncAt ? `Last sync ${formatWhen(stats.lastSyncAt)}` : signedIn ? 'Not synced yet' : 'Sync is off'}
          {stats.batches > 0 ? ` · ${num(stats.batches)} upload${stats.batches === 1 ? '' : 's'}` : ''}
        </Text>
      </View>

      <View style={styles.card}>
        <Row label="New transactions" value={num(stats.transactions)} hint="Stored on the server from your SMS" />
        <Row label="Already on server" value={num(stats.alreadyReceived)} hint="Sent before; skipped safely" />
        <Row label="Duplicates" value={num(stats.duplicates)} hint="Same spend already recorded from another message" />
        <Row label="Ignored by server" value={num(stats.ignored)} hint="Not a completed transaction" />
        <Row label="Sent for AI reading" value={num(stats.queuedForAi)} hint="Unusual format the rules couldn't read" />
        <Row
          label="Waiting to upload"
          value={cloud.pending === null ? '…' : num(cloud.pending)}
          hint={signedIn ? 'Bank SMS on this phone not sent yet' : 'Will upload after you sign in'}
        />
        {signedIn && <Row label="Manual entries and captures waiting" value={num(cloud.outbox.count)} />}
        {signedIn && cloud.outbox.error && <Text style={styles.error}>{cloud.outbox.error}</Text>}
        <Row label="Kept on phone" value={num(stats.filteredOnDevice)} hint="OTPs and messages without an amount, never sent" />
        {stats.failedAttempts > 0 && (
          <Row label="Failed attempts" value={num(stats.failedAttempts)} hint="Messages in uploads that failed; retried automatically" tone="bad" />
        )}
        {stats.lastBatch && (
          <Text style={styles.note}>
            Last upload {formatWhen(stats.lastBatch.at)}: {num(stats.lastBatch.received)} sent, {num(stats.lastBatch.transactions)} new
            transactions.
          </Text>
        )}
        {stats.lastError && (
          <Text style={styles.error}>
            Last error ({formatWhen(stats.lastError.at)}): {stats.lastError.message}
          </Text>
        )}
        {signedIn && (
          <Pressable
            onPress={() => { void cloud.outbox.flush(true); void cloud.sync(); }}
            disabled={cloud.syncing || cloud.outbox.syncing}
            style={[styles.primary, cloud.syncing && styles.disabled]}
            accessibilityRole="button"
          >
            {cloud.syncing || cloud.outbox.syncing ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryLabel}>SYNC NOW</Text>}
          </Pressable>
        )}
      </View>

      <Text style={styles.section}>ON THIS PHONE</Text>
      <View style={styles.card}>
        <Row label="Business SMS read" value={num(scannedCount)} hint="Last 180 days" />
        <Row label="Transactions found" value={num(transactionCount)} />
        <Row label="Last scan" value={lastScanAt ? formatWhen(lastScanAt) : '—'} />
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
  hero: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 18,
    marginBottom: 10,
    ...shadows.card,
  },
  heroPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.xs + 2,
    backgroundColor: colors.creditSoft,
    borderWidth: 1,
    borderColor: colors.creditBorder,
    marginBottom: 12,
  },
  heroPillText: { color: colors.credit, fontSize: 10, fontWeight: '700', letterSpacing: 0.5 },
  heroValue: { color: colors.text, fontSize: 40, fontWeight: '600', fontVariant: ['tabular-nums'], letterSpacing: -0.8 },
  heroLabel: { color: colors.text, fontSize: 14, fontWeight: '600', marginTop: 2 },
  heroMeta: { color: colors.muted, fontSize: 12.5, marginTop: 10 },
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
