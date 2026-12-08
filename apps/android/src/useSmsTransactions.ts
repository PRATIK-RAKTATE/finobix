import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { AccountBalance, Transaction } from '@finobix/contracts';
import { dedupeTransactions, latestBalances, parseSms, type RawSms } from '@finobix/parsers';
import * as SmsReader from '../modules/sms-reader';

/** How far back to read the inbox on first load. */
const LOOKBACK_DAYS = 180;

export type PermissionState = 'unknown' | 'granted' | 'denied' | 'blocked' | 'unavailable';

interface State {
  permission: PermissionState;
  loading: boolean;
  error: string | null;
  transactions: Transaction[];
  balances: AccountBalance[];
  /** Original SMS text by transaction id, so users can check what was parsed. */
  rawById: Record<string, string>;
  scannedCount: number;
  lastScanAt: string | null;
}

const initialState: State = {
  permission: 'unknown',
  loading: false,
  error: null,
  transactions: [],
  balances: [],
  rawById: {},
  scannedCount: 0,
  lastScanAt: null,
};

function parseAll(messages: RawSms[]) {
  const transactions: Transaction[] = [];
  const balances: AccountBalance[] = [];
  const rawById: Record<string, string> = {};
  for (const sms of messages) {
    const parsed = parseSms(sms);
    if (!parsed) continue;
    if (parsed.transaction) {
      transactions.push(parsed.transaction);
      rawById[parsed.transaction.id] = sms.body;
    }
    if (parsed.balance) balances.push(parsed.balance);
  }
  return { transactions, balances, rawById };
}

/**
 * Reads bank SMS from the device, parses them on the device and keeps the
 * list updated while the app is open. Uploading is handled by cloud/useCloud.
 */
export function useSmsTransactions(localView = true) {
  const [state, setState] = useState<State>(() => ({
    ...initialState,
    permission: !SmsReader.isAvailable ? 'unavailable' : SmsReader.hasPermission() ? 'granted' : 'unknown',
  }));
  const allBalances = useRef<AccountBalance[]>([]);

  const scan = useCallback(async () => {
    if (!localView || !SmsReader.hasPermission()) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const since = Date.now() - LOOKBACK_DAYS * 86_400_000;
      const messages = await SmsReader.getMessages(since);
      const parsed = parseAll(messages);
      allBalances.current = parsed.balances;
      setState((s) => ({
        ...s,
        loading: false,
        permission: 'granted',
        transactions: dedupeTransactions(parsed.transactions),
        balances: latestBalances(parsed.balances),
        rawById: parsed.rawById,
        scannedCount: messages.length,
        lastScanAt: new Date().toISOString(),
      }));
    } catch (e) {
      setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) }));
    }
  }, [localView]);

  const requestPermission = useCallback(async () => {
    const result = await SmsReader.requestPermission();
    setState((s) => ({ ...s, permission: result }));
    if (result === 'granted') await scan();
  }, [scan]);

  // Initial scan, and re-check when returning from Settings.
  useEffect(() => {
    if (state.permission === 'granted') void scan();
    const sub = AppState.addEventListener('change', (status) => {
      if (status !== 'active' || !SmsReader.isAvailable) return;
      const granted = SmsReader.hasPermission();
      setState((s) => (granted === (s.permission === 'granted') ? s : { ...s, permission: granted ? 'granted' : 'denied' }));
      if (granted) void scan();
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scan]);

  // Live updates while the app is open.
  useEffect(() => {
    if (!localView || state.permission !== 'granted') return;
    const sub = SmsReader.addSmsListener((sms) => {
      const parsed = parseSms(sms);
      if (!parsed) return;
      if (parsed.balance) allBalances.current = [...allBalances.current, parsed.balance];
      setState((s) => ({
        ...s,
        transactions: parsed.transaction ? dedupeTransactions([parsed.transaction, ...s.transactions]) : s.transactions,
        balances: latestBalances(allBalances.current),
        rawById: parsed.transaction ? { ...s.rawById, [parsed.transaction.id]: sms.body } : s.rawById,
      }));
    });
    return () => sub?.remove();
  }, [localView, state.permission]);

  return { ...state, scan, requestPermission };
}
