import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import * as SecureStore from 'expo-secure-store';
import * as Network from 'expo-network';
import { isFinancialSmsCandidate, type RawSms } from '@finobix/parsers';
import * as SmsReader from '../../modules/sms-reader';
import { ApiError, receiveSms } from './api';
import { store } from './store';

const TASK = 'finobix-financial-sms';
const CONSENT_KEY = 'finobix.smsImportConsent.v1';
const STATE_PREFIX = 'finobix.smsImport.v1.';
const BATCH_SIZE = 25;
const PAGE_SIZE = 100;
type Cursor = { date: number; id: string };
type Lane = 'history' | 'recent';

interface ImportState {
  email: string;
  started: number;
  history: Cursor | null;
  recent: Cursor;
  uploaded: number;
  status: string;
}

export function getImport(): ImportState | null {
  const active = SecureStore.getItem(CONSENT_KEY);
  if (!active) return null;
  const value = SecureStore.getItem(STATE_PREFIX + active);
  return value ? JSON.parse(value) : null;
}

function save(state: ImportState) {
  SecureStore.setItem(STATE_PREFIX + state.started, JSON.stringify(state));
}

async function hasNetwork() {
  const network = await Network.getNetworkStateAsync();
  return network.isConnected && network.isInternetReachable !== false;
}

export function historyStart(end: number) {
  const start = new Date(end);
  const month = start.getMonth();
  start.setFullYear(start.getFullYear() - 2);
  if (start.getMonth() !== month) start.setDate(0);
  return start.getTime();
}

let consentRevision = 0;
let registration = Promise.resolve();
let running: Promise<void> | undefined;
let uploadController: AbortController | undefined;

function updateRegistration(operation: () => Promise<void>) {
  const next = registration.then(operation);
  registration = next.catch(() => undefined);
  return next;
}

export async function enableImport(started: number) {
  if (getImport()) return;
  const revision = consentRevision;
  const session = store.getSession();
  if (!session) throw new Error('Sign in first.');
  if (!SmsReader.hasPermission() && await SmsReader.requestPermission() !== 'granted') {
    throw new Error('Allow SMS access in Android Settings to enable financial SMS uploads.');
  }
  const current = () => revision === consentRevision && store.getSession()?.accessToken === session.accessToken;
  await updateRegistration(async () => {
    if (!current() || getImport()) return;
    await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 15 });
    if (!current()) return;
    save({
      email: session.email,
      started,
      history: { date: historyStart(started), id: '0' },
      recent: { date: started + 1, id: '0' },
      uploaded: 0,
      status: 'Waiting to upload',
    });
    SecureStore.setItem(CONSENT_KEY, String(started));
  });
}

export async function disableImport() {
  consentRevision++;
  uploadController?.abort();
  const active = SecureStore.getItem(CONSENT_KEY);
  // A stale background run can save progress but cannot re-enable consent.
  SecureStore.setItem(CONSENT_KEY, '');
  await updateRegistration(async () => {
    if (await TaskManager.isTaskRegisteredAsync(TASK)) await BackgroundTask.unregisterTaskAsync(TASK);
  });
  if (active) await SecureStore.deleteItemAsync(STATE_PREFIX + active);
}

async function run(controller: AbortController) {
  const state = getImport();
  const session = store.getSession();
  if (!state || !session || session.email !== state.email) return;
  const current = () => getImport()?.started === state.started && store.getSession()?.accessToken === session.accessToken;
  const allowed = () => !controller.signal.aborted && current() && SmsReader.hasPermission();
  if (!SmsReader.hasPermission()) { await disableImport(); return; }
  if (Date.parse(session.expiresAt) <= Date.now()) { state.status = 'Sign in again to sync'; save(state); return; }
  const deviceId = store.getDeviceId();
  const deadline = Date.now() + 90_000;

  const batch = async (lane: Lane, end: number) => {
    let cursor = state[lane];
    if (!cursor) return false;
    const messages: RawSms[] = [];
    let done = false;
    while (messages.length < BATCH_SIZE && allowed() && Date.now() < deadline) {
      const page = await SmsReader.getPage(cursor.date, cursor.id, end, PAGE_SIZE);
      for (const row of page) {
        cursor = { date: row.date, id: row.id };
        const sms = { ...row, body: row.body.slice(0, 5000) };
        if (isFinancialSmsCandidate(row) && isFinancialSmsCandidate(sms)) messages.push(sms);
        if (messages.length === BATCH_SIZE) break;
      }
      if (page.length < PAGE_SIZE && messages.length < BATCH_SIZE) { done = true; break; }
    }
    if (!allowed()) return false;
    if (messages.length) {
      if (!done && messages.length < BATCH_SIZE) return false;
      const receipt = await receiveSms(session.accessToken, deviceId, messages, controller.signal);
      const acknowledged = new Set(receipt?.acknowledged);
      if (messages.some(m => !acknowledged.has(m.id))) throw new Error('The server did not confirm the full batch. Sync will retry.');
      if (!allowed()) return false;
      state.uploaded += messages.length;
    }
    if (lane === 'history') state.history = done ? null : cursor;
    else state.recent = cursor;
    state.status = state.history ? 'Importing history' : 'Background sync enabled';
    save(state);
    return !done;
  };

  // Also observe revocation when the UI and background task use separate JS runtimes.
  const guard = setInterval(() => { if (!allowed()) controller.abort(); }, 1000);
  try {
    const online = await hasNetwork();
    if (!allowed()) return;
    if (!online) {
      state.status = 'Waiting for network';
      save(state);
      return;
    }
    let recentPending = true;
    const end = Date.now();
    while (allowed() && Date.now() < deadline && (recentPending || state.history)) {
      if (recentPending) recentPending = await batch('recent', end);
      if (state.history && Date.now() < deadline) await batch('history', state.started);
    }
  } catch (error) {
    if (!allowed()) return;
    if (error instanceof ApiError && error.status === 401) {
      await disableImport();
      throw error;
    }
    const offline = await hasNetwork().then(online => online === false, () => false);
    if (!allowed()) return;
    state.status = offline ? 'Waiting for network' : error instanceof Error ? error.message : 'Upload interrupted';
    save(state);
    throw error;
  } finally {
    clearInterval(guard);
    if (current() && !SmsReader.hasPermission()) await disableImport();
  }
}

export function syncSms() {
  if (running) return running;
  const controller = new AbortController();
  uploadController = controller;
  running = run(controller).finally(() => { running = undefined; uploadController = undefined; });
  return running;
}

TaskManager.defineTask(TASK, async () => {
  try {
    await syncSms();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});
