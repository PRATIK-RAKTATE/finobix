import type { StatementExtractionStatus, StatementRow, StatementRowBill, StatementUpload } from '@finobix/contracts';
import { request } from './api';
import { mailApi } from './mail';

/** A mail found by searching for a row (not saved until the user picks it). */
export type BillSearchHit = Pick<StatementRowBill, 'mailId' | 'attachmentId' | 'attachmentName' | 'link' | 'proof' | 'score' | 'band' | 'reasons' | 'mail'>;


/** Uploaded statements (`/v1/statements`) and the transactions read from them row by row. */
export type StatementReport = { filename: string; sizeBytes: number; createdAt: string };

export const statementsApi = {
  /** The prepared bills report for all statements, or null while it is not ready. */
  async report() {
    return (await request<StatementReport | null>('/v1/statements/report')).data;
  },
  async get(id: string): Promise<StatementUpload> {
    return (await request<StatementUpload>(`/v1/statements/${encodeURIComponent(id)}`)).data;
  },
  /** Every row of a statement, in order (pages through the API until done). */
  async rows(id: string, signal?: AbortSignal): Promise<StatementRow[]> {
    const rows: StatementRow[] = [];
    let cursor: string | null = null;
    do {
      const res: Awaited<ReturnType<typeof request<StatementRow[]>>> = await request<StatementRow[]>(
        `/v1/statements/${encodeURIComponent(id)}/rows?limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { signal },
      );
      rows.push(...res.data);
      cursor = res.meta?.pagination?.hasMore ? res.meta.pagination.nextCursor : null;
    } while (cursor);
    return rows;
  },
  async retry(id: string): Promise<StatementUpload> {
    return (await request<StatementUpload>(`/v1/statements/${encodeURIComponent(id)}/extract`, { method: 'POST' })).data;
  },
  /** Every candidate for one charge, best first. */
  async bills(id: string, index: number): Promise<StatementRowBill[]> {
    return (await request<StatementRowBill[]>(`/v1/statements/${encodeURIComponent(id)}/rows/${index}/bills`)).data;
  },
  /** Search mail again for this charge now (rules + AI). */
  async recheckRow(id: string, index: number): Promise<StatementRowBill[]> {
    return (await request<StatementRowBill[]>(`/v1/statements/${encodeURIComponent(id)}/rows/${index}/recheck`, { method: 'POST' })).data;
  },
  /** Search the mail for this charge by words, dates and amount. */
  async searchRow(id: string, index: number, q: { q?: string; from?: string; to?: string; amountPaise?: number }): Promise<BillSearchHit[]> {
    const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]));
    return (await request<BillSearchHit[]>(`/v1/statements/${encodeURIComponent(id)}/rows/${index}/search?${params}`)).data;
  },
  async pickBill(id: string, index: number, mailId: string, attachmentId: string | null): Promise<StatementRowBill[]> {
    return (await request<StatementRowBill[]>(`/v1/statements/${encodeURIComponent(id)}/rows/${index}/bills`, { method: 'POST', body: JSON.stringify({ mailId, attachmentId }) })).data;
  },
  async decideBill(id: string, index: number, billId: string, decision: 'confirm' | 'reject' | 'undo'): Promise<StatementRowBill[]> {
    return (await request<StatementRowBill[]>(`/v1/statements/${encodeURIComponent(id)}/rows/${index}/bills/${encodeURIComponent(billId)}`, { method: 'POST', body: JSON.stringify({ decision }) })).data;
  },
  /** Recheck every charge of the statement in the background. */
  async rematch(id: string): Promise<StatementUpload> {
    return (await request<StatementUpload>(`/v1/statements/${encodeURIComponent(id)}/match`, { method: 'POST' })).data;
  },
  async downloadBill(bill: Pick<StatementRowBill, 'mailId' | 'attachmentId' | 'attachmentName'>): Promise<void> {
    if (!bill.attachmentId) return;
    await mailApi.downloadAttachment(bill.mailId, { id: bill.attachmentId, filename: bill.attachmentName ?? 'bill.pdf' } as never);
  },
  async password(id: string, password: string): Promise<StatementUpload> {
    return (await request<StatementUpload>(`/v1/statements/${encodeURIComponent(id)}/password`, { method: 'POST', body: JSON.stringify({ password }) })).data;
  },
};

export const STATUS_LABELS: Record<StatementExtractionStatus, string> = {
  queued: 'Waiting to be read',
  reading: 'Reading',
  verified: 'Verified',
  needs_review: 'Needs review',
  needs_password: 'Needs password',
  failed: 'Failed',
};

/** Still being worked on: the page polls until this is false. */
export const isInProgress = (s: StatementExtractionStatus) => s === 'queued' || s === 'reading';
