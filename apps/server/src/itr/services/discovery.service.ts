import { randomUUID } from 'node:crypto';
import type { EmailSource, RemoteEmailRef } from '../../email/services/attachment.service.js';
import { MAX_ITR_FILE_BYTES } from '../../email/services/attachment.service.js';
import { fyOf, fyRange } from '../extraction.types.js';
import type { Bill, ItrCollections, Run, Settings } from '../models.js';
import { detectDocumentKind, MIN_IMAGE_BYTES } from './document.service.js';
import { skipReasonForNotice } from './expense-validation.js';

const TERMS = [
  'invoice', 'receipt', '"tax invoice"', '"payment received"', '"payment successful"', 'premium', 'statement',
  '"Form 16"', '"interest certificate"', '"rent receipt"', 'filename:invoice', 'filename:receipt', 'filename:statement',
  'filename:form16', 'filename:certificate', 'filename:premium',
];
const DOCUMENT_NAME = /invoice|receipt|bill|statement|form.?16|certificate|premium|policy|tax/i;
const BILLING_BODY = /\b(?:invoice|receipt|bill(?:ed|ing)?|payment|paid|charged|premium|statement|gstin|form ?16|certificate|refund)\b|₹/i;
const DECORATIVE_IMAGE = /^(?:image\d*|logo|icon|banner|spacer|signature|footer|header|facebook|twitter|linkedin|instagram)[\w -]*\./i;
const STATEMENT_FILE = /\.(?:xls|xlsx|csv|tsv)$/i;

export function discoveryQuery(fy: string, senderDomains: string[], extra?: string): string {
  const { start, end } = fyRange(fy);
  const senders = senderDomains.map((domain) => `(from:${domain} {has:attachment invoice receipt premium statement})`);
  return `after:${Math.floor(start / 1000) - 1} before:${Math.floor(end / 1000)} {${[...TERMS, ...senders].join(' ')}} -in:spam -in:trash -in:sent${extra ? ' ' + extra : ''}`;
}

export async function discoverCandidate(
  c: ItrCollections, email: EmailSource, run: Run, ref: RemoteEmailRef,
  settings: Pick<Settings, 'senderDomains'>, signal: AbortSignal,
  targeted?: { from: number; to: number; statementId: string },
) {
  const message = await email.getMessage(run.userId, ref, signal);
  signal.throwIfAborted();
  if (!message && targeted) throw new Error('Mailbox disconnected during search');
  if (!message || message.isTrash || (message.folders.includes('sent') && !message.folders.includes('inbox'))) return;
  const range = targeted ? { start: targeted.from, end: targeted.to } : fyRange(run.fy);
  if (message.date < range.start || message.date >= range.end) return;

  const fy = targeted ? fyOf(message.date) : run.fy;
  const domain = message.fromEmail.split('@').at(-1)?.toLowerCase();
  const sender = settings.senderDomains.some((item) => domain === item || domain?.endsWith('.' + item));
  const attachments = message.attachments.filter((item) => {
    if (item.size > MAX_ITR_FILE_BYTES) return false;
    const kind = detectDocumentKind(item.mimeType, item.filename);
    if (kind === 'pdf' || kind === 'docx') return true;
    if (STATEMENT_FILE.test(item.filename)) return DOCUMENT_NAME.test(item.filename) || /statement/i.test(message.subject);
    return kind === 'image' && item.size >= MIN_IMAGE_BYTES && !DECORATIVE_IMAGE.test(item.filename);
  }).slice(0, 50);
  if (!attachments.length && (!BILLING_BODY.test(message.subject + '\n' + message.snippet)
    || skipReasonForNotice(message.subject, message.snippet))) return;

  const saved = await email.saveCandidate(run.userId, ref, message, attachments);
  if (!saved) return;
  const candidates = saved.attachments.length ? saved.attachments : [undefined];
  for (const attachment of candidates) {
    signal.throwIfAborted();
    const now = Date.now();
    const bill: Bill = {
      _id: randomUUID(), userId: run.userId, fy, runId: run._id, accountId: ref.accountId,
      origin: 'gmail', mailbox: ref.mailbox, messageId: saved.message._id,
      ...(attachment ? { attachmentId: attachment._id } : {}),
      documentSource: attachment ? 'attachment' : 'email_body',
      filename: attachment?.filename ?? 'email.txt', mimeType: attachment?.mimeType ?? 'text/plain',
      subject: saved.message.subject, fromEmail: saved.message.fromEmail, emailDate: saved.message.date,
      reasons: ['gmail_query', ...(sender ? ['sender_domain' as const] : []),
        ...(attachment && DOCUMENT_NAME.test(attachment.filename) ? ['attachment_name' as const] : [])],
      status: 'candidate', ...(targeted ? { standalone: true } : {}), createdAt: now, updatedAt: now,
    };
    try {
      const identity = { userId: run.userId, fy, messageId: bill.messageId, attachmentId: bill.attachmentId ?? { $exists: false } };
      await c.bills.updateOne(identity, {
        $setOnInsert: bill,
        ...(targeted ? { $addToSet: { statementSearchIds: targeted.statementId } } : {}),
      }, { upsert: true });
      if (ref.mailbox) await c.bills.updateOne({ ...identity, mailbox: { $exists: false } }, { $set: { mailbox: ref.mailbox } });
      await c.bills.updateOne({ ...identity, $or: [{ status: { $in: ['candidate', 'processing'] }, runId: { $ne: run._id } }, { storedOnly: true, status: 'needs_review', originalReady: { $ne: true } }] }, {
        $set: { runId: run._id, mailbox: ref.mailbox, status: 'candidate', updatedAt: now, ...(targeted ? { standalone: true } : {}) },
        $unset: { storedOnly: '' },
      });
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
    }
  }
}
