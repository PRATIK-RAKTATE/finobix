import { useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, Alert, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { ApiError, type ApiClient } from '../cloud/api';
import { fetchAllTransactions, shareTextFile, transactionsToCsv } from '../export';
import { PERIOD_LABELS, periodRange, type Period } from '../format';
import { colors, radius } from '../theme';
import { Button, useCategories } from './ui';

type IconName = keyof typeof Ionicons.glyphMap;

function ActionRow({ icon, label, hint, onPress, busy, danger }: { icon: IconName; label: string; hint?: string; onPress: () => void; busy?: boolean; danger?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={busy} style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]} accessibilityRole="button">
      <Ionicons name={icon} size={22} color={danger ? colors.debit : colors.primary} />
      <View style={styles.rowText}>
        <Text style={[styles.rowLabel, danger && { color: colors.debit }]}>{label}</Text>
        {hint && <Text style={styles.rowHint}>{hint}</Text>}
      </View>
      {busy ? <ActivityIndicator color={colors.primary} /> : <Ionicons name="chevron-forward" size={18} color={colors.muted} />}
    </Pressable>
  );
}

const message = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));
const EXPORT_PERIODS: Period[] = ['thisMonth', 'lastMonth', 'last3Months', 'all'];

/** Export, change password and delete account, for Settings. */
export function AccountActions({ client, onAccountDeleted }: { client: ApiClient; onAccountDeleted: () => Promise<void> }) {
  const categories = useCategories();
  const [busy, setBusy] = useState<'csv' | 'json' | null>(null);
  const [dialog, setDialog] = useState<'password' | 'delete' | null>(null);

  const exportCsv = async (p: Period) => {
    setBusy('csv');
    try {
      const items = await fetchAllTransactions(client, periodRange(p));
      if (items.length === 0) {
        Alert.alert('Nothing to export', `No transactions in “${PERIOD_LABELS[p]}”.`);
        return;
      }
      const stamp = new Date().toISOString().slice(0, 10);
      await shareTextFile(`finobix-${p}-${stamp}.csv`, transactionsToCsv(items, categories), 'text/csv');
    } catch (e) {
      Alert.alert("Couldn't export", message(e));
    } finally {
      setBusy(null);
    }
  };

  const chooseCsvPeriod = () =>
    Alert.alert('Export transactions (CSV)', 'Opens in Excel or Google Sheets. Choose a period:', [
      ...EXPORT_PERIODS.map((p) => ({ text: PERIOD_LABELS[p], onPress: () => void exportCsv(p) })),
      { text: 'Cancel', style: 'cancel' as const },
    ]);

  const exportJson = async () => {
    setBusy('json');
    try {
      const data = await client.exportData();
      const stamp = new Date().toISOString().slice(0, 10);
      await shareTextFile(`finobix-export-${stamp}.json`, JSON.stringify(data, null, 2), 'application/json');
    } catch (e) {
      Alert.alert("Couldn't export", message(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <View style={styles.card}>
        <ActionRow icon="document-text-outline" label="Export transactions (CSV)" hint="For Excel / Google Sheets" onPress={chooseCsvPeriod} busy={busy === 'csv'} />
        <ActionRow icon="cloud-download-outline" label="Download all my data" hint="Full backup as JSON (DPDP data request)" onPress={() => void exportJson()} busy={busy === 'json'} />
        <ActionRow icon="key-outline" label="Change password" onPress={() => setDialog('password')} />
        <ActionRow icon="trash-outline" label="Delete account" hint="Removes all your data from the server" onPress={() => setDialog('delete')} danger />
      </View>
      <PasswordDialog visible={dialog === 'password'} client={client} onClose={() => setDialog(null)} />
      <DeleteDialog visible={dialog === 'delete'} client={client} onClose={() => setDialog(null)} onDeleted={onAccountDeleted} />
    </>
  );
}

function Sheet({ visible, title, onClose, children }: { visible: boolean; title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <Text style={styles.sheetTitle}>{title}</Text>
          {children}
        </View>
      </View>
    </Modal>
  );
}

function PasswordDialog({ visible, client, onClose }: { visible: boolean; client: ApiClient; onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setCurrent('');
    setNext('');
    setError(null);
    onClose();
  };
  const save = async () => {
    if (next.length < 8) return setError('The new password must be at least 8 characters.');
    setSaving(true);
    setError(null);
    try {
      await client.changePassword(current, next);
      close();
      Alert.alert('Password changed', 'Other devices have been signed out.');
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'INVALID_CREDENTIALS' ? 'Your current password is wrong.' : message(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Sheet visible={visible} title="Change password" onClose={close}>
      <TextInput value={current} onChangeText={setCurrent} placeholder="Current password" placeholderTextColor={colors.muted} secureTextEntry style={styles.input} />
      <TextInput value={next} onChangeText={setNext} placeholder="New password (8+ characters)" placeholderTextColor={colors.muted} secureTextEntry style={styles.input} />
      {error && <Text style={styles.error}>{error}</Text>}
      <View style={styles.actions}>
        <Button label="Cancel" tone="secondary" onPress={close} style={styles.flex} />
        <Button label="Save" onPress={() => void save()} busy={saving} disabled={!current || !next} style={styles.flex} />
      </View>
    </Sheet>
  );
}

function DeleteDialog({ visible, client, onClose, onDeleted }: { visible: boolean; client: ApiClient; onClose: () => void; onDeleted: () => Promise<void> }) {
  const [password, setPassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setPassword('');
    setError(null);
    onClose();
  };
  const remove = async () => {
    setDeleting(true);
    setError(null);
    try {
      await client.deleteAccount(password);
      setPassword('');
      onClose();
      await onDeleted();
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'INVALID_CREDENTIALS' ? 'Wrong password.' : message(e));
    } finally {
      setDeleting(false);
    }
  };
  return (
    <Sheet visible={visible} title="Delete account?" onClose={close}>
      <Text style={styles.body}>
        This permanently deletes your account and everything on the server: transactions, uploaded SMS, receipts, balances and connected Gmail. It can't be undone. Download
        your data first if you want a copy.
      </Text>
      <TextInput value={password} onChangeText={setPassword} placeholder="Enter your password to confirm" placeholderTextColor={colors.muted} secureTextEntry style={styles.input} />
      {error && <Text style={styles.error}>{error}</Text>}
      <View style={styles.actions}>
        <Button label="Cancel" tone="secondary" onPress={close} style={styles.flex} />
        <Button label="Delete" tone="danger" onPress={() => void remove()} busy={deleting} disabled={!password} style={styles.flex} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: { backgroundColor: colors.card, borderRadius: radius.md, paddingHorizontal: 14, borderWidth: 1, borderColor: colors.border },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  rowText: { flex: 1 },
  rowLabel: { fontSize: 15, color: colors.text, fontWeight: '500' },
  rowHint: { fontSize: 12, color: colors.muted, marginTop: 2 },
  backdrop: { flex: 1, backgroundColor: 'rgba(16,24,40,0.45)', justifyContent: 'center', padding: 24 },
  sheet: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 20, gap: 12 },
  sheetTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  body: { fontSize: 14, color: colors.muted, lineHeight: 20 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: 14, height: 48, fontSize: 15, color: colors.text },
  error: { color: colors.debit, fontSize: 13 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 4 },
});
