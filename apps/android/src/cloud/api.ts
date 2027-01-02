import { File } from 'expo-file-system';
import { downloadReceipt } from './receipt-cache';
import { Platform } from 'react-native';
import type { RawSms } from '@finobix/parsers';
import type { ItrDocumentDto, AccountKind, PaymentChannel, TransactionDirection, TransactionSource } from '@finobix/contracts';

/**
 * Finobix server base URL, e.g. "https://finobix-api.k9arobix.com". Set
 * EXPO_PUBLIC_API_URL in apps/android/.env before building; Expo inlines it
 * into the bundle. Empty means this build has no server and can't sign in.
 */
const configuredUrl = (process.env.EXPO_PUBLIC_API_URL ?? '').trim().replace(/\/+$/, '');
export const API_URL = __DEV__ || /^https:\/\//i.test(configuredUrl) ? configuredUrl : '';

const TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 90_000;

export interface Session {
  accessToken: string;
  expiresAt: string;
  email: string;
  name: string | null;
}

export interface FieldError {
  pointer?: string;
  code?: string;
  message?: string;
  detail?: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    /** HTTP status, or 0 when the server could not be reached. */
    readonly status: number,
    readonly code: string | null = null,
    readonly fieldErrors: FieldError[] = [],
  ) {
    super(message);
  }
}

interface RequestInit_ {
  method: string;
  body?: unknown;
  /** Multipart body; sent instead of `body`. */
  form?: FormData;
  token?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/** Sends a request and returns the whole `{ data, meta }` envelope. */
async function send<T>(path: string, init: RequestInit_): Promise<{ data: T; meta: Record<string, unknown> | null }> {
  if (!API_URL) throw new ApiError('No server address is set in this build.', 0);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  init.signal?.addEventListener('abort', cancel);
  if (init.signal?.aborted) cancel();
  const timer = setTimeout(() => controller.abort(), init.form ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS);
  let res: Response;
  let text: string;
  try {
    res = await fetch(API_URL + path, {
      method: init.method,
      headers: {
        Accept: 'application/json',
        // For multipart, fetch sets Content-Type with the boundary itself.
        ...(init.body !== undefined && !init.form ? { 'Content-Type': 'application/json' } : {}),
        ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
        ...init.headers,
      },
      body: init.form ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
      signal: controller.signal,
    });
    text = await res.text().catch(error => {
      if (!res.ok) return '';
      throw error;
    });
  } catch (e) {
    const aborted = e instanceof Error && e.name === 'AbortError';
    throw new ApiError(aborted ? 'The server took too long to respond.' : `Couldn't reach the server (${API_URL}).`, 0);
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', cancel);
  }

  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // Non-JSON body (proxy error page etc.), handled below.
  }
  if (!res.ok) {
    // Server errors are RFC 9457 problem+json: { title, detail, code, errors? }.
    const p = (json ?? {}) as { detail?: string; title?: string; code?: string; errors?: FieldError[] };
    const first = p.errors?.[0];
    const detail = first?.message ?? first?.detail ?? p.detail ?? p.title ?? `Request failed (HTTP ${res.status}).`;
    throw new ApiError(detail, res.status, p.code ?? null, p.errors ?? []);
  }
  // 204 No Content (e.g. logout) has no body.
  if (json === null) return { data: undefined as T, meta: null };
  const env = json as { data: T; meta?: Record<string, unknown> };
  return { data: env.data, meta: env.meta ?? null };
}

async function request<T>(path: string, init: RequestInit_): Promise<T> {
  return (await send<T>(path, init)).data;
}

function deviceName(): string | undefined {
  const c = Platform.constants as { Model?: string; Manufacturer?: string };
  const name = [c.Manufacturer, c.Model].filter(Boolean).join(' ').slice(0, 80);
  return name || undefined;
}

interface AuthResponse {
  user: { email: string; name: string | null };
  accessToken: string;
  expiresAt: string;
}

function toSession(r: AuthResponse): Session {
  return { accessToken: r.accessToken, expiresAt: r.expiresAt, email: r.user.email, name: r.user.name ?? null };
}

export async function login(email: string, password: string): Promise<Session> {
  const r = await request<AuthResponse>('/v1/auth/login', {
    method: 'POST',
    body: { email, password, client: 'android', deviceName: deviceName() },
  });
  return toSession(r);
}

export async function register(email: string, password: string, name?: string): Promise<Session> {
  const r = await request<AuthResponse>('/v1/auth/register', {
    method: 'POST',
    body: { email, password, ...(name ? { name } : {}) },
  });
  return toSession(r);
}

