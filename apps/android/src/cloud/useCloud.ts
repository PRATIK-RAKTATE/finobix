import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { shouldIngestSms, type RawSms } from '@finobix/parsers';
import * as SmsReader from '../../modules/sms-reader';
import * as api from './api';
import { clearOutbox } from './outbox';
import { clearReceiptCache } from './receipt-cache';
import { useOutbox } from './useOutbox';
import { store, type UploadStats } from './store';

/** First upload covers the same window the app shows. */
const LOOKBACK_DAYS = 180;

/** Inbox page size when reading oldest first. Must be < the native limit. */
const PAGE_SIZE = 1000;

/** The server processes SMS sequentially. Keep batches small enough for the request timeout. */
const SMS_BATCH_SIZE = 25;

/**
 * Next page of inbox messages strictly after `since`, oldest first. When the
 * page is full, messages sharing the last timestamp are held back to the next
 * page so a page boundary never splits them (the next read starts after the
 * newest date returned here).
 */
async function readPage(since: number): Promise<{ messages: RawSms[]; done: boolean }> {
  const page = await SmsReader.getMessages(since, PAGE_SIZE, true);
  if (page.length < PAGE_SIZE) return { messages: page, done: true };
  const lastDate = page[page.length - 1].date;
  const trimmed = page.filter((m) => m.date < lastDate);
  // A whole page with one timestamp is impossible in practice; send it as is.
  return { messages: trimmed.length > 0 ? trimmed : page, done: false };
}

/** Messages after `since` that would be uploaded. */
async function countPending(since: number): Promise<number> {
  let count = 0;
  let cursor = since;
  for (;;) {
    const { messages, done } = await readPage(cursor);
    count += messages.filter((m) => shouldIngestSms(m)).length;
    if (done || messages.length === 0) return count;
    cursor = messages[messages.length - 1].date;
  }
}

export type AuthState = 'signedIn' | 'skipped' | 'none';

export interface CloudState {
  auth: AuthState;
  session: api.Session | null;
  deviceId: string;
  stats: UploadStats;
  /** Messages on the phone that pass the filter and haven't been accepted yet. Null until counted. */
  pending: number | null;
  syncing: boolean;
  /** Shown on the login screen after the app signed out on its own (e.g. session expired). */
  notice: string | null;
}

export const SESSION_EXPIRED_NOTICE = 'Your session expired, sign in again.';

/**
 * Signs in to the Finobix server and uploads bank SMS to /v1/sms/batch.
 * Counts shown in Settings come only from the server's responses.
 */
