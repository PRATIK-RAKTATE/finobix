import type {
  ItrBillDto,
  ItrBillEdits,
  ItrColumnMapping,
  ItrDocumentDto,
  ItrMatchDto,
  ItrPackInclude,
  ItrRunDto,
  ItrSettingsDto,
  ItrSettingsInput,
  ItrStatementDto,
  ItrStatementReview,
  ItrStatementRowDto,
} from '@finobix/contracts';
import { request, requestBlob, requestUpload, type PaginationMeta } from './api';

// Contract enums are zod schemas; the web app imports contracts as types only,
// so the option lists are mirrored here and checked against the contract types.
export type ItrSection = NonNullable<ItrBillDto['fields']>['itrSection'];
export type ItrDocumentType = NonNullable<ItrBillDto['fields']>['documentType'];
export type ItrBillStatus = ItrBillDto['status'];
export type ItrStatementStatus = ItrStatementDto['status'];
export type ItrMatchStatus = ItrMatchDto['status'];
export type ItrSource = ItrMatchDto['source'];
export type ItrBand = ItrStatementReview['rows'][number]['band'];
export type ItrReviewRow = ItrStatementReview['rows'][number];

export const ITR_SECTIONS: { id: ItrSection; label: string }[] = [
  { id: '80C', label: '80C · Investments, LIC, tuition' },
  { id: '80D', label: '80D · Health insurance' },
  { id: '80E', label: '80E · Education loan interest' },
  { id: '80G', label: '80G · Donations' },
  { id: '80GG', label: '80GG · Rent (no HRA)' },
  { id: '24b', label: '24(b) · Home loan interest' },
  { id: 'HRA', label: 'HRA · Rent receipts' },
  { id: '80TTA', label: '80TTA · Savings interest' },
  { id: 'business_expense', label: 'Business expense' },
  { id: 'income_evidence', label: 'Income evidence' },
  { id: 'not_deductible', label: 'Not deductible' },
  { id: 'unknown', label: 'Unknown' },
];

export const ITR_DOCUMENT_TYPES: { id: ItrDocumentType; label: string }[] = [
  { id: 'tax_invoice', label: 'Tax invoice' },
  { id: 'invoice', label: 'Invoice' },
  { id: 'receipt', label: 'Receipt' },
  { id: 'bank_statement', label: 'Bank statement' },
  { id: 'card_statement', label: 'Card statement' },
  { id: 'form16', label: 'Form 16' },
  { id: 'form26as_ais', label: 'Form 26AS / AIS' },
  { id: 'insurance_premium', label: 'Insurance premium' },
  { id: 'loan_interest_certificate', label: 'Loan interest certificate' },
  { id: 'rent_receipt', label: 'Rent receipt' },
  { id: 'donation_receipt', label: 'Donation receipt' },
  { id: 'tuition_fee', label: 'Tuition fee' },
  { id: 'broker_pnl', label: 'Broker P&L' },
  { id: 'mf_cas', label: 'Mutual fund CAS' },
  { id: 'interest_certificate', label: 'Interest certificate' },
  { id: 'other', label: 'Other' },
];

export const ITR_BILL_STATUSES: { id: ItrBillStatus; label: string }[] = [
  { id: 'needs_review', label: 'Needs review' },
  { id: 'extracted', label: 'Extracted' },
  { id: 'approved', label: 'Approved' },
  { id: 'needs_password', label: 'Needs password' },
  { id: 'candidate', label: 'Queued' },
  { id: 'processing', label: 'Processing' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'error', label: 'Error' },
];

export const ITR_MATCH_STATUSES: { id: ItrMatchStatus; label: string }[] = [
  { id: 'suggested', label: 'Suggested' },
  { id: 'auto_matched', label: 'Auto-matched' },
  { id: 'confirmed', label: 'Confirmed' },
  { id: 'unmatched', label: 'Unmatched' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'ignored', label: 'Ignored' },
];

export const ITR_STATEMENT_STATUS_LABELS: Record<ItrStatementStatus, string> = {
  storing: 'Storing',
  uploaded: 'Queued',
  parsing: 'Parsing',
  needs_password: 'Needs password',
  needs_mapping: 'Needs column mapping',
  parsed: 'Parsed',
  error: 'Error',
};

export const ITR_DOCUMENT_STATUS_LABELS: Record<ItrDocumentDto['status'], string> = {
  uploaded: 'Uploaded',
  classifying: 'Classifying',
  extracting: 'Extracting',
  check1: 'Checking totals',
  check2: 'Second read',
  crosscheck: 'Cross-checking',
  matching: 'Matching',
  ready: 'Ready',
  needs_review: 'Needs review',
  error: 'Error',
};

