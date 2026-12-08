import { beforeEach, expect, it, vi } from 'vitest';
import type { RawSms } from '@finobix/parsers';
import { enableImport, syncSms, getImport, disableImport, historyStart } from './sms-sync';

const mock = vi.hoisted(() => ({
  stored: new Map<string, string>(), permission: true, online: true, rows: [] as RawSms[], batches: [] as string[][],
  committed: new Set<string>(), loseReceipt: false, excludeReceipt: false, blockRequest: false,
  aborted: false, backgroundRun: null as (() => Promise<number>) | null,
}));
vi.mock('expo-secure-store', () => ({
  getItem: (key: string) => mock.stored.get(key),
  setItem: (key: string, value: string) => { mock.stored.set(key, value); },
  deleteItemAsync: async (key: string) => { mock.stored.delete(key); },
}));
vi.mock('expo-background-task', () => ({ registerTaskAsync: vi.fn(), unregisterTaskAsync: vi.fn(), BackgroundTaskResult: { Success: 1, Failed: 2 } }));
vi.mock('expo-task-manager', () => ({ defineTask: (_name: string, fn: () => Promise<number>) => { mock.backgroundRun = fn; }, isTaskRegisteredAsync: async () => true }));
vi.mock('expo-network', () => ({ getNetworkStateAsync: async () => ({ isConnected: mock.online }) }));
vi.mock('./store', () => ({ store: { getDeviceId: () => 'phone', getSession: () => ({
  email: 'test', accessToken: 'token', expiresAt: '2100-01-01',
}) } }));
vi.mock('../../modules/sms-reader', () => ({
  hasPermission: () => mock.permission,
  getPage: async (date: number, id: string, end: number, limit: number) => mock.rows.filter(row =>
    row.date <= end && (row.date > date || row.date === date && Number(row.id) > Number(id))).slice(0, limit),
}));
vi.mock('./api', () => ({
  ApiError: class extends Error {},
  receiveSms: async (_token: string, _device: string, rows: RawSms[], signal: AbortSignal) => {
    const ids = rows.map(row => row.id);
    mock.batches.push(ids);
    if (mock.blockRequest) {
      await new Promise<never>((_, reject) => signal.addEventListener('abort', () => {
        mock.aborted = true;
        reject(new Error('Request aborted'));
      }, { once: true }));
    }
    if (mock.excludeReceipt) return { acknowledged: [], excluded: ids };
    ids.forEach(id => mock.committed.add(id));
    if (mock.batches.length === 2 && mock.loseReceipt) {
      mock.loseReceipt = false;
      throw new Error('Lost receipt');
    }
    return { acknowledged: ids, excluded: [] };
  },
}));

beforeEach(() => {
  Object.assign(mock, {
    stored: new Map(), permission: true, online: true, rows: [], batches: [], committed: new Set(),
    loseReceipt: false, excludeReceipt: false, blockRequest: false, aborted: false,
  });
});

it('resumes a two-year import across a lost receipt, equal timestamps and offline sync', async () => {
  mock.loseReceipt = true;
  const end = Date.now() - 1000;
  const row = { date: historyStart(end), address: 'VM-HDFCBK', body: 'Your account statement is ready' };
  mock.rows.push({ ...row, id: '0', date: row.date - 1 });
  for (let i = 1; i <= 51; i++) mock.rows.push({ ...row, id: String(i) });
  mock.rows.push({ ...row, id: '52', body: 'OTP 123456 for Rs 250' }, { ...row, id: '53', address: '+919000000000' });
  await enableImport(end);
  await expect(syncSms()).rejects.toThrow('Lost receipt');
  expect(getImport()?.uploaded).toBe(25);
  vi.resetModules();
  await import('./sms-sync');
  mock.online = false;
  expect(await mock.backgroundRun?.()).toBe(1);
  expect(getImport()?.status).toBe('Waiting for network');
  mock.online = true;
  expect(await mock.backgroundRun?.()).toBe(1);
  expect(mock.batches.map(batch => batch.length)).toEqual([25, 25, 25, 1]);
  expect(mock.batches[1]).toEqual(mock.batches[2]);
  expect(mock.committed.size).toBe(51);
  expect(getImport()?.history).toBeNull();
  mock.rows.push({ ...row, id: '54', date: end + 1 });
  await syncSms();
  expect(getImport()?.uploaded).toBe(52);
  mock.permission = false;
  await syncSms();
  expect(getImport()).toBeNull();
  mock.permission = true;
  await enableImport(Date.now());
  await disableImport();
  await syncSms();
  expect(getImport()).toBeNull();
});

it('keeps the cursor when the server excludes a message the phone marked eligible', async () => {
  const end = Date.now();
  mock.rows.push({ id: '1', date: end, address: 'VM-HDFCBK', body: 'Rs 250 debited from A/c XX4321' });
  mock.excludeReceipt = true;
  await enableImport(end);
  const cursor = getImport()?.history;
  await expect(syncSms()).rejects.toThrow('did not confirm the full batch');
  expect(getImport()?.history).toEqual(cursor);
  expect(getImport()?.uploaded).toBe(0);
  mock.excludeReceipt = false;
  await syncSms();
  expect(mock.batches).toEqual([['1'], ['1']]);
  expect(getImport()?.uploaded).toBe(1);
});

it('aborts an in-flight upload when consent is withdrawn', async () => {
  const end = Date.now();
  mock.rows.push({ id: '1', date: end, address: 'VM-HDFCBK', body: 'Rs 250 debited from A/c XX4321' });
  mock.blockRequest = true;
  await enableImport(end);
  const uploading = syncSms();
  await vi.waitFor(() => expect(mock.batches).toEqual([['1']]));
  const progressKey = `finobix.smsImport.v1.${end}`;
  const progress = mock.stored.get(progressKey)!;
  await disableImport();
  await uploading;
  mock.stored.set(progressKey, progress);
  expect(mock.aborted).toBe(true);
  expect(mock.committed.size).toBe(0);
  expect(getImport()).toBeNull();
});
