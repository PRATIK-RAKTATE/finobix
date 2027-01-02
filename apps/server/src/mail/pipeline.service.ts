import { randomUUID } from 'node:crypto';
import type { Filter } from 'mongodb';
import { logger } from '../brainer/observe.js';
import { extractDocumentText, MIN_IMAGE_BYTES } from '../email/services/document.service.js';
import { AiPausedError } from '../shared/ai-credits.js';
import { FreeAiIncompleteError } from '../shared/free-ai.js';
import { isRetryableAi, type ClassifyInput, type Extracted, type MailAi } from './ai.service.js';
import { FAILED_RETRY_AFTER_MS, FAILED_RETRY_ROUNDS, MAX_ATTEMPTS, type MailAttachment, type MailCollections, type MailExtract, type MailMessage } from './models.js';

export { MAX_ATTEMPTS };
import { ruleType } from './rules.js';
import type { MailStore } from './store.service.js';
import { classifyText, fitText, looksLikePayment } from './text.js';

/** Emails per classify call. The answer is a few short fields per email, so a big batch stays fast. */
const CLASSIFY_BATCH = 40;
const CLASSIFY_TEXT_CHARS = 1000;
const EXTRACT_TEXT_CHARS = 20_000;
/** The body never takes more than this when attachments wait to be read; attachments share the rest. */
const BODY_TEXT_CHARS = 8000;
const MAX_ATTACHMENTS_READ = 3;
const MAX_ATTACHMENT_READ_BYTES = 8 * 1024 * 1024;
const CLAIM_MS = 5 * 60_000;
/** Below this confidence a mail the model called non-financial is still extracted, so money mail is not lost. */
const LOW_CONFIDENCE = 0.5;
const READABLE_ATTACHMENT = /pdf|word|officedocument|spreadsheet|excel|csv|text\/plain|text\/html|image\/(?:png|jpe?g|webp)|\.(?:png|jpe?g|webp)$/i;
/** Logos and social icons attached to newsletters are not bills. */
const DECORATIVE_IMAGE = /^(?:image\d*|logo|icon|banner|spacer|signature|footer|header|facebook|twitter|linkedin|instagram|youtube)[\w -]*\./i;
/** Scanned pages / photos sent to the vision model per mail. */
const MAX_IMAGES = 3;

export type SourceText = { text: string; attachmentsRead: string[]; images: string[]; locked: string[] };

