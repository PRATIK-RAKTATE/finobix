import type { AccountKind, PaymentChannel, TransactionDirection, TransactionSource } from '@finobix/contracts';

/** statement: a payment the user added from a bank statement. */
export type ApiTransactionSource = TransactionSource | 'statement';
export interface ForeignAmount { currency: string; amountMinor: number; decimals: number }

const DEFAULT_API_URL = 'http://localhost:4000';
const TOKEN_STORAGE_KEY = 'finobix_access_token';

export const API_BASE_URL = (import.meta.env.VITE_API_URL || DEFAULT_API_URL).replace(/\/+$/, '');

const UNREACHABLE = 'Could not reach Finobix. Check your internet connection and try again.';

let memoryToken: string | null = readStoredToken();
let onUnauthorizedHandler: (() => void) | null = null;

function readStoredToken(): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(TOKEN_STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

export function getToken(): string | null {
  return memoryToken;
}

export function setToken(token: string | null): void {
  memoryToken = token;
  try {
    if (typeof window !== 'undefined') {
      if (token) {
        window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
      } else {
        window.localStorage.removeItem(TOKEN_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage quota / privacy mode errors; memoryToken still works.
  }
}

export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorizedHandler = handler;
}

// ─── API Types ──────────────────────────────────────────────────────────────

export interface UserProfile {
  id: string;
  email: string;
  name: string | null;
  createdAt: string;
  /** Can edit AI prompts and categories (server ADMIN_EMAILS). */
  isAdmin?: boolean;
}

export interface ApiCategoryOption {
  id: string;
  label: string;
  description?: string | null;
  builtIn?: boolean;
}

export interface AiCategorySetting {
  id: string;
  label: string;
  description: string | null;
  enabled: boolean;
  builtIn: boolean;
}

export interface AiPrompts {
  extraction: string;
  categorize: string;
}

export interface AiSettings {
  version: number;
  prompts: AiPrompts;
  categories: AiCategorySetting[];
  aiCategorization: boolean;
  aiMode: 'paid' | 'free';
  updatedAt: string | null;
  updatedBy: string | null;
}

/** Paid or free AI models for every user, and how the free ones are doing. */
export interface AiModeView {
  mode: 'paid' | 'free';
  updatedAt: string | null;
  updatedBy: string | null;
  /** AI work not done yet, for all users. */
  waiting: number;
  free: {
    /** False while no free, private model is offered for sorting or for reading. */
    ready: boolean;
    requestsLeftToday: number | null;
    requestsPerDay: number | null;
    models: { job: FreeAiJob; id: string; state: 'ready' | 'not_tested' | 'unavailable' }[];
    resting: { job: FreeAiJob; reason: string }[];
    availableToTest: string[];
  };
}
export type FreeAiJob = 'decision' | 'text' | 'vision';

export interface AiSettingsView {
  current: AiSettings;
  defaults: { prompts: AiPrompts; categories: AiCategorySetting[] };
  placeholder: string;
  rendered: AiPrompts;
  aiCategorizationWarning: string;
}

export interface AuthResponse {
  user: UserProfile;
  accessToken: string;
  tokenType?: string;
  expiresAt: string;
}

export interface ApiTransaction {
  id: string;
  source: ApiTransactionSource;
  direction: TransactionDirection;
  amountPaise: number;
  currency: 'INR';
  occurredAt: string;
  institution: string | null;
  accountKind: AccountKind;
  accountLast4: string | null;
  channel: PaymentChannel;
  counterparty: string | null;
  reference: string | null;
  balancePaise: number | null;
  categoryId: string;
  categorySource: 'rule' | 'ai' | 'user';
  status: 'confirmed' | 'needs_review';
  note: string | null;
  captureId: string | null;
  /** Set for foreign payments; `amountPaise` is 0 until the rupee amount is known. */
  foreignAmount: ForeignAmount | null;
  /** The other side of the same money. */
  link: { transactionId: string; kind: 'self_transfer' | 'possible_reversal' } | null;
  /** The purchase this credit pays back. */
  refundOf: string | null;
  /** Confirmed without the user; can be taken back. */
  /** auto: read by AI and counted at once; its details can still be edited. */
  confirmedBy: 'auto' | 'sources' | 'statement' | null;
  onStatement: boolean;
  notOnStatement: boolean;
  /** Only in search results: the match is in a PDF attached to the payment's email. */
  foundInPdf?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PaginationMeta {
  limit: number;
  hasMore: boolean;
  nextCursor: string | null;
  /** Number of matches; only for a search. */
  total?: number;
  /** Nothing matched the search; these come close to it. */
  similar?: boolean;
}

export interface ApiBalance {
  institution: string;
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
  /** Already taken off spentPaise. */
  refundedPaise: number;
  /** Between the user's own accounts; in neither total. */
  transferredPaise: number;
  /** Debits waiting for review; not in spentPaise. */
  waitingPaise: number;
  waitingCount: number;
  /** Foreign payments without a rupee amount; in no rupee total. */
  foreign: (ForeignAmount & { direction: TransactionDirection; count: number })[];
}

export type CaptureStatus = 'pending' | 'processing' | 'done' | 'no_transaction' | 'failed';

export interface ApiCapture {
  id: string;
  kind: 'text' | 'image';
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

export interface ApiEmailAccount {
  id: string;
  email: string;
  displayName: string | null;
  status: string;
  syncStatus: 'idle' | 'syncing' | 'error' | string;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  /** The latest sync run only: messages read from Gmail, transactions saved, emails sent to AI. */
  lastSyncResult: { scanned?: number; transactions?: number; queuedForAi?: number } | null;
  /** How far back the mailbox has been read. Older servers may omit it. */
  syncProgress?: {
    /** Mail is read from this date onwards, never earlier. */
    from: string;
    /** Mail up to here has been read; null until the first pass finishes a window. */
    syncedThrough: string | null;
    /** Messages Gmail would not return; retried on every run. */
    failedMessages: number;
  };
  createdAt: string;
}

export type EmailStatus = 'parsed' | 'duplicate' | 'ignored' | 'pending_ai' | 'ai_done' | 'failed';

export interface EmailCounts {
  total: number;
  parsed: number;
  duplicate: number;
  ignored: number;
  pending_ai: number;
  ai_done: number;
  failed: number;
}

export interface ApiEmailTransaction {
  id: string;
  direction: TransactionDirection;
  amountPaise: number;
  currency: 'INR';
  foreignAmount: ForeignAmount | null;
  counterparty: string | null;
  categoryId: string;
  status: 'confirmed' | 'needs_review';
}

export interface ApiEmail {
  id: string;
  sender: string;
  subject: string | null;
  receivedAt: string;
  status: EmailStatus;
  attempts: number;
  error: string | null;
  aiCallId: string | null;
  transaction: ApiEmailTransaction | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiEmailDetail extends ApiEmail {
  body: string;
}

export type AiCallKind =
  | 'capture_text'
  | 'capture_image'
  | 'sms'
  | 'email'
  | 'categorize'
  | 'itr_extract'
  | 'itr_statement'
  | 'itr_tiebreak'
  | 'mail_classify'
  | 'mail_extract';

export interface ApiAiCall {
  id: string;
  /** Same id as in the Brainer console. */
  requestId: string;
  kind: AiCallKind;
  subjectType: 'capture' | 'raw_message' | 'transaction';
  subjectId: string;
  capability: 'decisions' | 'vision';
  tier: string;
  status: 'success' | 'error';
  errorCode: string | null;
  errorMessage: string | null;
  model: string | null;
  provider: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  latencyMs: number;
  createdAt: string;
}

export interface ApiAiCallDetail extends ApiAiCall {
  input: unknown;
  output: { text: string | null; decision: unknown; finishReason: string | null } | null;
  outcome: { summary: string; transactionId: string | null };
}

export interface ApiAiSummary {
  /** AI has stopped until the developer adds credits. */
  creditsExhausted: boolean;
  calls: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  byKind: { kind: AiCallKind; calls: number; errors: number; inputTokens: number; outputTokens: number; costUsd: number | null; avgLatencyMs: number }[];
}

export interface ApiAccountOption {
  institution: string | null;
  accountKind: AccountKind;
  accountLast4: string | null;
}

export interface ApiCategoryRule {
  id: string;
  matchValue: string;
  categoryId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProblemFieldError {
  pointer: string;
  code: string;
  message: string;
}

export interface ProblemDetails {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  code?: string;
  requestId?: string;
  errors?: ProblemFieldError[];
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly detail: string;
  readonly errors: ProblemFieldError[];
  readonly fieldErrors: Record<string, string>;

  constructor(status: number, problem: ProblemDetails) {
    const title = problem.title ?? `Request failed (${status})`;
    const detail = problem.detail ?? title;
    super(detail);
    this.status = status;
    this.code = problem.code ?? 'INTERNAL_SERVER_ERROR';
    this.title = title;
    this.detail = detail;
    this.errors = problem.errors ?? [];
    this.fieldErrors = {};
    for (const err of this.errors) {
      const key = err.pointer.replace(/^\//, '').split('/')[0] || '_form';
      if (!this.fieldErrors[key]) {
        this.fieldErrors[key] = err.message;
      }
    }
  }
}

export interface Envelope<T> {
  data: T;
  meta?: {
    pagination?: PaginationMeta;
    counts?: EmailCounts;
  };
}

interface RequestOptions extends RequestInit {
  auth?: boolean;
  skipUnauthorizedRedirect?: boolean;
}

async function parseErrorResponse(res: Response): Promise<ApiClientError> {
  let problem: ProblemDetails = {};
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('json')) {
    try {
      problem = (await res.json()) as ProblemDetails;
    } catch {
      problem = {};
    }
  }
  return new ApiClientError(res.status, problem);
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<Envelope<T>> {
  const { auth = true, skipUnauthorizedRedirect = false, headers, ...init } = options;
  const reqHeaders = new Headers(headers);
  if (!reqHeaders.has('Accept')) {
    reqHeaders.set('Accept', 'application/json, application/problem+json');
  }
  if (init.body && !(init.body instanceof FormData) && !reqHeaders.has('Content-Type')) {
    reqHeaders.set('Content-Type', 'application/json');
  }
  const token = getToken();
  if (auth) {
    if (token) {
      reqHeaders.set('Authorization', `Bearer ${token}`);
    }
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: reqHeaders,
    });
  } catch {
    throw new ApiClientError(0, {
      code: 'NETWORK_ERROR',
      title: 'Unable to reach server',
      detail: UNREACHABLE,
    });
  }

  if (!res.ok) {
    const error = await parseErrorResponse(res);
    // Only a missing/expired session signs the user out. A wrong password on
    // change-password or delete-account is also 401 (INVALID_CREDENTIALS).
    // A late answer to a request of an earlier session must not end the new one.
    if (res.status === 401 && auth && token === getToken() && !skipUnauthorizedRedirect && error.code !== 'INVALID_CREDENTIALS') {
      setToken(null);
      onUnauthorizedHandler?.();
    }
    throw error;
  }

  if (res.status === 204) {
    return { data: undefined as T };
  }

  return (await res.json()) as Envelope<T>;
}

/** GET an authenticated binary resource (file previews, ZIP exports). */
export async function requestBlob(path: string): Promise<{ blob: Blob; filename: string | null }> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  } catch {
    throw new ApiClientError(0, { code: 'NETWORK_ERROR', title: 'Unable to reach server', detail: UNREACHABLE });
  }
  if (res.status === 401) {
    setToken(null);
    onUnauthorizedHandler?.();
  }
  if (!res.ok) throw await parseErrorResponse(res);
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(disposition);
  const filename = match ? decodeURIComponent(match[1] ?? match[2] ?? '') || null : null;
  return { blob: await res.blob(), filename };
}

// ─── Endpoint Methods ───────────────────────────────────────────────────────

export const api = {
  async register(input: { email: string; password: string; name?: string }): Promise<AuthResponse> {
    const payload: { email: string; password: string; name?: string } = {
      email: input.email,
      password: input.password,
    };
    if (input.name && input.name.trim()) {
      payload.name = input.name.trim();
    }
    const res = await request<AuthResponse>('/v1/auth/register', {
      method: 'POST',
      auth: false,
      body: JSON.stringify(payload),
    });
    return res.data;
  },

  async login(input: { email: string; password: string }): Promise<AuthResponse> {
    const res = await request<AuthResponse>('/v1/auth/login', {
      method: 'POST',
      auth: false,
      skipUnauthorizedRedirect: true,
      body: JSON.stringify({
        email: input.email,
        password: input.password,
        client: 'web',
      }),
    });
    return res.data;
  },

  async logout(): Promise<void> {
    await request<void>('/v1/auth/logout', { method: 'POST', skipUnauthorizedRedirect: true });
  },

  async getMe(signal?: AbortSignal): Promise<UserProfile> {
    const res = await request<UserProfile>('/v1/me', { signal });
    return res.data;
  },

  async changePassword(input: { currentPassword: string; newPassword: string }): Promise<void> {
    await request<void>('/v1/me/password', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async exportData(): Promise<Record<string, unknown>> {
    const res = await request<Record<string, unknown>>('/v1/me/export');
    return res.data;
  },

  async deleteAccount(password: string): Promise<void> {
    await request<void>('/v1/me', {
      method: 'DELETE',
      body: JSON.stringify({ password }),
    });
  },

  async getTransactions(params: {
    limit?: number;
    cursor?: string;
    from?: string;
    to?: string;
    direction?: TransactionDirection;
    categoryId?: string;
    source?: ApiTransactionSource;
    status?: 'confirmed' | 'needs_review';
    search?: string;
    institution?: string;
    accountLast4?: string;
  }, signal?: AbortSignal): Promise<{ items: ApiTransaction[]; pagination: PaginationMeta }> {
    const sp = new URLSearchParams();
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.cursor) sp.set('cursor', params.cursor);
    if (params.from) sp.set('from', params.from);
    if (params.to) sp.set('to', params.to);
    if (params.direction) sp.set('direction', params.direction);
    if (params.categoryId) sp.set('categoryId', params.categoryId);
    if (params.source) sp.set('source', params.source);
    if (params.status) sp.set('status', params.status);
    if (params.search && params.search.trim()) sp.set('search', params.search.trim());
    if (params.institution) sp.set('institution', params.institution);
    if (params.accountLast4) sp.set('accountLast4', params.accountLast4);

    const qs = sp.toString();
    const res = await request<ApiTransaction[]>(`/v1/transactions${qs ? `?${qs}` : ''}`, { signal });
    return {
      items: res.data,
      pagination: res.meta?.pagination ?? { limit: params.limit ?? 50, hasMore: false, nextCursor: null },
    };
  },

  async getTransaction(id: string): Promise<ApiTransaction> {
    const res = await request<ApiTransaction>(`/v1/transactions/${encodeURIComponent(id)}`);
    return res.data;
  },

  async createTransaction(
    input: {
      direction: TransactionDirection;
      amountPaise: number;
      occurredAt: string;
      categoryId?: string;
      counterparty?: string | null;
      note?: string | null;
      channel?: PaymentChannel;
      accountKind?: AccountKind;
      accountLast4?: string | null;
      institution?: string | null;
    },
    idempotencyKey: string,
  ): Promise<ApiTransaction> {
    const res = await request<ApiTransaction>('/v1/transactions', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(input),
    });
    return res.data;
  },

  async patchTransaction(
    id: string,
    patch: {
      categoryId?: string;
      note?: string | null;
      counterparty?: string | null;
      direction?: TransactionDirection;
      amountPaise?: number;
      occurredAt?: string;
      /** needs_review only takes back an automatic confirmation. */
      status?: 'confirmed' | 'needs_review';
    },
  ): Promise<ApiTransaction> {
    const res = await request<ApiTransaction>(`/v1/transactions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return res.data;
  },

  /** Not a transfer or reversal after all. */
  async unlinkTransaction(id: string): Promise<ApiTransaction> {
    return (await request<ApiTransaction>(`/v1/transactions/${encodeURIComponent(id)}/link`, { method: 'DELETE' })).data;
  },

  /** Which purchase a refund pays back; null removes the link. */
  async setRefundOf(id: string, transactionId: string | null): Promise<ApiTransaction> {
    return (await request<ApiTransaction>(`/v1/transactions/${encodeURIComponent(id)}/refund-of`, { method: 'PUT', body: JSON.stringify({ transactionId }) })).data;
  },

  async deleteTransaction(id: string): Promise<void> {
    await request<void>(`/v1/transactions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async getBalances(): Promise<ApiBalance[]> {
    const res = await request<ApiBalance[]>('/v1/balances');
    return res.data;
  },

  async getAccounts(): Promise<ApiAccountOption[]> {
    const res = await request<ApiAccountOption[]>('/v1/accounts');
    return res.data;
  },

  async getSummary(params: { from?: string; to?: string }): Promise<ApiSummary> {
    const sp = new URLSearchParams();
    if (params.from) sp.set('from', params.from);
    if (params.to) sp.set('to', params.to);
    const qs = sp.toString();
    const res = await request<ApiSummary>(`/v1/summary${qs ? `?${qs}` : ''}`);
    return res.data;
  },

  async createTextCapture(input: { text: string; note?: string }, idempotencyKey: string): Promise<ApiCapture> {
    const body: { text: string; note?: string } = { text: input.text };
    if (input.note && input.note.trim()) body.note = input.note.trim();
    const res = await request<ApiCapture>('/v1/captures/text', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(body),
    });
    return res.data;
  },

  uploadImageCapture(
    file: File,
    note: string | undefined,
    idempotencyKey: string,
    onProgress?: (percent: number) => void,
  ): Promise<ApiCapture> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_BASE_URL}/v1/captures/image`);
      xhr.setRequestHeader('Accept', 'application/json, application/problem+json');
      xhr.setRequestHeader('Idempotency-Key', idempotencyKey);
      const token = getToken();
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && onProgress) {
          onProgress(Math.round((event.loaded / event.total) * 100));
        }
      };

      xhr.onerror = () => {
        reject(
          new ApiClientError(0, {
            code: 'NETWORK_ERROR',
            title: 'Upload failed',
            detail: UNREACHABLE,
          }),
        );
      };

      xhr.onload = () => {
        if (xhr.status === 401) {
          setToken(null);
          onUnauthorizedHandler?.();
        }
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(xhr.responseText || '{}') as Record<string, unknown>;
        } catch {
          parsed = {};
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve((parsed as unknown as Envelope<ApiCapture>).data);
        } else {
          reject(new ApiClientError(xhr.status, parsed as ProblemDetails));
        }
      };

      const form = new FormData();
      form.append('file', file);
      if (note && note.trim()) {
        form.append('note', note.trim());
      }
      xhr.send(form);
    });
  },

  async getCaptures(status?: CaptureStatus): Promise<ApiCapture[]> {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    const res = await request<ApiCapture[]>(`/v1/captures${qs}`);
    return res.data;
  },

  async getAiCalls(params: { limit?: number; cursor?: string; kind?: AiCallKind; status?: 'success' | 'error'; from?: string; to?: string }): Promise<{
    items: ApiAiCall[];
    pagination: PaginationMeta;
  }> {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') sp.set(k, String(v));
    const qs = sp.toString();
    const res = await request<ApiAiCall[]>(`/v1/ai/calls${qs ? `?${qs}` : ''}`);
    return { items: res.data, pagination: res.meta?.pagination ?? { limit: res.data.length, hasMore: false, nextCursor: null } };
  },

  async getAiCall(id: string): Promise<ApiAiCallDetail> {
    const res = await request<ApiAiCallDetail>(`/v1/ai/calls/${encodeURIComponent(id)}`);
    return res.data;
  },

  async getAiSummary(params: { from?: string; to?: string }): Promise<ApiAiSummary> {
    const sp = new URLSearchParams();
    if (params.from) sp.set('from', params.from);
    if (params.to) sp.set('to', params.to);
    const qs = sp.toString();
    const res = await request<ApiAiSummary>(`/v1/ai/summary${qs ? `?${qs}` : ''}`);
    return res.data;
  },

  async getCategories(): Promise<ApiCategoryOption[]> {
    const res = await request<ApiCategoryOption[]>('/v1/categories', { auth: false });
    return res.data;
  },

  async getAiSettings(): Promise<AiSettingsView> {
    const res = await request<AiSettingsView>('/v1/admin/ai-settings');
    return res.data;
  },

  async saveAiSettings(input: {
    expectedVersion: number;
    prompts: AiPrompts;
    categories: { id: string; label: string; description: string | null; enabled: boolean }[];
  }): Promise<AiSettings> {
    const res = await request<AiSettings>('/v1/admin/ai-settings', { method: 'PUT', body: JSON.stringify(input) });
    return res.data;
  },

  /** Turning it on costs money, so the server wants the warning acknowledged. */
  async setAiCategorization(enabled: boolean): Promise<AiSettings> {
    return (await request<AiSettings>('/v1/admin/ai-settings/categorization', { method: 'PUT', body: JSON.stringify(enabled ? { enabled, acknowledgeCost: true } : { enabled }) })).data;
  },

  async getAiMode(): Promise<AiModeView> {
    return (await request<AiModeView>('/v1/admin/ai-settings/mode')).data;
  },

  async setAiMode(mode: AiModeView['mode']): Promise<AiModeView> {
    return (await request<AiModeView>('/v1/admin/ai-settings/mode', { method: 'PUT', body: JSON.stringify({ mode }) })).data;
  },

  async getAiSettingsHistory(): Promise<(Omit<AiSettings, 'updatedAt' | 'updatedBy'> & { updatedAt: string; updatedBy: string })[]> {
    const res = await request<(Omit<AiSettings, 'updatedAt' | 'updatedBy'> & { updatedAt: string; updatedBy: string })[]>('/v1/admin/ai-settings/history');
    return res.data;
  },

  async getCapture(id: string): Promise<ApiCapture> {
    const res = await request<ApiCapture>(`/v1/captures/${encodeURIComponent(id)}`);
    return res.data;
  },

  async getCaptureImageBlob(id: string): Promise<Blob> {
    const token = getToken();
    const res = await fetch(`${API_BASE_URL}/v1/captures/${encodeURIComponent(id)}/image`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (res.status === 401) {
      setToken(null);
      onUnauthorizedHandler?.();
    }
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }
    return res.blob();
  },

  async getEmailAccounts(): Promise<ApiEmailAccount[]> {
    const res = await request<ApiEmailAccount[]>('/v1/email/accounts');
    return res.data;
  },

  async getEmails(params: {
    limit?: number;
    cursor?: string;
    status?: EmailStatus;
    transactionId?: string;
  }): Promise<{
    items: ApiEmail[];
    counts: EmailCounts;
    pagination: PaginationMeta;
  }> {
    const sp = new URLSearchParams();
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.cursor) sp.set('cursor', params.cursor);
    if (params.status) sp.set('status', params.status);
    if (params.transactionId) sp.set('transactionId', params.transactionId);
    const qs = sp.toString();
    const res = await request<ApiEmail[]>(`/v1/emails${qs ? `?${qs}` : ''}`);
    return {
      items: res.data,
      counts: res.meta?.counts ?? {
        total: res.data.length,
        parsed: 0,
        duplicate: 0,
        ignored: 0,
        pending_ai: 0,
        ai_done: 0,
        failed: 0,
      },
      pagination: res.meta?.pagination ?? { limit: params.limit ?? 50, hasMore: false, nextCursor: null },
    };
  },

  async getEmail(id: string): Promise<ApiEmailDetail> {
    const res = await request<ApiEmailDetail>(`/v1/emails/${encodeURIComponent(id)}`);
    return res.data;
  },

  async createGmailOauthUrl(returnTo = '/settings'): Promise<{ url: string }> {
    const res = await request<{ url: string }>('/v1/email/accounts/oauth-url', {
      method: 'POST',
      body: JSON.stringify({ returnTo }),
    });
    return res.data;
  },

  async syncEmailAccount(id: string): Promise<ApiEmailAccount> {
    const res = await request<ApiEmailAccount>(`/v1/email/accounts/${encodeURIComponent(id)}/sync`, {
      method: 'POST',
    });
    return res.data;
  },

  async disconnectEmailAccount(id: string): Promise<void> {
    await request<void>(`/v1/email/accounts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  async getCategoryRules(): Promise<ApiCategoryRule[]> {
    const res = await request<ApiCategoryRule[]>('/v1/category-rules');
    return res.data;
  },

  async upsertCategoryRule(input: {
    matchValue: string;
    categoryId: string;
    applyToExisting?: boolean;
  }): Promise<{ rule: ApiCategoryRule; updatedCount: number }> {
    const res = await request<{ rule: ApiCategoryRule; updatedCount: number }>('/v1/category-rules', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.data;
  },

  async deleteCategoryRule(id: string): Promise<void> {
    await request<void>(`/v1/category-rules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
};
