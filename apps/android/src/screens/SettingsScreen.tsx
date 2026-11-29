import { useEffect } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { useCloud } from '../cloud/useCloud';
import { AccountActions } from '../components/AccountActions';
import { formatWhen } from '../format';
import { colors, radius } from '../theme';

type Cloud = ReturnType<typeof useCloud>;

interface Props {
  cloud: Cloud;
  /** From the last on-phone scan. */
  scannedCount: number;
  transactionCount: number;
  lastScanAt: string | null;
}

const num = (n: number) => n.toLocaleString('en-IN');

function Row({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'bad' }) {
  return (
    <View style={styles.row}>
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

export function SettingsScreen({ cloud, scannedCount, transactionCount, lastScanAt }: Props) {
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
      <Text style={styles.section}>Account</Text>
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
              <Text style={styles.primaryLabel}>Sign in to sync</Text>
            </Pressable>
          </>
        )}
      </View>

      {signedIn && (
        <>
          <Text style={styles.section}>Your data</Text>
          <AccountActions client={cloud.client} onAccountDeleted={() => cloud.signOut()} />
        </>
      )}

      <Text style={styles.section}>Sent to cloud</Text>
      <View style={styles.hero}>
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
            onPress={() => void cloud.sync()}
            disabled={cloud.syncing}
            style={[styles.primary, cloud.syncing && styles.disabled]}
            accessibilityRole="button"
          >
            {cloud.syncing ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryLabel}>Sync now</Text>}
          </Pressable>
        )}
      </View>

      <Text style={styles.section}>On this phone</Text>
      <View style={styles.card}>
        <Row label="Business SMS read" value={num(scannedCount)} hint="Last 180 days" />
        <Row label="Transactions found" value={num(transactionCount)} />
        <Row label="Last scan" value={lastScanAt ? formatWhen(lastScanAt) : '—'} />
        <Row label="Device ID" value={cloud.deviceId} />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 40 },
  section: { fontSize: 13, fontWeight: '700', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.6, marginTop: 16, marginBottom: 8, marginLeft: 4 },
  card: { backgroundColor: colors.card, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 4, borderWidth: 1, borderColor: colors.border },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, gap: 12 },
  rowText: { flex: 1 },
  rowLabel: { fontSize: 15, color: colors.text },
  rowHint: { fontSize: 12, color: colors.muted, marginTop: 2 },
  rowValue: { fontSize: 15, fontWeight: '600', color: colors.text, fontVariant: ['tabular-nums'], maxWidth: '55%', textAlign: 'right' },
  hero: { backgroundColor: colors.hero, borderRadius: radius.lg, padding: 20, marginBottom: 10 },
  heroValue: { color: colors.heroText, fontSize: 40, fontWeight: '800', fontVariant: ['tabular-nums'] },
  heroLabel: { color: colors.heroText, fontSize: 15, marginTop: 2 },
  heroMeta: { color: colors.heroMuted, fontSize: 13, marginTop: 10 },
  note: { color: colors.muted, fontSize: 13, lineHeight: 19, paddingVertical: 10 },
  error: { color: colors.debit, fontSize: 13, lineHeight: 19, paddingVertical: 10 },
  primary: { backgroundColor: colors.primary, borderRadius: radius.md, paddingVertical: 13, alignItems: 'center', marginVertical: 10 },
  primaryLabel: { color: '#fff', fontSize: 15, fontWeight: '600' },
  disabled: { opacity: 0.6 },
  textButton: { paddingVertical: 13, alignItems: 'flex-start' },
  textButtonLabel: { fontSize: 15, fontWeight: '600' },
});
