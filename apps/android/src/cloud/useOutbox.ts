import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as Network from 'expo-network';
import { ApiError, type ApiClient, type Session } from './api';
import { canRetry, drainOutbox, enqueue, outboxStatus, sendSubmission, type Submission } from './outbox';

const empty = { count: 0, error: null as string | null };

export function useOutbox(session: Session | null, getSession: () => Session | null, client: ApiClient) {
  const [status, setStatus] = useState(empty);
  const network = Network.useNetworkState();
  const [syncing, setSyncing] = useState(false);
  const [version, setVersion] = useState(0);
  const running = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const flush = useCallback(function flush(force = false): Promise<void> {
    const owner = getSession();
    if (!owner) return Promise.resolve();
    if (running.current) return running.current;
    clearTimeout(timer.current);
    const current = () => getSession() === owner;
    setSyncing(true);
    const task = Promise.resolve().then(async () => {
      try {
        if (!current()) return;
        const { sent, nextAttemptAt } = await drainOutbox(client, owner.email, current, force);
        if (!current()) return;
        if (sent) setVersion(v => v + 1);
        setStatus(outboxStatus(owner.email));
        if (nextAttemptAt !== null) {
          timer.current = setTimeout(() => void flush(), Math.max(0, nextAttemptAt - Date.now()));
        }
      } catch {
        if (current()) setStatus(s => ({ ...s, error: 'Could not access saved entries.' }));
      } finally {
        running.current = null;
        setSyncing(false);
        if (!current() && getSession()) void flush();
      }
    });
    running.current = task;
    return task;
  }, [client, getSession]);

  useEffect(() => {
    if (!session) {
      setStatus(empty);
      return;
    }
    void flush();
    const foreground = AppState.addEventListener('change', state => {
      if (state === 'active') void flush();
    });
    const network = Network.addNetworkStateListener(state => {
      if (state.isConnected && state.isInternetReachable !== false) void flush(true);
    });
    return () => {
      clearTimeout(timer.current);
      foreground.remove();
      network.remove();
    };
  }, [session, flush]);

  const submit = useCallback(async (input: Submission, key: string) => {
    const owner = getSession();
    if (!owner) throw new ApiError('You are signed out.', 401);
    // The form's key covers the first attempt and every retry after an ambiguous failure.
    if (network.isConnected !== false) {
      try {
        return await sendSubmission(client, input, key);
      } catch (error) {
        if (!canRetry(error) || getSession() !== owner) throw error;
      }
    }
    enqueue(owner.email, input, key);
    setStatus(outboxStatus(owner.email));
    if (network.isConnected !== false) void flush();
    return null;
  }, [client, flush, getSession, network.isConnected]);

  return { ...status, submit, flush, syncing, version };
}
