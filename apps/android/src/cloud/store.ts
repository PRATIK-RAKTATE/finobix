import * as SecureStore from 'expo-secure-store';
import type { Session } from './api';

const KEYS = {
  session: 'finobix.session',
  skipped: 'finobix.loginSkipped',
  deviceId: 'finobix.deviceId',
  stats: 'finobix.uploadStats',
  watermark: 'finobix.uploadWatermark',
} as const;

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

  /** Upload history belongs to the signed-in account; reset it on sign-out. */
  async clearUploadState() {
    await Promise.all([SecureStore.deleteItemAsync(KEYS.stats), SecureStore.deleteItemAsync(KEYS.watermark)]);
  },
};