export async function logout(token: string): Promise<void> {
  await request<void>('/v1/auth/logout', { method: 'POST', token });
}

export function receiveSms(token: string, deviceId: string, messages: RawSms[], signal: AbortSignal) {
  return request<{ acknowledged: string[]; excluded: string[] }>('/v1/sms/receipts', {
    method: 'POST', token, body: { deviceId, messages }, signal,
  });
}

// ── Finance API ─────────────────────────────────────────────────────────────

/** Mirrors toApi() in apps/server/src/finance/transactions.service.ts. */
/** Integer minor units of another currency, e.g. USD 6.45 = { amountMinor: 645, decimals: 2 }. */
export interface ForeignAmount {
  currency: string;
  amountMinor: number;
  decimals: number;
}

export interface ApiTransaction {
  id: string;
  source: TransactionSource;
  direction: TransactionDirection;
  amountPaise: number;
  currency: 'INR';
  /** Set for foreign payments; `amountPaise` is 0 until the user enters the rupee amount. Absent on older servers. */
  foreignAmount?: ForeignAmount | null;
  occurredAt: string;
  institution: string | null;
  accountKind: AccountKind;
  accountLast4: string | null;
  channel: PaymentChannel;
  counterparty: string | null;
  reference: string | null;
  balancePaise: number | null;
  categoryId: string;
  categorySource: string;
  status: 'confirmed' | 'needs_review';
  note: string | null;
  captureId: string | null;
  /** Absent on older servers, like the fields below. */
  link?: { transactionId: string; kind: 'self_transfer' | 'possible_reversal' } | null;
  refundOf?: string | null;
  /** Confirmed without the user; can be taken back. */
  confirmedBy?: 'auto' | 'sources' | 'statement' | null;
  notOnStatement?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Pagination {
  limit: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface Page<T> {
  items: T[];
  pagination: Pagination;
}

export interface TransactionQuery {
  limit?: number;
  cursor?: string;
  /** ISO date or date-time; `to` is exclusive. */
  from?: string;
  to?: string;
  direction?: TransactionDirection;
  categoryId?: string;
  source?: TransactionSource;
  status?: 'confirmed' | 'needs_review';
  search?: string;
}

export interface NewTransaction {
  direction: TransactionDirection;
  amountPaise: number;
  occurredAt: string;
  categoryId?: string;
  counterparty?: string | null;
  note?: string | null;
}

export interface TransactionPatch {
  categoryId?: string;
  note?: string | null;
  counterparty?: string | null;
  /** Only for manual entries, payments AI read or that are not confirmed, and foreign payments. */
  direction?: TransactionDirection;
  amountPaise?: number;
  occurredAt?: string;
  /** needs_review only takes back an automatic confirmation. */
  status?: 'confirmed' | 'needs_review';
}

export interface ApiBalance {
  institution: string | null;
  accountKind: AccountKind;
  accountLast4: string | null;
  balancePaise: number;
  reportedAt: string;
  source: TransactionSource;
}

export interface ApiSummary {
  spentPaise: number;
  receivedPaise: number;
  count: number;
  byCategory: { categoryId: string; spentPaise: number; count: number }[];
}

export interface ApiCategory {
  id: string;
  label: string;
}

export type CaptureStatus = 'pending' | 'processing' | 'done' | 'no_transaction' | 'failed';

/** Mirrors captureToApi() in apps/server/src/finance/captures.service.ts. */
export interface ApiCapture {
  id: string;
  kind: 'image' | 'text';
  status: CaptureStatus;
  text: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  note: string | null;
  error: string | null;
  transactionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ImageFile {
  uri: string;
  /** e.g. "image/jpeg". */
  type: string;
  name: string;
}

/** Random UUID v4 for Idempotency-Key headers (not a secret, so Math.random is fine). */
export function newIdempotencyKey(): string {
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) out += '-';
    else if (i === 14) out += '4';
    else if (i === 19) out += hex[(Math.random() * 4) | 8];
    else out += hex[(Math.random() * 16) | 0];
  }
  return out;
}

function queryString(q: object): string {
  const parts = Object.entries(q)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

export function getCategories(): Promise<ApiCategory[]> {
  return request<ApiCategory[]>('/v1/categories', { method: 'GET' });
}

/**
 * Authenticated finance calls. `getToken` reads the current session;
 * `onUnauthorized` runs on any 401 so the app can sign out locally.
 */
export function createClient(getToken: () => string | null, onUnauthorized: () => void) {
  async function authed<T>(path: string, init: Omit<RequestInit_, 'token'>): Promise<{ data: T; meta: Record<string, unknown> | null }> {
    const token = getToken();
    if (!token) {
      onUnauthorized();
      throw new ApiError('You are signed out.', 401, 'AUTHENTICATION_REQUIRED');
    }
    try {
      return await send<T>(path, { ...init, token });
    } catch (e) {
      // A wrong password (change password / delete account) is also 401; it must not sign the user out.
      if (e instanceof ApiError && e.status === 401 && e.code !== 'INVALID_CREDENTIALS' && getToken() === token) onUnauthorized();
      throw e;
    }
  }
  const data = async <T>(path: string, init: Omit<RequestInit_, 'token'>) => (await authed<T>(path, init)).data;

  return {
    async listTransactions(q: TransactionQuery = {}): Promise<Page<ApiTransaction>> {
      const { data: items, meta } = await authed<ApiTransaction[]>(`/v1/transactions${queryString(q)}`, { method: 'GET' });
      const pagination = (meta?.pagination as Pagination | undefined) ?? { limit: items.length, hasMore: false, nextCursor: null };
      return { items, pagination };
    },
    getTransaction: (id: string) => data<ApiTransaction>(`/v1/transactions/${encodeURIComponent(id)}`, { method: 'GET' }),
    createTransaction: (body: NewTransaction, idempotencyKey: string) =>
      data<ApiTransaction>('/v1/transactions', { method: 'POST', body, headers: { 'Idempotency-Key': idempotencyKey } }),
    updateTransaction: (id: string, patch: TransactionPatch) =>
      data<ApiTransaction>(`/v1/transactions/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
    deleteTransaction: (id: string) => data<void>(`/v1/transactions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    balances: () => data<ApiBalance[]>('/v1/balances', { method: 'GET' }),
    summary: (from?: string, to?: string) => data<ApiSummary>(`/v1/summary${queryString({ from, to })}`, { method: 'GET' }),
    categories: getCategories,
    itrDocuments: () => data<ItrDocumentDto[]>('/v1/itr/documents?limit=50', { method: 'GET' }),
    uploadItrDocuments(files: ImageFile[], fy: string) {
      const form = new FormData();
      form.append('fy', fy);
      for (const file of files) form.append('files', file as unknown as Blob);
      return data<ItrDocumentDto[]>('/v1/itr/documents', { method: 'POST', form });
    },
    captureText: (text: string, note: string | undefined, idempotencyKey: string) =>
      data<ApiCapture>('/v1/captures/text', {
        method: 'POST',
        body: note ? { text, note } : { text },
        headers: { 'Idempotency-Key': idempotencyKey },
      }),
    captureImage(file: ImageFile, note: string | undefined, idempotencyKey: string) {
      const form = new FormData();
      // React Native's FormData takes { uri, name, type } for files.
      form.append('file', file as unknown as Blob);
      if (note) form.append('note', note);
      return data<ApiCapture>('/v1/captures/image', { method: 'POST', form, headers: { 'Idempotency-Key': idempotencyKey } });
    },
    async captureImageUri(id: string) {
      const token = getToken();
      if (!token || !API_URL) throw new ApiError('Image unavailable.', 401);
      const path = `/v1/captures/${encodeURIComponent(id)}/image`;
      const result = await downloadReceipt(API_URL + path, token, newIdempotencyKey());
      if (getToken() !== token) {
        const file = new File(result.uri);
        if (file.exists) file.delete();
        throw new ApiError('Image unavailable.', 401);
      }
      if (result.status === 401) onUnauthorized();
      if (result.status !== 200) throw new ApiError('Image unavailable.', result.status);
      return result.uri;
    },
    getCapture: (id: string) => data<ApiCapture>(`/v1/captures/${encodeURIComponent(id)}`, { method: 'GET' }),
    changePassword: (currentPassword: string, newPassword: string) =>
      data<void>('/v1/me/password', { method: 'POST', body: { currentPassword, newPassword } }),
    /** Everything the server holds for this account (no secrets). */
    exportData: () => data<Record<string, unknown>>('/v1/me/export', { method: 'GET' }),
    deleteAccount: (password: string) => data<void>('/v1/me', { method: 'DELETE', body: { password } }),
  };
}

export type ApiClient = ReturnType<typeof createClient>;
