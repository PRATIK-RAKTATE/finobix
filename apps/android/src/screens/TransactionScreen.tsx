import { useCallback, useEffect, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, Alert, Image, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { institutionName } from '@finobix/constants';
import { ApiError, type ApiClient, type ApiTransaction, type TransactionPatch } from '../cloud/api';
import { SOURCE_LABELS, txTitle } from '../components/CloudTransactionRow';
import { Button, Card, CategoryPicker, Chip, FieldLabel, StateView, categoryName, ui, useCategories } from '../components/ui';
import { formatDateTime, formatForeign, formatINR, formatTxAmount, fromDateInput, maskAccount, toDateInput } from '../format';
import { paiseToRupeeInput, parseRupeesToPaise } from '../money';
import { colors, radius, shadows } from '../theme';

interface Props {
  client: ApiClient;
  id: string;
  /** Called after any successful change so other screens reload. */
  onChanged: (tx: ApiTransaction) => void;
  onDeleted: () => void;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The server allows amount/date/direction edits only for manual entries, payments AI read or that are not confirmed, and foreign payments. */
export function canEditCore(tx: ApiTransaction): boolean {
  return tx.source === 'manual' || tx.status === 'needs_review' || tx.confirmedBy === 'auto' || !!tx.foreignAmount;
}

interface Draft {
  counterparty: string;
  note: string;
  amount: string;
  direction: ApiTransaction['direction'];
  date: string;
}

function draftOf(tx: ApiTransaction): Draft {
  return {
    counterparty: tx.counterparty ?? '',
    note: tx.note ?? '',
    amount: tx.foreignAmount && tx.amountPaise === 0 ? '' : paiseToRupeeInput(tx.amountPaise),
    direction: tx.direction,
    date: toDateInput(new Date(tx.occurredAt)),
  };
}

/** Builds a PATCH body from the fields that changed; returns an error message when a field is invalid. */
function diff(tx: ApiTransaction, d: Draft): { patch: TransactionPatch; error?: string } {
  const patch: TransactionPatch = {};
  const counterparty = d.counterparty.trim() || null;
  if (counterparty !== tx.counterparty) patch.counterparty = counterparty;
  const note = d.note.trim() || null;
  if (note !== tx.note) patch.note = note;
  if (canEditCore(tx)) {
    // A foreign payment may stay without a rupee amount.
    if (!(tx.foreignAmount && tx.amountPaise === 0 && d.amount.trim() === '')) {
      const amountPaise = parseRupeesToPaise(d.amount);
      if (amountPaise === null) return { patch, error: 'Enter a valid amount, e.g. 249.50' };
      if (amountPaise !== tx.amountPaise) patch.amountPaise = amountPaise;
    }
    if (d.direction !== tx.direction) patch.direction = d.direction;
    if (d.date !== toDateInput(new Date(tx.occurredAt))) {
      const when = fromDateInput(d.date, new Date(tx.occurredAt));
      if (!when) return { patch, error: 'Enter the date as YYYY-MM-DD (not in the future).' };
      patch.occurredAt = when.toISOString();
    }
  }
  return { patch };
}

export function TransactionScreen({ client, id, onChanged, onDeleted }: Props) {
  const categories = useCategories();
  const [tx, setTx] = useState<ApiTransaction | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState<'save' | 'confirm' | 'category' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const t = await client.getTransaction(id);
      setTx(t);
      setDraft(draftOf(t));
    } catch (e) {
      setLoadError(message(e));
    } finally {
      setLoading(false);
    }
  }, [client, id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!tx || !draft) {
    return <StateView loading={loading} error={loadError ? `Couldn't load this transaction: ${loadError}` : null} onRetry={() => void load()} />;
  }

  const applied = (t: ApiTransaction) => {
    setTx(t);
    setDraft(draftOf(t));
    onChanged(t);
  };

  const run = async (kind: NonNullable<typeof saving>, patch: TransactionPatch) => {
    setSaving(kind);
    setError(null);
    try {
      applied(await client.updateTransaction(tx.id, patch));
    } catch (e) {
      setError(message(e));
    } finally {
      setSaving(null);
    }
  };

  const changes = diff(tx, draft);
  const dirty = Object.keys(changes.patch).length > 0;

  const save = () => {
    if (changes.error) return setError(changes.error);
    if (dirty) void run('save', changes.patch);
  };
  const confirm = () => {
    if (changes.error) return setError(changes.error);
    void run('confirm', { ...changes.patch, status: 'confirmed' });
  };
  const remove = () =>
    Alert.alert('Delete this transaction?', 'It is removed from your account on all devices.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          setSaving('delete');
          setError(null);
          try {
            await client.deleteTransaction(tx.id);
            onDeleted();
          } catch (e) {
            setError(message(e));
            setSaving(null);
          }
        },
      },
    ]);

  const isDebit = tx.direction === 'debit';
  const editCore = canEditCore(tx);
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const account = [tx.institution ? institutionName(tx.institution) : null, maskAccount(tx.accountLast4)].filter(Boolean).join(' ');

  return (
    <KeyboardAvoidingView behavior="height" style={styles.flex}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.hero}>
          <View style={styles.heroTopRow}>
            <Text style={styles.heroEyebrow}>TRANSACTION DETAILS</Text>
            <View style={[styles.statusBadge, tx.status === 'needs_review' ? styles.statusBadgeWarn : styles.statusBadgeOk]}>
              <Text style={[styles.statusBadgeText, { color: tx.status === 'needs_review' ? colors.warning : colors.credit }]}>
                {tx.status === 'needs_review' ? 'NEEDS REVIEW' : 'CONFIRMED'}
              </Text>
            </View>
          </View>
          <Text style={styles.heroTitle} numberOfLines={2}>
            {txTitle(tx)}
          </Text>
          <Text style={[styles.heroAmount, { color: isDebit ? colors.text : colors.credit }]}>
            <Text style={styles.heroSign}>{isDebit ? '− ' : '+ '}</Text>
            {formatTxAmount(tx)}
          </Text>
          <Text style={styles.heroMeta}>{formatDateTime(tx.occurredAt)}</Text>
          {tx.status === 'needs_review' && (
            <View style={styles.reviewBox}>
              <Ionicons name="sparkles-outline" size={15} color={colors.warning} />
              <Text style={styles.reviewTag}>Not counted in your totals yet. Check the details and confirm.</Text>
            </View>
          )}
        </View>

        <Card>
          <Pressable onPress={() => setPickerOpen(true)} style={styles.detailRow} accessibilityRole="button" disabled={!!saving}>
            <Text style={styles.detailLabel}>Category</Text>
            <View style={styles.catChange}>
              <Text style={styles.catChangeText}>
                {saving === 'category' ? 'SAVING…' : categoryName(categories, tx.categoryId)}
              </Text>
              <Ionicons name="chevron-down" size={14} color={colors.text} />
            </View>
          </Pressable>
          {tx.foreignAmount ? <Detail label="Original amount" value={formatForeign(tx.foreignAmount)} /> : null}
          <Detail label="Source" value={SOURCE_LABELS[tx.source] ?? 'Statement'} />
          {account ? <Detail label="Account" value={account} /> : null}
          {tx.channel !== 'other' ? <Detail label="Paid via" value={tx.channel.toUpperCase()} /> : null}
          {tx.reference ? <Detail label="Reference" value={tx.reference} /> : null}
          {tx.balancePaise !== null ? <Detail label="Balance after" value={formatINR(tx.balancePaise)} /> : null}
          {tx.link ? <Detail label="Linked" value={tx.link.kind === 'self_transfer' ? 'Transfer between your accounts' : 'Seems reversed'} /> : null}
          {tx.refundOf ? <Detail label="Linked" value="Refund of a purchase" /> : null}
          {tx.notOnStatement ? <Detail label="Please check" value="Not on your bank statement" /> : null}
          <Detail label="Status" value={tx.status === 'needs_review' ? 'Needs review' : tx.confirmedBy === 'auto' ? 'Added by AI' : tx.confirmedBy ? 'Confirmed automatically' : 'Confirmed'} last />
        </Card>
        {tx.confirmedBy && tx.confirmedBy !== 'auto' ? (
          <Button label="Undo automatic confirmation" tone="secondary" onPress={() => void run('confirm', { status: 'needs_review' })} disabled={!!saving} />
        ) : null}

        <Text style={styles.section}>EDIT</Text>
        <Card>
          {editCore && (
            <>
              <FieldLabel>{tx.foreignAmount ? 'Rupees charged by your bank (₹, optional)' : 'Amount (₹)'}</FieldLabel>
              <TextInput
                style={ui.input}
                value={draft.amount}
                onChangeText={(amount) => set({ amount })}
                keyboardType="decimal-pad"
                placeholder="0.00"
                placeholderTextColor={colors.subtle}
              />
              <FieldLabel>Type</FieldLabel>
              <View style={ui.row}>
                <Chip label="Spent" active={draft.direction === 'debit'} onPress={() => set({ direction: 'debit' })} />
                <Chip label="Received" active={draft.direction === 'credit'} onPress={() => set({ direction: 'credit' })} />
              </View>
              <FieldLabel>Date (YYYY-MM-DD)</FieldLabel>
              <TextInput
                style={ui.input}
                value={draft.date}
                onChangeText={(date) => set({ date })}
                placeholder="2026-11-28"
                placeholderTextColor={colors.subtle}
                keyboardType="numbers-and-punctuation"
              />
            </>
          )}
          <FieldLabel>Merchant / payee</FieldLabel>
          <TextInput
            style={ui.input}
            value={draft.counterparty}
            onChangeText={(counterparty) => set({ counterparty })}
            placeholder="e.g. Swiggy"
            placeholderTextColor={colors.subtle}
            maxLength={120}
          />
          <FieldLabel>Note</FieldLabel>
          <TextInput
            style={[ui.input, styles.multiline]}
            value={draft.note}
            onChangeText={(note) => set({ note })}
            placeholder="Add a note"
            placeholderTextColor={colors.subtle}
            multiline
            maxLength={500}
          />
          {!editCore && <Text style={[ui.muted, { marginTop: 10 }]}>Amount, type and date come from your bank and can't be edited.</Text>}
          {error && <Text style={ui.error}>{error}</Text>}
          <View style={styles.actions}>
            {tx.status === 'needs_review' ? (
              <Button label="Confirm" onPress={confirm} busy={saving === 'confirm'} disabled={!!saving} style={styles.flex} />
            ) : null}
            <Button
              label="Save changes"
              tone={tx.status === 'needs_review' ? 'secondary' : 'primary'}
              onPress={save}
              busy={saving === 'save'}
              disabled={!dirty || !!saving}
              style={styles.flex}
            />
          </View>
        </Card>

        {tx.captureId && <ReceiptImage key={tx.captureId} client={client} id={tx.captureId} />}
        <Button label="Delete transaction" tone="danger" onPress={remove} busy={saving === 'delete'} disabled={!!saving} style={{ marginTop: 20 }} />
      </ScrollView>

      <CategoryPicker
        visible={pickerOpen}
        value={tx.categoryId}
        onClose={() => setPickerOpen(false)}
        onSelect={(categoryId) => {
          setPickerOpen(false);
          if (categoryId && categoryId !== tx.categoryId) void run('category', { categoryId });
        }}
      />
    </KeyboardAvoidingView>
  );
}

