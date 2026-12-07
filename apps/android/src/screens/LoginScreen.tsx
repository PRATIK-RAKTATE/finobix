import { useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius, shadows } from '../theme';

interface Props {
  serverUrl: string;
  onSubmit: (mode: 'login' | 'register', email: string, password: string, name?: string) => Promise<void>;
  onSkip?: () => void;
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
            <Ionicons name="alert-circle" size={18} color={colors.warning} />
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}

        <View style={styles.eyebrowPill}>
          <View style={styles.eyebrowDot} />
          <Text style={styles.eyebrowText}>{mode === 'login' ? 'CLOUD SYNC' : 'GET STARTED'}</Text>
        </View>

        <Text style={styles.title}>
          {mode === 'login' ? 'Sign in to Finobix' : 'Create your account'}
        </Text>
        <Text style={styles.body}>
          Signing in uploads your bank SMS to your Finobix account so your transactions are backed up and available on the web. OTPs and messages without an amount stay on this phone.
        </Text>

        {noServer && (
          <View style={styles.warnBox}>
            <Ionicons name="warning-outline" size={18} color={colors.debit} />
            <Text style={styles.warn}>This build has no server address, so sign-in is unavailable. You can skip and use the app on this phone.</Text>
          </View>
        )}

        <View style={styles.formCard}>
          {!noServer && (
            <View style={styles.tabTray}>
              {(['login', 'register'] as const).map((m) => {
                const on = mode === m;
                return (
                  <Pressable
                    key={m}
                    onPress={() => {
                      setMode(m);
                      setError(null);
                    }}
                    disabled={busy}
                    style={[styles.tabBtn, on && styles.tabBtnActive]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                  >
                    <Text style={[styles.tabText, on && styles.tabTextActive]}>
                      {m === 'login' ? 'SIGN IN' : 'CREATE ACCOUNT'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          {mode === 'register' && (
            <TextInput
              style={styles.input}
              placeholder="Name (optional)"
              placeholderTextColor={colors.subtle}
              value={name}
              onChangeText={setName}
              editable={!noServer && !busy}
              autoComplete="name"
            />
          )}
          <TextInput
            style={styles.input}
            placeholder="Email"
            placeholderTextColor={colors.subtle}
            value={email}
            onChangeText={setEmail}
            editable={!noServer && !busy}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            inputMode="email"
          />
          <TextInput
            style={[styles.input, { marginBottom: 0 }]}
            placeholder="Password (min. 8 characters)"
            placeholderTextColor={colors.subtle}
            value={password}
            onChangeText={setPassword}
            editable={!noServer && !busy}
            secureTextEntry
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            onSubmitEditing={() => canSubmit && void submit()}
          />

          {error && <Text style={styles.error}>{error}</Text>}

          <Pressable
            style={({ pressed }) => [styles.ctaButton, !canSubmit && styles.disabled, pressed && styles.pressed]}
            onPress={() => void submit()}
            disabled={!canSubmit}
            accessibilityRole="button"
          >
            <Text style={styles.ctaText}>{mode === 'login' ? 'SIGN IN' : 'CREATE ACCOUNT'}</Text>
            {busy ? <ActivityIndicator color="#FFFFFF" size="small" /> : <Ionicons name="arrow-forward" size={17} color="#FFFFFF" />}
          </Pressable>
        </View>

        {onSkip && (
          <>
            <View style={styles.divider} />
            <Pressable onPress={onSkip} disabled={busy} style={({ pressed }) => [styles.skip, pressed && styles.pressed]} accessibilityRole="button">
              <Text style={styles.skipText}>Skip for now</Text>
            </Pressable>
            <Text style={styles.hint}>Nothing is uploaded until you sign in. You can sign in later from Settings.</Text>
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  container: { flexGrow: 1, padding: 22, justifyContent: 'center' },
  eyebrowPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.sm,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    marginBottom: 14,
    ...shadows.subtle,
  },
  eyebrowDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.creditBright },
  eyebrowText: { color: colors.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0.7 },
  title: { fontSize: 28, fontWeight: '700', color: colors.text, marginBottom: 8, lineHeight: 34, letterSpacing: -0.4 },
  body: { fontSize: 14, color: colors.muted, lineHeight: 20, marginBottom: 20 },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.warningSoft,
    borderColor: colors.warningBorder,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 12,
    marginBottom: 16,
  },
  noticeText: { flex: 1, color: colors.warning, fontSize: 13, fontWeight: '600', lineHeight: 19 },
  warnBox: {
    flexDirection: 'row',
    gap: 10,
    backgroundColor: colors.debitSoft,
    borderWidth: 1,
    borderColor: colors.debitBorder,
    borderRadius: radius.md,
    padding: 12,
    marginBottom: 16,
  },
  warn: { flex: 1, color: colors.debit, fontSize: 13, lineHeight: 19 },
  formCard: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    ...shadows.card,
  },
  tabTray: {
    flexDirection: 'row',
    backgroundColor: colors.tray,
    borderRadius: radius.sm,
    padding: 4,
    gap: 4,
    marginBottom: 14,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: radius.xs + 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.card,
  },
  tabBtnActive: {
    backgroundColor: colors.primary,
    ...shadows.control,
  },
  tabText: { fontSize: 11, fontWeight: '700', color: colors.muted, letterSpacing: 0.5 },
  tabTextActive: { color: '#FFFFFF' },
  input: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 12,
    fontSize: 15,
    color: colors.text,
    marginBottom: 12,
  },
  error: { color: colors.debit, fontSize: 13, marginTop: 10 },
  ctaButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
    paddingVertical: 13,
    paddingHorizontal: 18,
    borderRadius: radius.sm,
    marginTop: 16,
    gap: 8,
    ...shadows.control,
  },
  ctaText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700', letterSpacing: 0.5 },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.85 },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: 18 },
  skip: {
    alignItems: 'center',
    paddingVertical: 13,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.card,
    ...shadows.subtle,
  },
  skipText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  hint: { color: colors.muted, fontSize: 12, textAlign: 'center', marginTop: 12, lineHeight: 17 },
});
