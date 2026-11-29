import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius } from '../theme';

interface Props {
  serverUrl: string;
  onSubmit: (mode: 'login' | 'register', email: string, password: string, name?: string) => Promise<void>;
  onSkip: () => void;
  /** Why the app signed out on its own, e.g. "Your session expired, sign in again." */
  notice?: string | null;
}

export function LoginScreen({ serverUrl, onSubmit, onSkip, notice }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const noServer = !serverUrl;
  const canSubmit = !noServer && !busy && email.trim().length > 3 && password.length >= 8;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(mode, email.trim(), password, name.trim() || undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView behavior="height" style={styles.flex}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        {notice ? (
          <View style={styles.notice} accessibilityRole="alert">
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}
        <Text style={styles.title}>{mode === 'login' ? 'Sign in to sync' : 'Create your account'}</Text>
        <Text style={styles.body}>
          Signing in uploads your bank SMS to your Finobix account so your transactions are backed up and available on the web. OTPs and messages without an amount stay on this phone.
        </Text>

        {noServer && (
          <Text style={styles.warn}>This build has no server address, so sign-in is unavailable. You can skip and use the app on this phone.</Text>
        )}

        {mode === 'register' && (
          <TextInput
            style={styles.input}
            placeholder="Name (optional)"
            placeholderTextColor={colors.muted}
            value={name}
            onChangeText={setName}
            editable={!noServer && !busy}
            autoComplete="name"
          />
        )}
        <TextInput
          style={styles.input}
          placeholder="Email"
          placeholderTextColor={colors.muted}
          value={email}
          onChangeText={setEmail}
          editable={!noServer && !busy}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          inputMode="email"
        />
        <TextInput
          style={styles.input}
          placeholder="Password (min. 8 characters)"
          placeholderTextColor={colors.muted}
          value={password}
          onChangeText={setPassword}
          editable={!noServer && !busy}
          secureTextEntry
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          onSubmitEditing={() => canSubmit && void submit()}
        />

        {error && <Text style={styles.error}>{error}</Text>}

        <Pressable
          style={({ pressed }) => [styles.button, !canSubmit && styles.disabled, pressed && styles.pressed]}
          onPress={() => void submit()}
          disabled={!canSubmit}
          accessibilityRole="button"
        >
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>{mode === 'login' ? 'Sign in' : 'Create account'}</Text>}
        </Pressable>

        {!noServer && (
          <Pressable onPress={() => setMode(mode === 'login' ? 'register' : 'login')} disabled={busy} style={styles.link}>
            <Text style={styles.linkText}>{mode === 'login' ? "New here? Create an account" : 'Have an account? Sign in'}</Text>
          </Pressable>
        )}

        <View style={styles.divider} />
        <Pressable onPress={onSkip} disabled={busy} style={styles.skip} accessibilityRole="button">
          <Text style={styles.skipText}>Skip for now</Text>
        </Pressable>
        <Text style={styles.hint}>Nothing is uploaded until you sign in. You can sign in later from Settings.</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flexGrow: 1, padding: 24, justifyContent: 'center' },
  title: { fontSize: 28, fontWeight: '700', color: colors.text, marginBottom: 12, lineHeight: 34 },
  body: { fontSize: 15, color: colors.muted, lineHeight: 22, marginBottom: 20 },
  notice: { backgroundColor: '#FFFAEB', borderColor: '#FEDF89', borderWidth: 1, borderRadius: radius.md, padding: 12, marginBottom: 16 },
  noticeText: { color: '#93370D', fontSize: 14, fontWeight: '600', lineHeight: 20 },
  warn: { color: colors.debit, fontSize: 14, lineHeight: 20, marginBottom: 16 },
  input: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 13,
    fontSize: 16,
    color: colors.text,
    marginBottom: 12,
  },
  error: { color: colors.debit, fontSize: 14, marginBottom: 12 },
  button: { backgroundColor: colors.primary, paddingVertical: 16, borderRadius: radius.md, alignItems: 'center', marginTop: 4 },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.85 },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  link: { alignItems: 'center', paddingVertical: 14 },
  linkText: { color: colors.primary, fontSize: 14, fontWeight: '600' },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: 12 },
  skip: { alignItems: 'center', paddingVertical: 14, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  skipText: { color: colors.text, fontSize: 15, fontWeight: '600' },
  hint: { color: colors.muted, fontSize: 12, textAlign: 'center', marginTop: 10, lineHeight: 17 },
});
