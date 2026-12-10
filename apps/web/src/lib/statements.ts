import type { StatementExtractionStatus, StatementRow, StatementUpload } from '@finobix/contracts';
import { request } from './api';

/** Uploaded statements (`/v1/statements`) and the transactions read from them row by row. */
export const statementsApi = {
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
