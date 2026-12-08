import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Network from 'expo-network';
import { AppState } from 'react-native';
import { enableImport, disableImport, syncSms, getImport } from './sms-sync';
import * as SmsReader from '../../modules/sms-reader';
import * as api from './api';
import { clearOutbox } from './outbox';
import { clearReceiptCache } from './receipt-cache';
import { useOutbox } from './useOutbox';
import { store } from './store';

export type AuthState = 'signedIn' | 'skipped' | 'none';

export interface CloudState {
  auth: AuthState;
  session: api.Session | null;
  deviceId: string;
  syncing: boolean;
  /** Shown on the login screen after the app signed out on its own (e.g. session expired). */
  notice: string | null;
}

export const SESSION_EXPIRED_NOTICE = 'Your session expired, sign in again.';

export function useCloud() {
  const [state, setState] = useState<CloudState>(() => {
    const session = store.getSession();
    return {
      auth: session ? 'signedIn' : store.getSkipped() ? 'skipped' : 'none',
      session,
      deviceId: store.getDeviceId(),
      syncing: false,
      notice: null,
    };
  });
  const busy = useRef(false);
  const sessionRef = useRef(state.session);
  const getSession = useCallback(() => sessionRef.current, []);

  /** Forgets the session on this phone. `expired` shows the "session expired" notice on the login screen. */
  const signOutLocally = useCallback(async (expired = false) => {
    sessionRef.current = null;
    const cleanup = await Promise.allSettled([
      disableImport(),
      store.setSession(null),
      store.clearUploadState(),
      Promise.resolve().then(clearOutbox),
      Promise.resolve().then(clearReceiptCache),
    ]);
    const cleanupFailed = cleanup.some(result => result.status === 'rejected');
    setState((s) => ({
      ...s,
      auth: 'none',
      session: null,
      notice: cleanupFailed ? 'Signed out. Local cleanup could not finish.' : expired ? SESSION_EXPIRED_NOTICE : null,
    }));
  }, []);

  /** Finance API calls with the current token; any 401 signs out locally. */
  const client = useMemo(
    () =>
      api.createClient(
        () => sessionRef.current?.accessToken ?? null,
        () => {
          if (sessionRef.current) void signOutLocally(true);
        },
      ),
    [signOutLocally],
  );

  const outbox = useOutbox(state.session, getSession, client);

  // A session stored on the phone may have expired while the app was closed.
  useEffect(() => {
    const s = sessionRef.current;
    if (s && Date.parse(s.expiresAt) <= Date.now()) void signOutLocally(true);
  }, [signOutLocally]);

  const [smsImport, setSmsImport] = useState(getImport);
  const sync = useCallback(async () => {
    if (!sessionRef.current || !getImport() || busy.current) return;
    busy.current = true;
    setState(s => ({ ...s, syncing: true }));
    try {
      await syncSms();
    } catch (error) {
      if (error instanceof api.ApiError && error.status === 401) await signOutLocally(true);
    } finally {
      busy.current = false;
      setSmsImport(getImport());
      setState(s => ({ ...s, syncing: false }));
    }
  }, [signOutLocally]);

  const startImport = async (end: number) => {
    await enableImport(end);
    setSmsImport(getImport());
    await sync();
  };
  const stopImport = async () => {
    try {
      await disableImport();
    } finally {
      setSmsImport(getImport());
    }
  };

  useEffect(() => {
    if (!state.session) { setSmsImport(null); return; }
    const listener = AppState.addEventListener('change', status => {
      if (status === 'active') void sync();
    });
    const network = Network.addNetworkStateListener(() => {
      if (AppState.currentState === 'active') void sync();
    });
    const refresh = setInterval(() => {
      if (AppState.currentState === 'active') void sync();
    }, 60_000);
    const timer = setInterval(() => {
      if (busy.current) setSmsImport(getImport());
    }, 2000);
    return () => { listener.remove(); network.remove(); clearInterval(timer); clearInterval(refresh); };
  }, [state.session, sync]);

  const authenticate = useCallback(
    async (mode: 'login' | 'register', email: string, password: string, name?: string) => {
      const session = mode === 'login' ? await api.login(email, password) : await api.register(email, password, name);
      // A different account must not inherit another account's counters.
      if (store.getSession()?.email !== session.email) await store.clearUploadState();
      await Promise.all([store.setSession(session), store.setSkipped(false)]);
      sessionRef.current = session;
      setState((s) => ({ ...s, auth: 'signedIn', session, notice: null }));
    },
    [],
  );

  const skip = useCallback(async () => {
    await store.setSkipped(true);
    setState((s) => ({ ...s, auth: 'skipped', notice: null }));
  }, []);

  /** Takes the user back to the sign-in screen. */
  const showLogin = useCallback(async () => {
    await store.setSkipped(false);
    setState((s) => ({ ...s, auth: 'none', notice: null }));
  }, []);

  const signOut = useCallback(async () => {
    const token = sessionRef.current?.accessToken;
    await signOutLocally();
    if (token) void api.logout(token).catch(() => undefined);
  }, [signOutLocally]);

  // Upload whenever we become signed in (app start, after login).
  useEffect(() => {
    if (state.auth === 'signedIn') void sync();
  }, [state.auth, sync]);

  // New bank SMS while open: re-read the inbox shortly after, so the upload
  // uses the real SMS row id (live broadcasts don't carry one).
  const importing = smsImport !== null;
  useEffect(() => {
    if (state.auth !== 'signedIn' || !importing) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sub = SmsReader.addSmsListener(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void sync(), 5_000);
    });
    return () => {
      clearTimeout(timer);
      sub?.remove();
    };
  }, [importing, state.auth, sync]);

  return { ...state, client, outbox, sync, smsImport, startImport, stopImport, authenticate, skip, showLogin, signOut, serverUrl: api.API_URL };
}
