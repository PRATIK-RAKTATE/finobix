import { useCallback, useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { institutionName } from '@finobix/constants';
import type { ApiClient, ApiTransaction, TransactionPatch } from '../cloud/api';
import { SOURCE_LABELS, txTitle } from '../components/CloudTransactionRow';
import { Button, Card, CategoryPicker, Chip, FieldLabel, StateView, categoryName, ui, useCategories } from '../components/ui';
import { formatDateTime, formatINR, fromDateInput, maskAccount, toDateInput } from '../format';
import { paiseToRupeeInput, parseRupeesToPaise } from '../money';
import { colors, radius } from '../theme';

interface Props {
  client: ApiClient;
  id: string;
  /** Called after any successful change so other screens reload. */
  onChanged: (tx: ApiTransaction) => void;
  onDeleted: () => void;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The server allows amount/date/direction edits only for manual entries and AI-read ones awaiting review. */
export function canEditCore(tx: ApiTransaction): boolean {
  return tx.source === 'manual' || tx.status === 'needs_review';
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
    amount: paiseToRupeeInput(tx.amountPaise),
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
    const amountPaise = parseRupeesToPaise(d.amount);
    if (amountPaise === null) return { patch, error: 'Enter a valid amount, e.g. 249.50' };
    if (amountPaise !== tx.amountPaise) patch.amountPaise = amountPaise;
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
          <Text style={styles.heroTitle} numberOfLines={2}>
            {txTitle(tx)}
          </Text>
          <Text style={[styles.heroAmount, { color: isDebit ? '#FDA29B' : '#75E0A7' }]}>
            {isDebit ? '−' : '+'}
            {formatINR(tx.amountPaise)}
          </Text>
          <Text style={styles.heroMeta}>{formatDateTime(tx.occurredAt)}</Text>
          {tx.status === 'needs_review' && (
            <Text style={styles.reviewTag}>Read by AI from your {tx.source === 'image' ? 'receipt' : 'text'}. Check the details and confirm.</Text>
          )}
        </View>

        <Card>
          <Pressable onPress={() => setPickerOpen(true)} style={styles.detailRow} accessibilityRole="button" disabled={!!saving}>
            <Text style={styles.detailLabel}>Category</Text>
            <Text style={[styles.detailValue, { color: colors.primary }]}>
              {saving === 'category' ? 'Saving…' : `${categoryName(categories, tx.categoryId)} ▾`}
            </Text>
          </Pressable>
          <Detail label="Source" value={SOURCE_LABELS[tx.source]} />
          {account ? <Detail label="Account" value={account} /> : null}
          {tx.channel !== 'other' ? <Detail label="Paid via" value={tx.channel.toUpperCase()} /> : null}
          {tx.reference ? <Detail label="Reference" value={tx.reference} /> : null}
          {tx.balancePaise !== null ? <Detail label="Balance after" value={formatINR(tx.balancePaise)} /> : null}
          <Detail label="Status" value={tx.status === 'needs_review' ? 'Needs review' : 'Confirmed'} last />
        </Card>

        <Text style={styles.section}>Edit</Text>
        <Card>
          {editCore && (
            <>
              <FieldLabel>Amount (₹)</FieldLabel>
              <TextInput
                style={ui.input}
                value={draft.amount}
                onChangeText={(amount) => set({ amount })}
                keyboardType="decimal-pad"
                placeholder="0.00"
                placeholderTextColor={colors.muted}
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
                placeholderTextColor={colors.muted}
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
            placeholderTextColor={colors.muted}
            maxLength={120}
          />
          <FieldLabel>Note</FieldLabel>
          <TextInput
            style={[ui.input, styles.multiline]}
            value={draft.note}
            onChangeText={(note) => set({ note })}
            placeholder="Add a note"
            placeholderTextColor={colors.muted}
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

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: 16, paddingBottom: 40 },
  hero: { backgroundColor: colors.hero, borderRadius: radius.lg, padding: 20, marginBottom: 12 },
  heroTitle: { color: colors.heroText, fontSize: 18, fontWeight: '600' },
  heroAmount: { fontSize: 32, fontWeight: '800', marginTop: 6, fontVariant: ['tabular-nums'] },
  heroMeta: { color: colors.heroMuted, fontSize: 13, marginTop: 6 },
  reviewTag: { color: '#FEDF89', fontSize: 13, marginTop: 12, lineHeight: 18 },
  section: { fontSize: 13, fontWeight: '700', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.6, marginTop: 20, marginBottom: 8, marginLeft: 4 },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: 12,
  },
  detailLabel: { fontSize: 14, color: colors.muted },
  detailValue: { fontSize: 15, fontWeight: '600', color: colors.text, flexShrink: 1, textAlign: 'right' },
  multiline: { minHeight: 80, textAlignVertical: 'top' },
  actions: { flexDirection: 'row', gap: 10, marginTop: 16 },
});
