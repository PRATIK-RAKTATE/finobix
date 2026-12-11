import { request } from './api';

/** Steps of an advanced scan, in order (server: apps/server/src/scan). */
export const SCAN_STEPS = ['baseline', 'rebuild_text', 'ai', 'search', 'report'] as const;
export type ScanStep = (typeof SCAN_STEPS)[number];

export type RereadReason = 'payment_in_non_finance' | 'never_read' | 'no_amount' | 'amount_not_in_text' | 'attachments_cut' | 'more_text';

export interface StatementSnapshot {
  statementId: string;
  filename: string;
  institution: string | null;
  accountLast4: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  verified: boolean;
  debitRows: number;
  withBill: number;
  withCandidates: number;
}

export interface LiveStatement extends StatementSnapshot {
  searchStatus: string;
  searchError: string | null;
}

export interface ScanState {
  userId: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  step: ScanStep;
  steps: Record<ScanStep, { status: 'waiting' | 'running' | 'done'; startedAt: string | null; finishedAt: string | null }>;
  counts: { rebuilt: number; textChanged: number; rebuildFailed: number; reread: Partial<Record<RereadReason, number>>; statementsMatched: number; statementsFailed: number };
  baseline: StatementSnapshot[];
  after: StatementSnapshot[];
  log: { at: string; message: string }[];
  error: string | null;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface ScanView {
  scan: ScanState | null;
  mail: { total: number; toRebuild: number; waitingToSort: number; waitingToRead: number; waitingToPost: number; waitingToIndex: number; failed: number };
  statements: LiveStatement[];
  plan: { mails: number; toRebuild: number; notFinance: number; financeNoAmount: number; financeWithAttachments: number; statements: number; debitRows: number } | null;
}

export const advancedScanApi = {
  async view() {
    return (await request<ScanView>('/v1/advanced-scanning')).data;
  },
  async start() {
    return (await request<ScanState>('/v1/advanced-scanning/start', { method: 'POST' })).data;
  },
  async stop() {
    await request<{ stopped: boolean }>('/v1/advanced-scanning/stop', { method: 'POST' });
  },
};