function Detail({ label, value, last }: { label: string; value: string; last?: boolean }) {
  return (
    <View style={[styles.detailRow, last && { borderBottomWidth: 0 }]}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValue} selectable>
        {value}
      </Text>
    </View>
  );
}

function ReceiptImage({ client, id }: { client: ApiClient; id: string }) {
  const [uri, setUri] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let active = true;
    void client.getCapture(id).then(async capture => {
      if (capture.kind !== 'image' || !active) return;
      const downloaded = await client.captureImageUri(id);
      if (active) setUri(downloaded);
    }).catch((err: unknown) => {
      if (active && (!(err instanceof ApiError) || err.status !== 401)) setError(true);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [client, id]);

  if (loading) return <ActivityIndicator color={colors.primary} accessibilityLabel="Loading receipt" />;
  if (error) return <Text style={ui.muted}>Image unavailable</Text>;
  if (!uri) return null;
  return (
    <Card>
      <FieldLabel>Receipt image</FieldLabel>
      <Pressable accessibilityRole="button" accessibilityLabel="Open receipt image" onPress={() => setOpen(true)}>
        <Image source={{ uri }} style={styles.receiptThumbnail} resizeMode="contain" onError={() => setError(true)} />
      </Pressable>
      <Modal visible={open} onRequestClose={() => setOpen(false)}>
        <View style={styles.receiptModal}>
          <Button label="Close image" tone="secondary" onPress={() => setOpen(false)} />
          <Image source={{ uri }} style={styles.flex} resizeMode="contain" accessibilityLabel="Receipt image" />
        </View>
      </Modal>
    </Card>
  );
}

const styles = StyleSheet.create({
  receiptThumbnail: { height: 160, width: '100%' },
  receiptModal: { flex: 1, padding: 16, backgroundColor: colors.bg },
  flex: { flex: 1 },
  content: { padding: 16, paddingBottom: 40 },
  hero: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 18,
    marginBottom: 12,
    ...shadows.card,
  },
  heroTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  heroEyebrow: { color: colors.muted, fontSize: 10.5, fontWeight: '700', letterSpacing: 0.7 },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: radius.xs, borderWidth: 1 },
  statusBadgeWarn: { backgroundColor: colors.warningSoft, borderColor: colors.warningBorder },
  statusBadgeOk: { backgroundColor: colors.creditSoft, borderColor: colors.creditBorder },
  statusBadgeText: { fontSize: 10, fontWeight: '700', letterSpacing: 0.4 },
  heroTitle: { color: colors.text, fontSize: 20, fontWeight: '600', letterSpacing: -0.2 },
  heroAmount: { fontSize: 34, fontWeight: '600', marginTop: 6, fontVariant: ['tabular-nums'], letterSpacing: -0.6 },
  heroSign: { fontSize: 20, color: colors.subtle },
  heroMeta: { color: colors.muted, fontSize: 13, marginTop: 6 },
  reviewBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginTop: 14,
    padding: 11,
    borderRadius: radius.sm,
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: colors.warningBorder,
  },
  reviewTag: { flex: 1, color: colors.warning, fontSize: 12.5, lineHeight: 18, fontWeight: '600' },
  section: { fontSize: 11, fontWeight: '700', color: colors.muted, letterSpacing: 0.7, marginTop: 20, marginBottom: 8, marginLeft: 4 },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: 12,
  },
  detailLabel: { fontSize: 13.5, color: colors.muted },
  detailValue: { fontSize: 14.5, fontWeight: '600', color: colors.text, flexShrink: 1, textAlign: 'right' },
  catChange: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.xs + 2,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  catChangeText: { fontSize: 11.5, fontWeight: '700', color: colors.text, textTransform: 'uppercase', letterSpacing: 0.4 },
  multiline: { minHeight: 80, textAlignVertical: 'top' },
  actions: { flexDirection: 'row', gap: 10, marginTop: 16 },
});