export const BAND_LABELS: Record<ItrBand, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  not_found: 'Not found',
};

export function sectionLabel(id: string): string {
  return ITR_SECTIONS.find((s) => s.id === id)?.label ?? id;
}
export function documentTypeLabel(id: string): string {
  return ITR_DOCUMENT_TYPES.find((s) => s.id === id)?.label ?? id;
}
export function billStatusLabel(id: string): string {
  return ITR_BILL_STATUSES.find((s) => s.id === id)?.label ?? id;
}
export function matchStatusLabel(id: string): string {
  return ITR_MATCH_STATUSES.find((s) => s.id === id)?.label ?? id;
}

// ─── Financial year helpers ─────────────────────────────────────────────────

/** Indian FY runs April–March; "2025-26" starts 1 Apr 2025. */
export function fyFor(date: Date = new Date()): string {
  // Shift to IST so a late-night 31 March isn't counted as April.
  const ist = new Date(date.getTime() + 330 * 60_000);
  const year = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
}

export function fyOptions(count = 5): string[] {
  const current = Number(fyFor().slice(0, 4));
  return Array.from({ length: count }, (_, i) => {
    const year = current - i;
    return `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
  });
}

export function fyLabel(fy: string): string {
  return `FY ${fy} (AY ${Number(fy.slice(0, 4)) + 1}-${String((Number(fy.slice(0, 4)) + 2) % 100).padStart(2, '0')})`;
}

// ─── Money helpers for foreign amounts ──────────────────────────────────────

export function formatForeign(amount: { currency: string; amountMinor: number; decimals: number }): string {
  const value = amount.amountMinor / 10 ** amount.decimals;
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: amount.currency }).format(value);
  } catch {
    return `${amount.currency} ${value.toFixed(amount.decimals)}`;
  }
}

// ─── Downloads ──────────────────────────────────────────────────────────────

export async function downloadFile(path: string, fallbackName: string): Promise<void> {
  const { blob, filename } = await requestBlob(path);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ─── API ────────────────────────────────────────────────────────────────────

export interface ItrScanStatus {
  run: ItrRunDto | null;
  statusCounts: Partial<Record<ItrBillStatus, number>>;
  sectionTotals: { section: string; totalPaise: number; count: number }[];
}

export interface ItrMatchDetail {
  source: ItrSource;
  transaction: Record<string, unknown> & { id: string };
  match: ItrMatchDto | null;
  bills: ItrBillDto[];
}

export interface Paged<T> {
  items: T[];
  pagination: PaginationMeta;
}

function qs(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : '';
}

function paged<T>(res: { data: T[]; meta?: { pagination?: PaginationMeta } }): Paged<T> {
  return { items: res.data, pagination: res.meta?.pagination ?? { limit: res.data.length, hasMore: false, nextCursor: null } };
}

const enc = encodeURIComponent;
const post = (body?: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body ?? {}) });

export const itrApi = {
  // Availability + consent
  async consent(): Promise<{ notice: string }> {
    return (await request<{ notice: string }>('/v1/itr/consent')).data;
  },

  // Documents (multi-file upload, auto-classified as bill or statement)
  async uploadDocuments(fy: string, files: File[], onProgress?: (percent: number) => void): Promise<ItrDocumentDto[]> {
    const form = new FormData();
    form.append('fy', fy);
    for (const file of files) form.append('files', file);
    return (await requestUpload<ItrDocumentDto[]>('/v1/itr/documents', form, onProgress)).data;
  },
  async documents(params: { fy?: string; limit?: number; cursor?: string }): Promise<Paged<ItrDocumentDto>> {
    return paged(await request<ItrDocumentDto[]>(`/v1/itr/documents${qs(params)}`));
  },
  async document(id: string): Promise<ItrDocumentDto> {
    return (await request<ItrDocumentDto>(`/v1/itr/documents/${enc(id)}`)).data;
  },
  async setDocumentKind(id: string, kind: 'bill' | 'statement'): Promise<ItrDocumentDto> {
    return (await request<ItrDocumentDto>(`/v1/itr/documents/${enc(id)}`, { method: 'PATCH', body: JSON.stringify({ kind }) })).data;
  },

  // Gmail scan
  async scan(fy: string, accountIds: string[]): Promise<ItrRunDto> {
    return (await request<ItrRunDto>('/v1/itr/scan', post({ fy, accountIds, consent: true }))).data;
  },
  async scanStatus(fy: string): Promise<ItrScanStatus> {
    return (await request<ItrScanStatus>(`/v1/itr/scan/status${qs({ fy })}`)).data;
  },
  async scanAction(fy: string, action: 'pause' | 'resume' | 'stop' | 'retry'): Promise<ItrRunDto> {
    return (await request<ItrRunDto>(`/v1/itr/scan/${action}`, post({ fy }))).data;
  },

  // Mailboxes + settings
  async primaryMailbox(): Promise<{ accountId: string | null }> {
    return (await request<{ accountId: string | null }>('/v1/itr/mailboxes/primary')).data;
  },
  async setPrimaryMailbox(accountId: string): Promise<{ accountId: string }> {
    return (await request<{ accountId: string }>('/v1/itr/mailboxes/primary', { method: 'PUT', body: JSON.stringify({ accountId }) })).data;
  },
  async settings(): Promise<ItrSettingsDto> {
    return (await request<ItrSettingsDto>('/v1/itr/settings')).data;
  },
  async saveSettings(input: ItrSettingsInput): Promise<ItrSettingsDto> {
    return (await request<ItrSettingsDto>('/v1/itr/settings', { method: 'PUT', body: JSON.stringify(input) })).data;
  },

  // Bills
  async bills(params: { fy: string; status?: string; section?: string; duplicates?: 'true' | 'false'; limit?: number; cursor?: string }): Promise<Paged<ItrBillDto>> {
    return paged(await request<ItrBillDto[]>(`/v1/itr/bills${qs(params)}`));
  },
  async bill(id: string): Promise<ItrBillDto> {
    return (await request<ItrBillDto>(`/v1/itr/bills/${enc(id)}`)).data;
  },
  async editBill(id: string, edits: ItrBillEdits): Promise<unknown> {
    return (await request<unknown>(`/v1/itr/bills/${enc(id)}`, { method: 'PATCH', body: JSON.stringify(edits) })).data;
  },
  async billAction(id: string, action: 'approve' | 'reject' | 'reextract'): Promise<unknown> {
    return (await request<unknown>(`/v1/itr/bills/${enc(id)}/${action}`, post())).data;
  },
  async unlockBill(id: string, password: string, remember: boolean): Promise<ItrBillDto> {
    return (await request<ItrBillDto>(`/v1/itr/bills/${enc(id)}/unlock`, post({ password, remember }))).data;
  },
  billFilePath: (id: string) => `/v1/itr/bills/${enc(id)}/file`,
  exportPath: (fy: string) => `/v1/itr/export${qs({ fy })}`,

  // Statements
  async uploadStatement(fy: string, file: File, onProgress?: (percent: number) => void): Promise<ItrStatementDto> {
    const form = new FormData();
    form.append('fy', fy);
    form.append('file', file);
    return (await requestUpload<ItrStatementDto>('/v1/itr/statements', form, onProgress)).data;
  },
  async importStatementFromEmail(fy: string, billId: string): Promise<ItrStatementDto> {
    return (await request<ItrStatementDto>('/v1/itr/statements/import-from-email', post({ fy, billId }))).data;
  },
  async statements(params: { fy: string; status?: string; limit?: number; cursor?: string }): Promise<Paged<ItrStatementDto>> {
    return paged(await request<ItrStatementDto[]>(`/v1/itr/statements${qs(params)}`));
  },
  async statement(id: string): Promise<ItrStatementDto> {
    return (await request<ItrStatementDto>(`/v1/itr/statements/${enc(id)}`)).data;
  },
  async statementReview(id: string, params: { limit?: number; cursor?: string }): Promise<{ review: ItrStatementReview; pagination: PaginationMeta }> {
    const res = await request<ItrStatementReview>(`/v1/itr/statements/${enc(id)}/review${qs(params)}`);
    return { review: res.data, pagination: res.meta?.pagination ?? { limit: res.data.rows.length, hasMore: false, nextCursor: null } };
  },
  async statementRows(id: string, params: { limit?: number; cursor?: string; around?: string; radius?: number }): Promise<Paged<ItrStatementRowDto>> {
    return paged(await request<ItrStatementRowDto[]>(`/v1/itr/statements/${enc(id)}/rows${qs(params)}`));
  },
  async confirmAllHigh(id: string): Promise<{ confirmed: number; skipped: string[] }> {
    return (await request<{ confirmed: number; skipped: string[] }>(`/v1/itr/statements/${enc(id)}/confirm-all-high`, { method: 'POST' })).data;
  },
  async acceptVerification(id: string, input: { revision: string; rows: { id: string; checks: ('check1' | 'check2')[] }[]; issues: string[] }): Promise<ItrStatementDto> {
    return (await request<ItrStatementDto>(`/v1/itr/statements/${enc(id)}/accept-verification`, post(input))).data;
  },
  async searchStatementEmail(id: string): Promise<ItrStatementDto> {
    return (await request<ItrStatementDto>(`/v1/itr/statements/${enc(id)}/search-email`, post({ consent: true }))).data;
  },
  async reparseStatement(id: string): Promise<ItrStatementDto> {
    return (await request<ItrStatementDto>(`/v1/itr/statements/${enc(id)}/reparse`, { method: 'POST' })).data;
  },
  async unlockStatement(id: string, password: string, remember: boolean): Promise<ItrStatementDto> {
    return (await request<ItrStatementDto>(`/v1/itr/statements/${enc(id)}/unlock`, post({ password, remember }))).data;
  },
  async setStatementMapping(id: string, mapping: ItrColumnMapping): Promise<ItrStatementDto> {
    return (await request<ItrStatementDto>(`/v1/itr/statements/${enc(id)}/mapping`, { method: 'PUT', body: JSON.stringify({ mapping }) })).data;
  },
  async importStatementRows(id: string, ids: string[]): Promise<{ imported: number; duplicates: number; skipped: number }> {
    return (await request<{ imported: number; duplicates: number; skipped: number }>(`/v1/itr/statements/${enc(id)}/import-rows`, post({ ids }))).data;
  },
  async deleteStatement(id: string): Promise<void> {
    await request<void>(`/v1/itr/statements/${enc(id)}`, { method: 'DELETE' });
  },
  statementFilePath: (id: string) => `/v1/itr/statements/${enc(id)}/file`,
  statementPackPath: (id: string, include: ItrPackInclude) => `/v1/itr/statements/${enc(id)}/pack${qs({ include })}`,

  // Reconciliation
  async reconcile(fy: string): Promise<{ matched?: number; needsReview?: number; unmatched?: number }> {
    return (await request<{ matched?: number; needsReview?: number; unmatched?: number }>('/v1/itr/reconcile', post({ fy }))).data;
  },
  async reconcileSummary(fy: string): Promise<{ fy: string; counts: Partial<Record<ItrMatchStatus, number>> }> {
    return (await request<{ fy: string; counts: Partial<Record<ItrMatchStatus, number>> }>(`/v1/itr/reconcile/summary${qs({ fy })}`)).data;
  },
  async matches(params: { fy: string; status?: string; limit?: number; cursor?: string }): Promise<Paged<ItrMatchDto>> {
    return paged(await request<ItrMatchDto[]>(`/v1/itr/transactions${qs(params)}`));
  },
  async matchDetail(source: ItrSource, id: string): Promise<ItrMatchDetail> {
    return (await request<ItrMatchDetail>(`/v1/itr/transactions/${source}/${enc(id)}`)).data;
  },
  async matchAction(source: ItrSource, id: string, action: 'confirm' | 'reject' | 'ignore' | 'unlink', billIds: string[] = []): Promise<unknown> {
    return (await request<unknown>(`/v1/itr/transactions/${source}/${enc(id)}/${action}`, post({ billIds }))).data;
  },
  async findInEmail(source: ItrSource, id: string): Promise<ItrRunDto> {
    return (await request<ItrRunDto>(`/v1/itr/transactions/${source}/${enc(id)}/find-in-email`, post({ consent: true }))).data;
  },
};

export const itrKeys = {
  all: ['itr'] as const,
  consent: ['itr', 'consent'] as const,
  status: (fy: string) => ['itr', 'status', fy] as const,
  documents: (fy: string) => ['itr', 'documents', fy] as const,
  bills: (fy: string, filters: Record<string, unknown>) => ['itr', 'bills', fy, filters] as const,
  bill: (id: string) => ['itr', 'bill', id] as const,
  statements: (fy: string) => ['itr', 'statements', fy] as const,
  statement: (id: string) => ['itr', 'statement', id] as const,
  review: (id: string) => ['itr', 'review', id] as const,
  matches: (fy: string, status: string) => ['itr', 'matches', fy, status] as const,
  match: (source: string, id: string) => ['itr', 'match', source, id] as const,
  summary: (fy: string) => ['itr', 'summary', fy] as const,
  settings: ['itr', 'settings'] as const,
  primary: ['itr', 'primary'] as const,
};
