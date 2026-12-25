import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { institutionName } from '@finobix/constants';
import { formatForeign } from './format';
import type { ApiCategory, ApiClient, ApiTransaction, TransactionQuery } from './cloud/api';

/** Exact rupee string from integer paise, e.g. 123456 -> "1234.56", -5 -> "-0.05". No float math. */
export function paiseToRupeeString(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Quotes a CSV cell when needed and neutralises spreadsheet formulas. */
function cell(value: string | number | null | undefined): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(s) && typeof value === 'string') s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const IST = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function istDateTime(iso: string): { date: string; time: string } {
  const parts = Object.fromEntries(IST.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

const SOURCE: Record<string, string> = { statement: 'Statement', sms: 'SMS', email: 'Email', manual: 'Manual', text: 'Pasted text', image: 'Receipt', csv: 'CSV' };

export function transactionsToCsv(items: ApiTransaction[], categories: ApiCategory[]): string {
  const label = (id: string) => categories.find((c) => c.id === id)?.label ?? id;
  const header = ['Date', 'Time (IST)', 'Type', 'Amount (INR)', 'Foreign amount', 'Category', 'Payee / Payer', 'Bank', 'Account', 'Channel', 'Source', 'Reference', 'Balance after (INR)', 'Note', 'Status'];
  const rows = items.map((t) => {
    const when = istDateTime(t.occurredAt);
    return [
      when.date,
      when.time,
      t.direction === 'debit' ? 'Spent' : 'Received',
      t.foreignAmount && t.amountPaise === 0 ? '' : paiseToRupeeString(t.amountPaise),
      t.foreignAmount ? formatForeign(t.foreignAmount) : '',
      label(t.categoryId),
      t.counterparty,
      t.institution ? institutionName(t.institution) : '',
      t.accountLast4 ? `XX${t.accountLast4}` : '',
      t.channel.toUpperCase(),
      SOURCE[t.source] ?? t.source,
      t.reference,
      t.balancePaise === null ? '' : paiseToRupeeString(t.balancePaise),
      t.note,
      t.status === 'needs_review' ? 'Needs review' : 'Confirmed',
    ]
      .map(cell)
      .join(',');
  });
  // BOM so Excel opens ₹ and Indian names correctly.
  return '﻿' + [header.join(','), ...rows].join('\r\n') + '\r\n';
}

/** Reads every page of GET /v1/transactions for a query. */
export async function fetchAllTransactions(client: ApiClient, query: Omit<TransactionQuery, 'cursor' | 'limit'>): Promise<ApiTransaction[]> {
  const all: ApiTransaction[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await client.listTransactions({ ...query, limit: 100, cursor });
    all.push(...page.items);
    if (!page.pagination.hasMore || !page.pagination.nextCursor) return all;
    cursor = page.pagination.nextCursor;
  }
}

/** Writes `content` to a cache file and opens the Android share sheet (save to Files, Drive, WhatsApp…). */
export async function shareTextFile(fileName: string, content: string, mimeType: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device.');
  const file = new File(Paths.cache, fileName);
  if (file.exists) file.delete();
  file.create();
  await file.write(content);
  await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: fileName });
}
