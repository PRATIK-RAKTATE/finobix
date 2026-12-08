import { randomUUID } from 'node:crypto';
import type { Filter } from 'mongodb';
import { logger } from '../brainer/observe.js';
import { extractDocumentText } from '../itr/services/document.service.js';
import { isRetryableAi, type ClassifyInput, type Extracted, type MailAi } from './ai.service.js';
import type { MailCollections, MailExtract, MailMessage } from './models.js';
import type { MailStore } from './store.service.js';

const CLASSIFY_BATCH = 15;
const CLASSIFY_TEXT_CHARS = 1500;
const EXTRACT_TEXT_CHARS = 20_000;
const ATTACHMENT_TEXT_CHARS = 6000;
const MAX_ATTACHMENTS_READ = 3;
const MAX_ATTACHMENT_READ_BYTES = 8 * 1024 * 1024;
const CLAIM_MS = 5 * 60_000;
export const MAX_ATTEMPTS = 5;
/** Below this confidence a mail the model called non-financial is still extracted, so money mail is not lost. */
const LOW_CONFIDENCE = 0.5;
const READABLE_ATTACHMENT = /pdf|word|officedocument|spreadsheet|excel|csv|text\/plain|text\/html/i;

const backoffMs = (attempts: number) => Math.min(60 * 60_000, 30_000 * 2 ** attempts);

