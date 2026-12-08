import { PermissionsAndroid, Platform } from 'react-native';
import { NativeModule, requireOptionalNativeModule, type EventSubscription } from 'expo';
import type { RawSms } from '@finobix/parsers';

type SmsReaderEvents = {
  onSmsReceived: (sms: RawSms) => void;
};

declare class SmsReaderNativeModule extends NativeModule<SmsReaderEvents> {
  getPage(date: number, id: string, end: number, limit: number): Promise<RawSms[]>;
  hasPermission(): boolean;
  getMessages(sinceMillis: number, limit: number, oldestFirst: boolean): Promise<RawSms[]>;
}

// Optional so the JS bundle still loads where the native module is absent
// (e.g. Expo Go); callers check `isAvailable`.
const native = Platform.OS === 'android' ? requireOptionalNativeModule<SmsReaderNativeModule>('SmsReader') : null;

export const isAvailable = native !== null;

export type PermissionResult = 'granted' | 'denied' | 'blocked';

/** Asks for READ_SMS and RECEIVE_SMS. "blocked" means the user chose "Don't ask again". */
export async function requestPermission(): Promise<PermissionResult> {
  if (!native) return 'denied';
  const result = await PermissionsAndroid.requestMultiple([
    PermissionsAndroid.PERMISSIONS.READ_SMS,
    PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,
  ]);
  const read = result[PermissionsAndroid.PERMISSIONS.READ_SMS];
  if (read === PermissionsAndroid.RESULTS.GRANTED) return 'granted';
  if (read === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) return 'blocked';
  return 'denied';
}

export function hasPermission(): boolean {
  return native?.hasPermission() ?? false;
}

/** Business-sender SMS received after `sinceMillis`, newest first (or oldest first), at most `limit`. */
export function getMessages(sinceMillis: number, limit = 5000, oldestFirst = false): Promise<RawSms[]> {
  if (!native) return Promise.resolve([]);
  return native.getMessages(sinceMillis, limit, oldestFirst);
}

export function getPage(date: number, id: string, end: number, limit: number): Promise<RawSms[]> {
  if (!native) throw new Error('SMS inbox unavailable');
  return native.getPage(date, id, end, limit);
}

/** Called for each business-sender SMS that arrives while the app is open. */
export function addSmsListener(listener: (sms: RawSms) => void): EventSubscription | null {
  return native?.addListener('onSmsReceived', listener) ?? null;
}
