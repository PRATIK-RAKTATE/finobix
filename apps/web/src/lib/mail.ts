import { request, requestBlob, type PaginationMeta } from './api';

/** Full-mailbox store (`/v1/mail`): every email downloaded, summarized and, for finance mail, read for its payment. */

export const MAIL_TYPES = [
  'bank_alert', 'card_alert', 'bill', 'receipt', 'invoice', 'statement', 'tax_doc', 'insurance', 'investment',
  'salary', 'refund', 'subscription', 'otp_security', 'personal', 'work', 'newsletter', 'promotion', 'social', 'other',
] as const;
export type MailType = (typeof MAIL_TYPES)[number];

export const NON_FINANCE_TYPES: readonly MailType[] = ['otp_security', 'personal', 'work', 'newsletter', 'promotion', 'social', 'other'];

export const MAIL_TYPE_LABELS: Record<MailType, string> = {
  bank_alert: 'Bank alert',
  card_alert: 'Card alert',
  bill: 'Bill',
  receipt: 'Receipt',
  invoice: 'Invoice',
  statement: 'Statement',
  tax_doc: 'Tax document',
  insurance: 'Insurance',
  investment: 'Investment',
  salary: 'Salary',
  refund: 'Refund',
  subscription: 'Subscription',
  otp_security: 'OTP / security',
  personal: 'Personal',
  work: 'Work',
  newsletter: 'Newsletter',
  promotion: 'Promotion',
  social: 'Social',
  other: 'Other',
};

export type MailStage = 'stored' | 'classified' | 'extracted' | 'done' | 'failed';

export interface MailExtract {
  title: string;
  direction: 'debit' | 'credit' | 'none';
  amountPaise: number | null;
  foreignAmount: { currency: string; amountMinor: number; decimals: number } | null;
  txnDate: string;
  merchant: string | null;
  invoiceNo: string | null;
  reference: string | null;
  accountLast4: string | null;
  upiVpa: string | null;
  gstPaise: number | null;
  summary: string;
  itrSectionHint: string | null;
  amountGrounded: boolean;
  attachmentsRead: string[];
  /** False for a bill that is due, a quote or a notice. Missing on mail read before 8 Dec 2026. */
  moneyMoved?: boolean;
  /** Read from scanned pages or photos. */
  fromImages?: boolean;
  /** Locked PDFs none of the saved passwords opened. */
  lockedAttachments?: string[];
}

/** What the mail added to the user's records. */
export interface MailPosting {
  transaction: 'created' | 'linked' | 'none';
  transactionId: string | null;
  billIds: string[];
  note: string | null;
  postedAt: string;
}

export interface MailAttachmentInfo {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  status: 'stored' | 'too_large' | 'failed';
}

export interface MailMessage {
  id: string;
  accountId: string;
  gmailId: string;
  from: string;
  fromEmail: string;
  subject: string;
  snippet: string;
  date: string;
  labelIds: string[];
  textBytes: number;
  htmlBytes: number;
  bodyInR2: boolean;
  attachments: MailAttachmentInfo[];
  deletedInGmail: boolean;
  stage: MailStage;
  error: string | null;
  summary: string | null;
  isFinance: boolean | null;
  type: MailType | null;
  categoryId: string | null;
  confidence: number | null;
  extract: MailExtract | null;
  posting: MailPosting | null;
  createdAt: string;
}

export interface MailMessageDetail extends MailMessage {
  text: string;
  hasHtml: boolean;
}

export interface MailCounts {
  stored: number;
  waitingForAi: number;
  classified: number;
  finance: number;
  extracted: number;
  aiFailed: number;
  mongoBytes: number;
  r2Bytes: number;
  attachmentBytes: number;
  attachments: number;
  transactionsCreated: number;
  transactionsLinked: number;
  bills: number;
}