/** YYYY-MM-DD in India time. */
export function istDate(d: Date): string {
  return new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

function moneyMinor(amount: number, currency: string): { minor: number; decimals: number } | null {
  try {
    const decimals = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
    return { minor: Math.round(amount * 10 ** decimals), decimals };
  } catch {
    return null;
  }
}

/** True when the amount as the model quoted it appears in the source text (separators ignored). */
export function grounded(amountText: string, amount: number, source: string): boolean {
  const norm = (s: string) => s.replace(/[,\s ]/g, '');
  const haystack = norm(source);
  const quoted = norm(amountText).replace(/^[^\d]+/, '');
  if (quoted && /\d/.test(quoted) && haystack.includes(quoted)) return true;
  // The model may drop trailing zeros: 2550.10 → 2550.1
  return amount > 0 && [amount.toFixed(2), String(amount)].some((v) => haystack.includes(v));
}

export function toMailExtract(e: Extracted, mailDate: Date, source: string, attachmentsRead: string[]): MailExtract {
  const rupees = e.currency === 'INR';
  const minor = !rupees && e.amount > 0 ? moneyMinor(e.amount, e.currency) : null;
  return {
    title: e.title.trim() || 'Untitled',
    direction: e.direction,
    amountPaise: rupees && e.amount > 0 ? Math.round(e.amount * 100) : null,
    foreignAmount: minor ? { currency: e.currency, amountMinor: minor.minor, decimals: minor.decimals } : null,
    txnDate: e.txnDate ?? istDate(mailDate),
    merchant: e.merchant?.trim() || null,
    invoiceNo: e.invoiceNo?.trim() || null,
    reference: e.reference?.trim() || null,
    accountLast4: e.accountLast4,
    upiVpa: e.upiVpa?.trim() || null,
    gstPaise: rupees && e.gstAmount !== null ? Math.round(e.gstAmount * 100) : null,
    summary: e.summary.trim(),
    itrSectionHint: e.itrSectionHint?.trim() || null,
    amountGrounded: e.amount > 0 && grounded(e.amountText, e.amount, source),
    attachmentsRead,
  };
}

/**
 * Background AI work on stored mail: every message is summarized and
 * classified (in batches), then finance messages are read in full, with the
 * text of their attachments, to extract the payment. Users take turns, so one
 * big mailbox does not hold up everyone else.
 */
export class MailPipeline {
  private turn = 0;

  constructor(
    private readonly c: MailCollections,
    private readonly store: MailStore,
    private readonly ai: MailAi,
    private readonly categories: () => Promise<{ id: string; label: string }[]>,
    private readonly dailyLimit: number,
  ) {}

  private claimable(stage: MailMessage['stage']): Filter<MailMessage> {
    return { stage, attempts: { $lt: MAX_ATTEMPTS }, $or: [{ claimUntil: null }, { claimUntil: { $lte: new Date() } }] };
  }

  /** The next user with work at this stage who is under today's AI limit, round robin. */
  private async nextUser(stage: MailMessage['stage']): Promise<string | undefined> {
    const users = (await this.c.messages.distinct('userId', this.claimable(stage))).sort();
    for (let k = 0; k < users.length; k++) {
      const userId = users[(this.turn + k) % users.length];
      const since = new Date(Date.now() - 86_400_000);
      const used = await this.c.messages.countDocuments({ userId, classifiedAt: { $gte: since } }, { limit: this.dailyLimit });
      if (stage === 'classified' || used < this.dailyLimit) {
        this.turn = (this.turn + k + 1) % Math.max(1, users.length);
        return userId;
      }
    }
    return undefined;
  }

  private async claim(userId: string, stage: MailMessage['stage'], limit: number): Promise<MailMessage[]> {
    const ids = (await this.c.messages
      .find({ ...this.claimable(stage), userId }, { projection: { _id: 1 }, sort: { date: -1 }, limit })
      .toArray()).map((d) => d._id);
    if (!ids.length) return [];
    const token = randomUUID();
    await this.c.messages.updateMany(
      { ...this.claimable(stage), userId, _id: { $in: ids } },
      { $set: { claimUntil: new Date(Date.now() + CLAIM_MS), claimToken: token }, $inc: { attempts: 1 } },
    );
    return this.c.messages.find({ userId, claimToken: token, stage }).toArray();
  }

  private async fail(docs: MailMessage[], error: unknown) {
    const retry = isRetryableAi(error);
    const message = error instanceof Error ? error.message.slice(0, 300) : 'AI step failed';
    for (const d of docs) {
      await this.c.messages.updateOne(
        { _id: d._id, claimToken: d.claimToken },
        {
          $set: {
            error: message,
            claimToken: null,
            claimUntil: retry ? new Date(Date.now() + backoffMs(d.attempts)) : null,
            updatedAt: new Date(),
            // A temporary failure (budget, rate limit) doesn't use up the attempts.
            ...(retry ? { attempts: Math.max(0, d.attempts - 1) } : {}),
          },
        },
      );
    }
  }

  /** Classifies one batch; false when there is nothing to do. */
  async classifyOnce(): Promise<boolean> {
    const userId = await this.nextUser('stored');
    if (!userId) return false;
    const docs = await this.claim(userId, 'stored', CLASSIFY_BATCH);
    if (!docs.length) return true;
    const categories = await this.categories();
    const ids = new Set(categories.map((c) => c.id));
    const inputs: ClassifyInput[] = docs.map((d, i) => ({
      i,
      from: d.from,
      subject: d.subject,
      date: istDate(d.date),
      labels: d.labelIds.filter((l) => l.startsWith('CATEGORY_') || l === 'IMPORTANT'),
      attachments: d.attachments.map((a) => a.filename),
      text: d.textHead.slice(0, CLASSIFY_TEXT_CHARS),
    }));
    try {
      const answers = await this.ai.classify(userId, inputs, categories, docs[0]._id);
      const byIndex = new Map(answers.map((a) => [a.i, a]));
      const now = new Date();
      for (const [i, d] of docs.entries()) {
        const a = byIndex.get(i);
        if (!a) {
          await this.fail([d], new Error('The model returned no answer for this email'));
          continue;
        }
        const extract = a.isFinance || a.confidence < LOW_CONFIDENCE;
        await this.c.messages.updateOne(
          { _id: d._id, claimToken: d.claimToken },
          {
            $set: {
              summary: a.summary.trim(),
              isFinance: a.isFinance,
              mailType: a.type,
              categoryId: ids.has(a.categoryId) ? a.categoryId : 'uncategorized',
              confidence: a.confidence,
              classifiedAt: now,
              stage: extract ? 'classified' : 'done',
              attempts: 0,
              error: null,
              claimToken: null,
              claimUntil: null,
              updatedAt: now,
            },
          },
        );
      }
    } catch (error) {
      logger.warn({ event: 'mail_classify_failed', userId, count: docs.length, reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
      await this.fail(docs, error);
    }
    return true;
  }

  /** Extracts one finance message; false when there is nothing to do. */
  async extractOnce(): Promise<boolean> {
    const userId = await this.nextUser('classified');
    if (!userId) return false;
    const [doc] = await this.claim(userId, 'classified', 1);
    if (!doc) return true;
    try {
      const { text, attachmentsRead } = await this.sourceText(doc);
      const extracted = await this.ai.extract(userId, { from: doc.from, subject: doc.subject, date: istDate(doc.date), text }, doc._id);
      const now = new Date();
      await this.c.messages.updateOne(
        { _id: doc._id, claimToken: doc.claimToken },
        {
          $set: {
            extract: toMailExtract(extracted, doc.date, `${doc.subject}\n${text}`, attachmentsRead),
            extractedAt: now,
            stage: 'extracted',
            attempts: 0,
            error: null,
            claimToken: null,
            claimUntil: null,
            updatedAt: now,
          },
        },
      );
    } catch (error) {
      logger.warn({ event: 'mail_extract_failed', userId, id: doc._id, reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
      await this.fail([doc], error);
    }
    return true;
  }

  /** Body plus the text of up to three readable attachments, capped for the model. */
  async sourceText(doc: MailMessage): Promise<{ text: string; attachmentsRead: string[] }> {
    let text = (await this.store.text(doc)).slice(0, EXTRACT_TEXT_CHARS);
    const attachmentsRead: string[] = [];
    const readable = doc.attachments
      .filter((a) => a.status === 'stored' && a.storageKey && a.size <= MAX_ATTACHMENT_READ_BYTES && READABLE_ATTACHMENT.test(`${a.mimeType} ${a.filename}`))
      .slice(0, MAX_ATTACHMENTS_READ);
    for (const a of readable) {
      if (text.length >= EXTRACT_TEXT_CHARS) break;
      try {
        const bytes = await this.store.attachmentBytes(doc.userId, a.storageKey!);
        const result = await extractDocumentText({ bytes, mimeType: a.mimeType, filename: a.filename, passwords: [] });
        if (result.ok && result.text.trim()) {
          text += `\n\nAttachment "${a.filename}":\n${result.text.slice(0, ATTACHMENT_TEXT_CHARS)}`;
          attachmentsRead.push(a.filename);
        }
      } catch {
        // An unreadable attachment doesn't stop the extraction.
      }
    }
    return { text: text.slice(0, EXTRACT_TEXT_CHARS), attachmentsRead };
  }
}