/** The attachments the AI reads with a mail. */
export function attachmentsAiReads(attachments: MailAttachment[]): MailAttachment[] {
  return attachments
    .filter((a) => a.status === 'stored' && a.storageKey && a.size <= MAX_ATTACHMENT_READ_BYTES && READABLE_ATTACHMENT.test(`${a.mimeType} ${a.filename}`))
    .filter((a) => !/^image\//i.test(a.mimeType) || (a.size >= MIN_IMAGE_BYTES && !DECORATIVE_IMAGE.test(a.filename)))
    .slice(0, MAX_ATTACHMENTS_READ);
}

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

export function toMailExtract(e: Extracted, mailDate: Date, source: string, attachmentsRead: string[],
  extra: { fromImages?: boolean; lockedAttachments?: string[] } = {}): MailExtract {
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
    moneyMoved: e.moneyMoved && e.direction !== 'none',
    fromImages: extra.fromImages ?? false,
    lockedAttachments: extra.lockedAttachments ?? [],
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
    /** Emails AI-summarized per user per 24 h; 0 = no limit. */
    private readonly dailyLimit: number,
    /** Previously saved PDF passwords, tried on locked attachments. */
    private readonly passwords: (userId: string) => Promise<string[]> = async () => [],
    /** Runs after an extraction: adds the payment to transactions and ITR bills. */
    private readonly afterExtract?: (doc: MailMessage) => Promise<void>,
    /** AI cannot sort (decision) or read (text) mail now: it stays waiting, unclaimed. */
    private readonly aiPaused: (job: 'decision' | 'text') => Promise<boolean> = async () => false,
  ) {}

  private claimable(stage: MailMessage['stage']): Filter<MailMessage> {
    return { stage, attempts: { $lt: MAX_ATTEMPTS }, $or: [{ claimUntil: null }, { claimUntil: { $lte: new Date() } }] };
  }

  private async underDailyLimit(userId: string): Promise<boolean> {
    if (!this.dailyLimit) return true;
    const since = new Date(Date.now() - 86_400_000);
    return await this.c.messages.countDocuments({ userId, classifiedAt: { $gte: since } }, { limit: this.dailyLimit }) < this.dailyLimit;
  }

  /** The next user with work at this stage who is under today's AI limit, round robin. */
  private async nextUser(stage: MailMessage['stage']): Promise<string | undefined> {
    const users = (await this.c.messages.distinct('userId', this.claimable(stage))).sort();
    for (let k = 0; k < users.length; k++) {
      const userId = users[(this.turn + k) % users.length];
      if (stage === 'classified' || await this.underDailyLimit(userId)) {
        this.turn = (this.turn + k + 1) % Math.max(1, users.length);
        return userId;
      }
    }
    return undefined;
  }

  private async claim(userId: string, stage: MailMessage['stage'], limit: number): Promise<MailMessage[]> {
    const ids = (await this.c.messages
      .find({ ...this.claimable(stage), userId }, { projection: { _id: 1 }, sort: { aiPriority: 1, date: -1 }, limit })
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
    if (error instanceof AiPausedError) {
      // Not this mail's fault: back to waiting as if it was never claimed.
      const tokens = [...new Set(docs.map((d) => d.claimToken))];
      await this.c.messages.updateMany(
        { _id: { $in: docs.map((d) => d._id) }, claimToken: { $in: tokens } },
        { $set: { claimToken: null, claimUntil: error.retryAfterMs ? new Date(Date.now() + error.retryAfterMs) : null, updatedAt: new Date() }, $inc: { attempts: -1 } },
      );
      return;
    }
    const retry = isRetryableAi(error);
    const message = error instanceof Error ? error.message.slice(0, 300) : 'AI step failed';
    for (const d of docs) {
      await this.c.messages.updateOne(
        { _id: d._id, claimToken: d.claimToken },
        {
          $set: {
            error: message,
            claimToken: null,
            // One free model was busy: wait before the next try, but count this one.
            claimUntil: retry || error instanceof FreeAiIncompleteError ? new Date(Date.now() + backoffMs(d.attempts)) : null,
            updatedAt: new Date(),
            // A temporary failure (budget, rate limit) doesn't use up the attempts.
            ...(retry ? { attempts: Math.max(0, d.attempts - 1) } : {}),
          },
        },
      );
    }
  }

  /**
   * Gives mail that failed its AI step a fresh set of attempts, up to
   * FAILED_RETRY_ROUNDS times and at least FAILED_RETRY_AFTER_MS after its last
   * failure, so a fixed bug or a bad hour at the provider doesn't leave it failed.
   * Includes mail whose last attempt ended with the server stopping (no error saved).
   */
  async retryFailed(now = new Date()): Promise<number> {
    const result = await this.c.messages.updateMany(
      {
        stage: { $in: ['stored', 'classified'] },
        attempts: { $gte: MAX_ATTEMPTS },
        updatedAt: { $lte: new Date(now.getTime() - FAILED_RETRY_AFTER_MS) },
        $and: [
          { $or: [{ claimToken: null }, { claimUntil: { $lte: now } }] },
          { $or: [{ failedRetries: { $exists: false } }, { failedRetries: { $lt: FAILED_RETRY_ROUNDS } }] },
        ],
      },
      { $set: { attempts: 0, error: null, claimUntil: null, claimToken: null, updatedAt: now }, $inc: { failedRetries: 1 } },
    );
    return result.modifiedCount;
  }

  /** Classifies one batch; false when there is nothing to do. */
  async classifyOnce(targetUserId?: string): Promise<boolean> {
    if (await this.aiPaused('decision')) return false;
    const userId = targetUserId ?? await this.nextUser('stored');
    if (!userId || (targetUserId && !(await this.underDailyLimit(userId)))) return false;
    const claimed = await this.claim(userId, 'stored', CLASSIFY_BATCH);
    if (!claimed.length) return !targetUserId;
    // OTPs, sign-in alerts and social notifications are sorted by rule, without an AI call.
    const docs: MailMessage[] = [];
    for (const d of claimed) {
      const type = ruleType(d);
      if (!type) {
        docs.push(d);
        continue;
      }
      const now = new Date();
      await this.c.messages.updateOne(
        { _id: d._id, claimToken: d.claimToken },
        { $set: { isFinance: false, mailType: type, categoryId: 'uncategorized', confidence: 1, classifiedAt: now, stage: 'done', attempts: 0, error: null, claimToken: null, claimUntil: null, updatedAt: now } },
      );
    }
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
      text: classifyText(d.textHead, CLASSIFY_TEXT_CHARS),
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
        // Unsure, or "not finance" for a mail that shows a payment: read it anyway, so money mail is not lost.
        const extract = a.isFinance || a.confidence < LOW_CONFIDENCE || looksLikePayment(d.textHead, d.attachments.map((x) => x.filename));
        await this.c.messages.updateOne(
          { _id: d._id, claimToken: d.claimToken },
          {
            $set: {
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
      if (!(error instanceof AiPausedError)) logger.warn({ event: 'mail_classify_failed', userId, count: docs.length, reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
      await this.fail(docs, error);
    }
    return true;
  }

  /** Extracts one finance message; false when there is nothing to do. */
  async extractOnce(targetUserId?: string): Promise<boolean> {
    if (await this.aiPaused('decision')) return false;
    const userId = targetUserId ?? await this.nextUser('classified');
    if (!userId) return false;
    const [doc] = await this.claim(userId, 'classified', 1);
    if (!doc) return !targetUserId;
    try {
      const { text, attachmentsRead, images, locked } = await this.sourceText(doc);
      const input = { from: doc.from, subject: doc.subject, date: istDate(doc.date), text };
      // Scanned bills: no attachment had a text layer, so the pages go to the vision model.
      const fromImages = images.length > 0 && attachmentsRead.length === 0;
      const extracted = fromImages
        ? await this.ai.extractImages(userId, input, images, doc._id)
        : await this.ai.extract(userId, input, doc._id);
      const now = new Date();
      const extract = toMailExtract(extracted, doc.date, `${doc.subject}\n${text}`, attachmentsRead, { fromImages, lockedAttachments: locked });
      // The reader saw the whole mail: its type wins over a "not finance" or unsure sort, never over the user's.
      const retype = extracted.type && !doc.userCorrected && (!doc.isFinance || (doc.confidence ?? 1) < LOW_CONFIDENCE) && extracted.moneyMoved
        ? { mailType: extracted.type, isFinance: true } : {};
      await this.c.messages.updateOne(
        { _id: doc._id, claimToken: doc.claimToken },
        {
          $set: {
            ...retype,
            extract,
            // Only finance mail gets an AI summary; the classify step no longer writes one.
            ...(extract.summary ? { summary: extract.summary } : {}),
            extractedAt: now,
            posting: null,
            // Posted right below; the catch-up loop takes it only if that didn't finish.
            postClaimUntil: new Date(now.getTime() + CLAIM_MS),
            stage: 'extracted',
            attempts: 0,
            error: null,
            claimToken: null,
            claimUntil: null,
            updatedAt: now,
          },
          // The match keys include the extracted amount and references: index the mail again.
          $unset: { match: '' },
        } as never,
      );
      await this.afterExtract?.({ ...doc, ...retype, extract, extractedAt: now, stage: 'extracted', posting: null, claimToken: null });
    } catch (error) {
      if (!(error instanceof AiPausedError)) logger.warn({ event: 'mail_extract_failed', userId, id: doc._id, reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
      await this.fail([doc], error);
    }
    return true;
  }

  /**
   * Body plus the text of up to three readable attachments, fitted for the model.
   * The body keeps at most BODY_TEXT_CHARS when there are attachments to read, and each attachment
   * gets an equal share of the rest. Long text keeps its start, its total lines and its end.
   * Locked PDFs are opened with the user's saved passwords; scanned PDFs and photos come back as
   * page images for the vision model.
   */
  async sourceText(doc: MailMessage): Promise<SourceText> {
    const body = await this.store.text(doc);
    const attachmentsRead: string[] = [];
    const images: string[] = [];
    const locked: string[] = [];
    const readable = attachmentsAiReads(doc.attachments);
    const texts: { filename: string; text: string }[] = [];
    let passwords: string[] | undefined;
    for (const a of readable) {
      try {
        const bytes = await this.store.attachmentBytes(doc.userId, a.storageKey!);
        let result = await extractDocumentText({ bytes, mimeType: a.mimeType, filename: a.filename, passwords: [] });
        if (!result.ok && result.reason === 'needs_password') {
          passwords ??= await this.passwords(doc.userId).catch(() => []);
          if (passwords.length) result = await extractDocumentText({ bytes, mimeType: a.mimeType, filename: a.filename, passwords });
          if (!result.ok && result.reason === 'needs_password') locked.push(a.filename);
        }
        if (!result.ok) continue;
        // A scanned PDF can carry a little text (a header); its pages still go to vision.
        if (result.images.length) {
          images.push(...result.images.slice(0, Math.max(0, MAX_IMAGES - images.length)));
        } else if (result.text.trim()) {
          texts.push({ filename: a.filename, text: result.text });
          attachmentsRead.push(a.filename);
        }
      } catch {
        // An unreadable attachment doesn't stop the extraction.
      }
    }
    const attachmentChars = texts.reduce((n, t) => n + t.text.length, 0);
    const bodyBudget = texts.length ? Math.max(BODY_TEXT_CHARS, EXTRACT_TEXT_CHARS - attachmentChars - 60 * texts.length) : EXTRACT_TEXT_CHARS;
    let text = fitText(body, Math.min(bodyBudget, EXTRACT_TEXT_CHARS));
    const share = texts.length ? Math.floor((EXTRACT_TEXT_CHARS - text.length) / texts.length) - 40 : 0;
    for (const t of texts) text += `\n\nAttachment "${t.filename}":\n${fitText(t.text, Math.max(0, share))}`;
    return { text: text.slice(0, EXTRACT_TEXT_CHARS), attachmentsRead, images, locked };
  }
}
