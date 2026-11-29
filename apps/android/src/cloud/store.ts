import * as SecureStore from 'expo-secure-store';
import type { IngestResult, Session } from './api';

/** Cumulative upload counters, as reported by the server for every accepted batch. */
export interface UploadStats {
  /** Messages the server accepted (sum of `received`). */
  sent: number;
  transactions: number;
  alreadyReceived: number;
  duplicates: number;
  ignored: number;
  queuedForAi: number;
  /** Successful /v1/sms/batch calls. */
  batches: number;
  /** Messages in batches that failed (network or server error). Retried on the next sync. */
  failedAttempts: number;
  lastSyncAt: string | null;
  lastBatch: (IngestResult & { at: string }) | null;
  lastError: { message: string; at: string } | null;
  /** Messages kept on the phone because they were OTPs or had no amount. */
  filteredOnDevice: number;
}

export const emptyStats: UploadStats = {
  sent: 0,
  transactions: 0,
  alreadyReceived: 0,
  duplicates: 0,
  ignored: 0,
  queuedForAi: 0,
  batches: 0,
  failedAttempts: 0,
  lastSyncAt: null,
  lastBatch: null,
  lastError: null,
  filteredOnDevice: 0,
};

const KEYS = {
  session: 'finobix.session',
  skipped: 'finobix.loginSkipped',
  deviceId: 'finobix.deviceId',
  stats: 'finobix.uploadStats',
  watermark: 'finobix.uploadWatermark',
  filterVersion: 'finobix.smsFilterVersion',
} as const;

/**
 * Bump when the phone starts accepting SMS it used to skip, so the next sync
 * re-reads the whole lookback window once. The server skips messages it already has.
 * 2: bank alerts sent from a plain mobile number.
 */
export const SMS_FILTER_VERSION = 2;

function readJson<T>(key: string): T | null {
  const raw = SecureStore.getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export const store = {
  getSession: () => readJson<Session>(KEYS.session),
  setSession: (s: Session | null) =>
    s ? SecureStore.setItemAsync(KEYS.session, JSON.stringify(s)) : SecureStore.deleteItemAsync(KEYS.session),

  getSkipped: () => SecureStore.getItem(KEYS.skipped) === '1',
  setSkipped: (v: boolean) => (v ? SecureStore.setItemAsync(KEYS.skipped, '1') : SecureStore.deleteItemAsync(KEYS.skipped)),

  /** Stable per-install id sent with each batch; the server keys SMS ids by it. */
  getDeviceId(): string {
    const existing = SecureStore.getItem(KEYS.deviceId);
    if (existing) return existing;
    const id = `and-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    SecureStore.setItem(KEYS.deviceId, id);
    return id;
  },

  getStats: (): UploadStats => ({ ...emptyStats, ...readJson<UploadStats>(KEYS.stats) }),
  setStats: (s: UploadStats) => SecureStore.setItemAsync(KEYS.stats, JSON.stringify(s)),

  /** Received time (epoch ms) of the newest SMS the server has accepted. */
  getWatermark: () => Number(SecureStore.getItem(KEYS.watermark) ?? 0) || 0,
  setWatermark: (ms: number) => SecureStore.setItemAsync(KEYS.watermark, String(ms)),

  /** Resets the upload point once when the SMS filter widened (see SMS_FILTER_VERSION). */
  async applyFilterVersion(): Promise<void> {
    if (Number(SecureStore.getItem(KEYS.filterVersion) ?? 1) >= SMS_FILTER_VERSION) return;
    await SecureStore.deleteItemAsync(KEYS.watermark);
    await SecureStore.setItemAsync(KEYS.filterVersion, String(SMS_FILTER_VERSION));
  },

  /** Upload history belongs to the signed-in account; reset it on sign-out. */
  async clearUploadState() {
    await Promise.all([SecureStore.deleteItemAsync(KEYS.stats), SecureStore.deleteItemAsync(KEYS.watermark)]);
  },
};