export interface MailboxStats extends MailCounts {
  accountId: string;
  email: string;
  running: boolean;
  listing: { done: boolean; listed: number; estimatedTotal: number | null; startedAt: string; finishedAt: string | null } | null;
  live: boolean;
  failedDownloads: number;
  lastRunAt: string | null;
  lastError: string | null;
}

export interface MailStats {
  mailboxes: MailboxStats[];
  totals: MailCounts & { failedDownloads: number };
  types: { type: MailType | null; count: number; finance: number }[];
}

export interface BillMatch {
  score: number;
  amountMatch: 'exact' | 'close' | 'approximate' | 'none';
  dayOffset: number | null;
  textMatch: boolean;
  reasons: string[];
  message: MailMessage;
}

export interface MailListFilter {
  accountId?: string;
  type?: MailType;
  finance?: boolean;
  stage?: MailStage;
  q?: string;
}

function qs(params: Record<string, string | number | boolean | undefined>) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const mailApi = {
  async stats(): Promise<MailStats> {
    return (await request<MailStats>('/v1/mail/stats')).data;
  },

  async list(filter: MailListFilter & { cursor?: string; limit?: number }): Promise<{ items: MailMessage[]; pagination: PaginationMeta }> {
    const res = await request<MailMessage[]>(`/v1/mail/messages${qs({ ...filter, finance: filter.finance === undefined ? undefined : String(filter.finance) })}`);
    return { items: res.data, pagination: res.meta?.pagination ?? { limit: filter.limit ?? 50, hasMore: false, nextCursor: null } };
  },

  async get(id: string): Promise<MailMessageDetail> {
    return (await request<MailMessageDetail>(`/v1/mail/messages/${encodeURIComponent(id)}`)).data;
  },

  async html(id: string): Promise<string> {
    const { blob } = await requestBlob(`/v1/mail/messages/${encodeURIComponent(id)}/html`);
    return blob.text();
  },

  async downloadAttachment(messageId: string, attachment: MailAttachmentInfo): Promise<void> {
    const { blob } = await requestBlob(`/v1/mail/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = attachment.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },

  async correct(id: string, body: { isFinance?: boolean; type?: MailType }): Promise<MailMessage> {
    return (await request<MailMessage>(`/v1/mail/messages/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) })).data;
  },

  async reprocess(id: string, stage: 'classify' | 'extract'): Promise<void> {
    await request(`/v1/mail/messages/${encodeURIComponent(id)}/reprocess`, { method: 'POST', body: JSON.stringify({ stage }) });
  },

  async remove(id: string): Promise<void> {
    await request<void>(`/v1/mail/messages/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async purgePreview(accountId?: string): Promise<{ types: { type: MailType; count: number; bytes: number }[]; total: number }> {
    return (await request<{ types: { type: MailType; count: number; bytes: number }[]; total: number }>(`/v1/mail/purge/preview${qs({ accountId })}`)).data;
  },

  async purge(body: { accountId?: string; types?: MailType[] }): Promise<{ purged: number; remaining: number }> {
    return (await request<{ purged: number; remaining: number }>('/v1/mail/purge', { method: 'POST', body: JSON.stringify({ ...body, confirm: true }) })).data;
  },

  async sync(accountId: string): Promise<void> {
    await request(`/v1/mail/accounts/${encodeURIComponent(accountId)}/sync`, { method: 'POST' });
  },

  async findBills(q: { amount?: number; date?: string; q?: string }): Promise<BillMatch[]> {
    return (await request<BillMatch[]>(`/v1/mail/search${qs(q)}`)).data;
  },
};

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function formatMailAmount(e: MailExtract): string | null {
  if (e.amountPaise !== null) {
    return `₹${(e.amountPaise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (e.foreignAmount) {
    const { currency, amountMinor, decimals } = e.foreignAmount;
    try {
      return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amountMinor / 10 ** decimals);
    } catch {
      return `${currency} ${(amountMinor / 10 ** decimals).toFixed(decimals)}`;
    }
  }
  return null;
}
