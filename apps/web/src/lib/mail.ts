import { formatForeign } from './money';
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
  /** failed: not copied yet, tried again · gone: no longer in Gmail. */
  status: 'stored' | 'too_large' | 'failed' | 'gone';
}

export interface MailMessage {
  id: string;
  /** Only in search results: the match is in a PDF attachment. */
  foundInPdf?: boolean;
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
  transactionId?: string;
}

function qs(params: Record<string, string | number | boolean | undefined>) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/** A stored PDF that needs a password, with the mail it came in. */
export interface ProtectedPdf {
  messageId: string;
  attachmentId: string;
  filename: string;
  size: number;
  /** None of the saved passwords opens it. */
  locked: boolean;
  /** What the mail says about the password. */
  passwordHint: string | null;
  subject: string;
  from: string;
  fromEmail: string;
  date: string;
}

export const mailApi = {
  async protectedPdfs(): Promise<{ items: ProtectedPdf[]; checking: number }> {
    return (await request<{ items: ProtectedPdf[]; checking: number }>('/v1/mail/protected-pdfs')).data;
  },

  async unlockPdf(pdf: ProtectedPdf, password: string): Promise<{ opened: number }> {
    return (await request<{ opened: number }>(`/v1/mail/messages/${encodeURIComponent(pdf.messageId)}/attachments/${encodeURIComponent(pdf.attachmentId)}/unlock`, { method: 'POST', body: JSON.stringify({ password }) })).data;
  },

  async stats(): Promise<MailStats> {
    return (await request<MailStats>('/v1/mail/stats')).data;
  },

  async list(filter: MailListFilter & { cursor?: string; limit?: number }, signal?: AbortSignal): Promise<{ items: MailMessage[]; pagination: PaginationMeta }> {
    const res = await request<MailMessage[]>(`/v1/mail/messages${qs({ ...filter, finance: filter.finance === undefined ? undefined : String(filter.finance) })}`, { signal });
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
    return formatForeign(e.foreignAmount);
  }
  return null;
}

/** Mail that lists payments or is no payment at all: the server never adds one from it. */
const NOT_A_PAYMENT: ReadonlySet<MailType> = new Set<MailType>([
  'statement', 'tax_doc', ...NON_FINANCE_TYPES.filter((t) => t !== 'other'),
]);

export interface MailRecordStatus {
  label: 'In transactions' | 'Not paid yet' | 'Being added' | 'Not added';
  reason: string | null;
}

/** Whether the amount in a mail reached Transactions; null without an amount or while the mail is being read. */
export function mailRecordStatus(m: MailMessage): MailRecordStatus | null {
  const e = m.extract;
  if (!e || formatMailAmount(e) === null) return null;
  if (m.posting && m.posting.transaction !== 'none') return { label: 'In transactions', reason: m.posting.note };
  if (isBeingRead(m)) return null;
  const canBePayment = m.isFinance !== false && !(m.type && NOT_A_PAYMENT.has(m.type));
  if (canBePayment && (e.moneyMoved === false || e.direction === 'none')) {
    return { label: 'Not paid yet', reason: m.posting?.note ?? 'A bill that is due, a quote or a notice.' };
  }
  if (!m.posting && m.stage === 'extracted') return { label: 'Being added', reason: null };
  return { label: 'Not added', reason: m.posting?.note ?? m.error };
}

/** Still waiting for, or in the middle of, being read. */
export function isBeingRead(m: Pick<MailMessage, 'stage'>): boolean {
  return m.stage === 'stored' || m.stage === 'classified';
}
