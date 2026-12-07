import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';

const KEY = 'finobix.appLock';
const LOCK_AFTER_MS = 60_000;

export function useAppLock() {
  const [saved, setSaved] = useState(() => SecureStore.getItem(KEY));
  const enabled = saved === 'true';
  const recovery = saved === 'recovery';
  const [locked, setLocked] = useState(enabled);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const authenticating = useRef(false);

  useEffect(() => {
    let backgroundAt = AppState.currentState === 'background' ? Date.now() : null;
    const check = () => {
      void LocalAuthentication.getEnrolledLevelAsync()
        .then(level => setAvailable(level !== LocalAuthentication.SecurityLevel.NONE))
        .catch(() => setAvailable(false));
    };
    check();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') backgroundAt = Date.now();
      if (state === 'active') {
        if (enabled && backgroundAt !== null && Date.now() - backgroundAt >= LOCK_AFTER_MS) setLocked(true);
        backgroundAt = null;
        check();
      }
    });
    return () => sub.remove();
  }, [enabled]);

  const authenticate = async () => {
    if (authenticating.current) return false;
    authenticating.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Unlock Finobix',
        disableDeviceFallback: false,
      });
      if (!result.success) setError('Could not unlock Finobix. Try again or sign out.');
      return result.success;
    } catch {
      setError('Could not open device authentication.');
      return false;
    } finally {
      authenticating.current = false;
      setBusy(false);
    }
  };

  const setLock = async (value: boolean) => {
    if (value === enabled || !(await authenticate())) return;
    try {
      await SecureStore.setItemAsync(KEY, String(value));
      setSaved(String(value));
    } catch {
      setError('Could not save the app lock setting.');
    }
  };

  const unlock = async () => {
    if (await authenticate()) setLocked(false);
  };

  const recover = async (signOut: () => Promise<void>) => {
    setBusy(true);
    try {
      await signOut();
      await SecureStore.setItemAsync(KEY, 'recovery');
      setSaved('recovery');
      setLocked(false);
      setError(null);
    } catch {
      setError('Could not reset the app lock. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const finishRecovery = async () => {
    if (!recovery) return;
    await SecureStore.deleteItemAsync(KEY);
    setSaved(null);
  };

  return { enabled, locked, recovery, available, busy, error, setLock, unlock, recover, finishRecovery };
}
