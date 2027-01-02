import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { newIdempotencyKey, type ApiCapture, type ApiClient, type ApiTransaction, type ImageFile } from '../cloud/api';
import type { Submission } from '../cloud/outbox';
import { Button, Card, CategoryPicker, Chip, FieldLabel, categoryName, ui, useCategories } from '../components/ui';
import { fromDateInput, toDateInput } from '../format';
import { parseRupeesToPaise } from '../money';
import { ItrDocuments, removeTemporaryFiles } from './ItrDocuments';
import { colors, radius, shadows } from '../theme';

type Tab = 'manual' | 'text' | 'image' | 'documents';
export type InitialCapture = { kind: 'image'; file: ImageFile } | { kind: 'text'; text: string } | { kind: 'documents'; files: ImageFile[] };
type Submit = (item: Submission, key: string) => Promise<ApiCapture | ApiTransaction | null>;

interface Props {
  client: ApiClient;
  initial?: InitialCapture;
  itrEnabled?: boolean;
  submit: Submit;
  onCreated: () => void;
  /** A capture produced a transaction. */
  onOpenTransaction: (id: string) => void;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function AddScreen({ client, initial, itrEnabled, submit, onCreated, onOpenTransaction }: Props) {
  const tabs: [Tab, string][] = [['manual', 'MANUAL'], ['text', 'PASTE TEXT'], ['image', 'RECEIPT']];
  if (itrEnabled) tabs.push(['documents', 'FILES']);
  const [tab, setTab] = useState<Tab>(initial?.kind ?? 'manual');
  const [documentsOpened, setDocumentsOpened] = useState(initial?.kind === 'documents');
  useEffect(() => () => {
    if (initial?.kind === 'image') removeTemporaryFiles([initial.file]);
  }, [initial]);
  return (
    <KeyboardAvoidingView behavior="height" style={styles.flex}>
      <View style={styles.tabWrap}>
        <View style={styles.tabs}>
          {tabs.map(([t, label]) => {
            const on = tab === t;
            return (
              <Pressable
                key={t}
                onPress={() => { if (t === 'documents') setDocumentsOpened(true); setTab(t); }}
                style={[styles.segTab, on && styles.segTabActive]}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
              >
                <Text style={[styles.segTabText, on && styles.segTabTextActive]}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {/* Keep each tab mounted so switching doesn't lose what was typed. */}
        <View style={tab === 'manual' ? undefined : styles.hidden}>
          <ManualForm submitItem={submit} onCreated={onCreated} />
        </View>
        <View style={tab === 'text' ? undefined : styles.hidden}>
          <TextCapture client={client} submitItem={submit} initial={initial?.kind === 'text' ? initial.text : ''} onOpenTransaction={onOpenTransaction} />
        </View>
        <View style={tab === 'image' ? undefined : styles.hidden}>
          <ImageCapture client={client} submitItem={submit} initial={initial?.kind === 'image' ? initial.file : null} onOpenTransaction={onOpenTransaction} />
        </View>
        {itrEnabled && documentsOpened && (
          <View style={tab === 'documents' ? undefined : styles.hidden}>
            <ItrDocuments client={client} initial={initial?.kind === 'documents' ? initial.files : []} />
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

// ── Manual entry ───────────────────────────────────────────────────────────

function ManualForm({ submitItem, onCreated }: { submitItem: Submit; onCreated: () => void }) {
  const categories = useCategories();
  const [queued, setQueued] = useState(false);
  const [key] = useState(newIdempotencyKey);
  const [openedAt] = useState(() => new Date());
  const [amount, setAmount] = useState('');
  const [direction, setDirection] = useState<'debit' | 'credit'>('debit');
  const [date, setDate] = useState(() => toDateInput(new Date()));
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [merchant, setMerchant] = useState('');
  const [note, setNote] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const today = toDateInput(new Date());
  const yesterday = toDateInput(new Date(Date.now() - 86_400_000));

  const submit = async () => {
    setError(null);
    const amountPaise = parseRupeesToPaise(amount);
    if (amountPaise === null) return setError('Enter a valid amount, e.g. 249.50');
    const when = date === toDateInput(openedAt) ? openedAt : fromDateInput(date, new Date(2000, 0, 1, 12, 0, 0));
    if (!when) return setError('Enter the date as YYYY-MM-DD (not in the future).');
    setBusy(true);
    try {
      const tx = await submitItem({ kind: 'manual', body: {
          direction,
          amountPaise,
          occurredAt: when.toISOString(),
          ...(categoryId ? { categoryId } : {}),
          counterparty: merchant.trim() || null,
          note: note.trim() || null,
      } }, key);
      if (tx) onCreated();
      else {
        setQueued(true);
        setBusy(false);
      }
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  };

  if (queued) return <Card><Status text="Saved — will sync when online" /><Button label="Done" onPress={onCreated} /></Card>;

  return (
    <Card>
      <FieldLabel>Amount (₹)</FieldLabel>
      <TextInput
        style={[ui.input, styles.amount]}
        value={amount}
        onChangeText={setAmount}
        keyboardType="decimal-pad"
        placeholder="0.00"
        placeholderTextColor={colors.subtle}
        editable={!busy}
      />
      <FieldLabel>Type</FieldLabel>
      <View style={ui.row}>
        <Chip label="Spent" active={direction === 'debit'} onPress={() => setDirection('debit')} />
        <Chip label="Received" active={direction === 'credit'} onPress={() => setDirection('credit')} />
      </View>
      <FieldLabel>Date</FieldLabel>
      <View style={[ui.row, { marginBottom: 8 }]}>
        <Chip label="Today" active={date === today} onPress={() => setDate(today)} />
        <Chip label="Yesterday" active={date === yesterday} onPress={() => setDate(yesterday)} />
      </View>
      <TextInput
        style={ui.input}
        value={date}
        onChangeText={setDate}
        placeholder="YYYY-MM-DD"
        placeholderTextColor={colors.subtle}
        keyboardType="numbers-and-punctuation"
        editable={!busy}
      />
      <FieldLabel>Category</FieldLabel>
      <Chip
        label={categoryId ? `${categoryName(categories, categoryId)} ▾` : direction === 'credit' ? 'Other Income (default) ▾' : 'Uncategorized (default) ▾'}
        active={!!categoryId}
        onPress={() => setPickerOpen(true)}
      />
      <FieldLabel>Merchant / payee</FieldLabel>
      <TextInput
        style={ui.input}
        value={merchant}
        onChangeText={setMerchant}
        placeholder="e.g. Swiggy"
        placeholderTextColor={colors.subtle}
        maxLength={120}
        editable={!busy}
      />
      <FieldLabel>Note</FieldLabel>
      <TextInput
        style={[ui.input, styles.multiline]}
        value={note}
        onChangeText={setNote}
        placeholder="Optional"
        placeholderTextColor={colors.subtle}
        multiline
        maxLength={500}
        editable={!busy}
      />
      {error && <Text style={ui.error}>{error}</Text>}
      <Button label="Save" onPress={() => void submit()} busy={busy} disabled={!amount.trim()} style={{ marginTop: 16 }} />
      <CategoryPicker
        visible={pickerOpen}
        value={categoryId}
        onClose={() => setPickerOpen(false)}
        onSelect={(id) => {
          setCategoryId(id);
          setPickerOpen(false);
        }}
      />
    </Card>
  );
}

// ── Captures ───────────────────────────────────────────────────────────────

const POLL_MS = 2_000;
/** Stop polling after this long; the result still shows up in the ledger later. */
const POLL_GIVE_UP_MS = 3 * 60_000;

type PollState =
  | { phase: 'idle' }
  | { phase: 'uploading' }
  | { phase: 'queued' }
  | { phase: 'polling'; capture: ApiCapture }
  | { phase: 'finished'; capture: ApiCapture }
  | { phase: 'timeout' }
  | { phase: 'error'; message: string };

/** Submits a capture and polls GET /v1/captures/:id every 2 s until it's no longer pending or processing. */
function useCapture(client: ApiClient, onOpenTransaction: (id: string) => void) {
  const [state, setState] = useState<PollState>({ phase: 'idle' });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);
  const [key, setKey] = useState(newIdempotencyKey);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  const poll = (id: string, startedAt: number) => {
    timer.current = setTimeout(async () => {
      if (!alive.current) return;
      try {
        const capture = await client.getCapture(id);
        if (!alive.current) return;
        if (capture.status === 'pending' || capture.status === 'processing') {
          if (Date.now() - startedAt > POLL_GIVE_UP_MS) return setState({ phase: 'timeout' });
          setState({ phase: 'polling', capture });
          return poll(id, startedAt);
        }
        setState({ phase: 'finished', capture });
        if (capture.status === 'done' && capture.transactionId) onOpenTransaction(capture.transactionId);
      } catch (e) {
        if (alive.current) setState({ phase: 'error', message: message(e) });
      }
    }, POLL_MS);
  };

  const submit = async (create: (key: string) => ReturnType<Submit>) => {
    setState({ phase: 'uploading' });
    try {
      const capture = await create(key);
      if (!alive.current) return;
      setKey(newIdempotencyKey());
      if (!capture) return setState({ phase: 'queued' });
      if (!('kind' in capture)) throw new Error('Unexpected capture response.');
      if (capture.status === 'pending' || capture.status === 'processing') {
        setState({ phase: 'polling', capture });
        poll(capture.id, Date.now());
      } else {
        setState({ phase: 'finished', capture });
        if (capture.status === 'done' && capture.transactionId) onOpenTransaction(capture.transactionId);
      }
    } catch (e) {
      if (alive.current) setState({ phase: 'error', message: message(e) });
    }
  };

  const reset = () => {
    clearTimeout(timer.current);
    setState({ phase: 'idle' });
  };

  return { state, submit, reset, busy: state.phase === 'uploading' || state.phase === 'polling' };
}

function CaptureResult({ state, onOpenTransaction, onReset }: { state: PollState; onOpenTransaction: (id: string) => void; onReset: () => void }) {
  switch (state.phase) {
    case 'idle':
      return null;
    case 'uploading':
      return <Status spinner text="Uploading…" />;
    case 'polling':
      return <Status spinner text={state.capture.status === 'processing' ? 'Reading it with AI…' : 'Waiting to be read…'} />;
    case 'queued':
      return <Status text="Saved — will sync when online" />;
    case 'timeout':
      return (
        <Status text="This is taking longer than usual. It keeps processing on the server; check your ledger in a few minutes." onReset={onReset} />
      );
    case 'error':
      return <Status tone="bad" text={state.message} onReset={onReset} />;
    case 'finished': {
      const c = state.capture;
      if (c.status === 'done' && c.transactionId) {
        const id = c.transactionId;
        return (
          <View style={styles.status}>
            <Text style={styles.statusText}>Done. Check the details and confirm.</Text>
            <Button label="View transaction" onPress={() => onOpenTransaction(id)} style={{ marginTop: 10 }} />
            <Button label="Add another" tone="secondary" onPress={onReset} style={{ marginTop: 8 }} />
          </View>
        );
      }
      if (c.status === 'no_transaction') return <Status text="No transaction was found in it. Try a clearer photo or paste the full message." onReset={onReset} />;
      return <Status tone="bad" text={`Couldn't read it${c.error ? `: ${c.error}` : '.'}`} onReset={onReset} />;
    }
  }
}

function Status({ text, spinner, tone, onReset }: { text: string; spinner?: boolean; tone?: 'bad'; onReset?: () => void }) {
  return (
    <View style={[styles.status, tone === 'bad' && styles.statusBad]}>
      <View style={styles.statusRow}>
        {spinner && <ActivityIndicator color={colors.primary} style={{ marginRight: 10 }} />}
        <Text style={[styles.statusText, tone === 'bad' && { color: colors.debit }]}>{text}</Text>
      </View>
      {onReset && <Button label="Try again" tone="secondary" onPress={onReset} style={{ marginTop: 10 }} />}
    </View>
  );
}

function TextCapture({ client, submitItem, initial, onOpenTransaction }: {
  client: ApiClient; submitItem: Submit; initial: string; onOpenTransaction: (id: string) => void;
}) {
  const [text, setText] = useState(initial);
  const [note, setNote] = useState('');
  const cap = useCapture(client, onOpenTransaction);
  const canSend = text.trim().length >= 3 && !cap.busy;

  return (
    <Card>
      <Text style={ui.muted}>Paste a bank message, UPI alert or receipt text. AI reads it and adds the transaction. You can correct it later.</Text>
      <FieldLabel>Text</FieldLabel>
      <TextInput
        style={[ui.input, styles.textBox]}
        value={text}
        onChangeText={setText}
        placeholder="Paste here"
        placeholderTextColor={colors.subtle}
        multiline
        maxLength={20_000}
        editable={!cap.busy}
      />
      <FieldLabel>Note</FieldLabel>
      <TextInput style={ui.input} value={note} onChangeText={setNote} placeholder="Optional" placeholderTextColor={colors.subtle} maxLength={500} editable={!cap.busy} />
      {cap.state.phase === 'idle' && (
        <Button
          label="Send"
          onPress={() => void cap.submit(key => submitItem({ kind: 'text', text: text.trim(), note: note.trim() || undefined }, key))}
          disabled={!canSend}
          style={{ marginTop: 16 }}
        />
      )}
      <CaptureResult
        state={cap.state}
        onOpenTransaction={onOpenTransaction}
        onReset={() => {
          if (cap.state.phase === 'finished') {
            setText('');
            setNote('');
          }
          cap.reset();
        }}
      />
    </Card>
  );
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function ImageCapture({ client, submitItem, initial, onOpenTransaction }: {
  client: ApiClient; submitItem: Submit; initial: ImageFile | null; onOpenTransaction: (id: string) => void;
}) {
  const [file, setFile] = useState(initial);
  const [note, setNote] = useState('');
  const [pickError, setPickError] = useState<string | null>(null);
  const cap = useCapture(client, onOpenTransaction);

  const pick = async (from: 'gallery' | 'camera') => {
    setPickError(null);
    try {
      const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.7, exif: false };
      let result: ImagePicker.ImagePickerResult;
      if (from === 'camera') {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) return setPickError('Allow camera access in Settings to take a photo of a receipt.');
        result = await ImagePicker.launchCameraAsync(options);
      } else {
        result = await ImagePicker.launchImageLibraryAsync(options);
      }
      if (result.canceled || !result.assets[0]) return;
      const a = result.assets[0];
      if (a.fileSize && a.fileSize > MAX_IMAGE_BYTES) return setPickError('That image is larger than 10 MB. Pick a smaller one.');
      const type = a.mimeType ?? 'image/jpeg';
      const ext = type.split('/')[1] ?? 'jpg';
      setFile({ uri: a.uri, type, name: a.fileName ?? `receipt.${ext}` });
      cap.reset();
    } catch (e) {
      setPickError(message(e));
    }
  };

  return (
    <Card>
      <Text style={ui.muted}>Take a photo of a receipt or pick a screenshot of a payment. AI reads it and adds the transaction. You can correct it later.</Text>
      <View style={styles.pickRow}>
        <Button label="Gallery" tone="secondary" onPress={() => void pick('gallery')} disabled={cap.busy} style={styles.flex} />
        <Button label="Camera" tone="secondary" onPress={() => void pick('camera')} disabled={cap.busy} style={styles.flex} />
      </View>
      {pickError && <Text style={ui.error}>{pickError}</Text>}
      {file && <Image source={{ uri: file.uri }} style={styles.preview} resizeMode="contain" accessibilityLabel="Selected receipt" />}
      {file && (
        <>
          <FieldLabel>Note</FieldLabel>
          <TextInput style={ui.input} value={note} onChangeText={setNote} placeholder="Optional" placeholderTextColor={colors.subtle} maxLength={500} editable={!cap.busy} />
        </>
      )}
      {file && cap.state.phase === 'idle' && (
        <Button
          label="Upload"
          onPress={() => void cap.submit(key => submitItem({ kind: 'image', file, note: note.trim() || undefined }, key))}
          style={{ marginTop: 16 }}
        />
      )}
      <CaptureResult
        state={cap.state}
        onOpenTransaction={onOpenTransaction}
        onReset={() => {
          if (cap.state.phase === 'finished') {
            setFile(null);
            setNote('');
          }
          cap.reset();
        }}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  hidden: { display: 'none' },
  tabWrap: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 },
  tabs: {
    flexDirection: 'row',
    backgroundColor: colors.tray,
    borderRadius: radius.sm + 2,
    padding: 4,
    gap: 4,
  },
  segTab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: radius.xs + 2,
    backgroundColor: colors.card,
  },
  segTabActive: { backgroundColor: colors.primary, ...shadows.control },
  segTabText: { fontSize: 11, fontWeight: '700', color: colors.muted, letterSpacing: 0.5 },
  segTabTextActive: { color: '#FFFFFF' },
  content: { padding: 16, paddingBottom: 40 },
  amount: { fontSize: 26, fontWeight: '600', fontVariant: ['tabular-nums'] },
  multiline: { minHeight: 74, textAlignVertical: 'top' },
  textBox: { minHeight: 140, textAlignVertical: 'top' },
  pickRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  preview: { width: '100%', height: 260, marginTop: 14, borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  status: {
    marginTop: 16,
    padding: 14,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  statusBad: {
    backgroundColor: colors.debitSoft,
    borderColor: colors.debitBorder,
  },
  statusRow: { flexDirection: 'row', alignItems: 'center' },
  statusText: { flex: 1, color: colors.text, fontSize: 14, lineHeight: 20 },
});