export function useCloud() {
  const [state, setState] = useState<CloudState>(() => {
    const session = store.getSession();
    return {
      auth: session ? 'signedIn' : store.getSkipped() ? 'skipped' : 'none',
      session,
      deviceId: store.getDeviceId(),
      stats: store.getStats(),
      pending: null,
      syncing: false,
      notice: null,
    };
  });
  const busy = useRef(false);
  const sessionRef = useRef(state.session);
  const getSession = useCallback(() => sessionRef.current, []);

  const saveStats = useCallback(async (stats: UploadStats) => {
    await store.setStats(stats);
    setState((s) => ({ ...s, stats }));
  }, []);

  /** Forgets the session on this phone. `expired` shows the "session expired" notice on the login screen. */
  const signOutLocally = useCallback(async (expired = false) => {
    sessionRef.current = null;
    const cleanup = await Promise.allSettled([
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
      stats: store.getStats(),
      pending: null,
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

  /** Reads the inbox since the last accepted message and uploads the rest, oldest first. */
  const sync = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || busy.current || !SmsReader.hasPermission()) return;
    busy.current = true;
    setState((s) => ({ ...s, syncing: true }));
    let stats = store.getStats();
    try {
      await store.applyFilterVersion();
      const floor = Date.now() - LOOKBACK_DAYS * 86_400_000;
      setState((s) => ({ ...s, pending: null }));
      let pending = await countPending(Math.max(floor, store.getWatermark()));
      setState((s) => ({ ...s, pending }));

      // Read oldest first, one page at a time, so a phone with more messages
      // than one read can return never skips the older ones.
      let cursor = Math.max(floor, store.getWatermark());
      for (;;) {
        const { messages, done } = await readPage(cursor);
        if (messages.length === 0) break;
        const toSend = messages.filter((m) => shouldIngestSms(m));
        const filtered = messages.length - toSend.length;

        for (let i = 0; i < toSend.length; i += SMS_BATCH_SIZE) {
          const end = i + SMS_BATCH_SIZE;
          const batch = toSend.slice(i, end);
          let result: api.IngestResult;
          try {
            result = await api.uploadSmsBatch(session.accessToken, state.deviceId, batch);
          } catch (e) {
            stats = {
              ...stats,
              failedAttempts: stats.failedAttempts + batch.length,
              lastError: { message: e instanceof Error ? e.message : String(e), at: new Date().toISOString() },
            };
            await saveStats(stats);
            if (e instanceof api.ApiError && e.status === 401) await signOutLocally(true);
            return;
          }
          const at = new Date().toISOString();
          stats = {
            ...stats,
            sent: stats.sent + result.received,
            transactions: stats.transactions + result.transactions,
            alreadyReceived: stats.alreadyReceived + result.alreadyReceived,
            duplicates: stats.duplicates + result.duplicates,
            ignored: stats.ignored + result.ignored,
            queuedForAi: stats.queuedForAi + result.queuedForAi,
            batches: stats.batches + 1,
            lastBatch: { ...result, at },
            lastError: null,
          };
          const lastDate = batch[batch.length - 1].date;
          // Inbox reads resume strictly after the watermark, so finish uploading every SMS at this timestamp first.
          if (toSend[end]?.date !== lastDate) await store.setWatermark(lastDate);
          await saveStats(stats);
          pending = Math.max(0, pending - batch.length);
          setState((s) => ({ ...s, pending }));
        }

        // The whole page is handled: move past it, including filtered-only messages.
        cursor = messages[messages.length - 1].date;
        if (cursor > store.getWatermark()) await store.setWatermark(cursor);
        if (filtered > 0) stats = { ...stats, filteredOnDevice: stats.filteredOnDevice + filtered };
        await saveStats(stats);
        if (done) break;
      }
      stats = { ...stats, lastSyncAt: new Date().toISOString() };
      await saveStats(stats);
    } catch (e) {
      stats = { ...stats, lastError: { message: e instanceof Error ? e.message : String(e), at: new Date().toISOString() } };
      await saveStats(stats);
    } finally {
      busy.current = false;
      setState((s) => ({ ...s, syncing: false }));
    }
  }, [saveStats, signOutLocally, state.deviceId]);

  /** Counts messages waiting for upload without sending anything. */
  const refreshPending = useCallback(async () => {
    if (!SmsReader.hasPermission() || busy.current) return;
    const floor = Date.now() - LOOKBACK_DAYS * 86_400_000;
    const pending = await countPending(Math.max(floor, store.getWatermark()));
    setState((s) => ({ ...s, pending }));
  }, []);

  const authenticate = useCallback(
    async (mode: 'login' | 'register', email: string, password: string, name?: string) => {
      const session = mode === 'login' ? await api.login(email, password) : await api.register(email, password, name);
      // A different account must not inherit another account's counters.
      if (store.getSession()?.email !== session.email) await store.clearUploadState();
      await Promise.all([store.setSession(session), store.setSkipped(false)]);
      sessionRef.current = session;
      setState((s) => ({ ...s, auth: 'signedIn', session, stats: store.getStats(), notice: null }));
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
  useEffect(() => {
    if (state.auth !== 'signedIn') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sub = SmsReader.addSmsListener(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void sync(), 5_000);
    });
    return () => {
      clearTimeout(timer);
      sub?.remove();
    };
  }, [state.auth, sync]);

  return { ...state, client, outbox, sync, refreshPending, authenticate, skip, showLogin, signOut, serverUrl: api.API_URL };
}
