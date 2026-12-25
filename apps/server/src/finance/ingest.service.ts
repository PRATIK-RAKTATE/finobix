import { randomUUID } from 'node:crypto';
import { isFinancialEmail, isFinancialSmsCandidate, isNonTransactionNotice, isPhoneNumberSender, parseEmail, parseSms, shouldIngestSms, type EmailInput, type ParsedSms, type RawSms } from '@finobix/parsers';
import type { AnyBulkWriteOperation } from 'mongodb';
import { claimLegacyEmail } from './email-source-ref.js';
import type { FinanceCollections, RawMessageDoc, TransactionDoc } from './models.js';
import { fromParsed, type TransactionsService } from './transactions.service.js';

export interface IngestResult {
  received: number;
  /** New transactions stored. */
  transactions: number;
  /** Messages already received before (retries are safe). */
  alreadyReceived: number;
  /** Same spend already recorded from another message. */
  duplicates: number;
  /** Not financial, or not a completed transaction. */
  ignored: number;
  /** Rules could not parse; queued for AI extraction. */
  queuedForAi: number;
}

export interface ReparseResult {
  scanned: number;
  /** Rule-made transactions refreshed with the new rules. */
  updated: number;
  /** Messages that now parse into a new transaction. */
  created: number;
  /** Messages now ignored (promos, notices); their transactions soft-deleted. */
  removed: number;
  unchanged: number;
}

export class IngestService {
  constructor(
    private readonly c: FinanceCollections,
    private readonly transactions: TransactionsService,
  ) {}

  /**
   * Stores the raw message (once), then applies the parse result. Safe to call
   * again with the same message: the unique index makes it a no-op.
   */
  private async ingestOne(
    userId: string,
    raw: Omit<RawMessageDoc, '_id' | 'userId' | 'status' | 'transactionId' | 'attempts' | 'claimUntil' | 'error' | 'createdAt' | 'updatedAt'>,
    parsed: ParsedSms | null,
    result: IngestResult,
    aiFallback: boolean,
  ) {
    const now = new Date();
    const doc: RawMessageDoc = {
      ...raw,
      _id: randomUUID(),
      userId,
      status: parsed ? 'parsed' : aiFallback ? 'pending_ai' : 'ignored',
      transactionId: null,
      attempts: 0,
      claimUntil: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    // Email ingested before mailbox-scoped references: claim the old record instead of storing it again.
    const scopedEmail = raw.source === 'email' && /^[^:]+:/.test(raw.sourceRef) && !raw.sourceRef.startsWith('legacy:');
    if (scopedEmail && await claimLegacyEmail(this.c, userId, raw.sourceRef.slice(raw.sourceRef.indexOf(':') + 1), raw.sourceRef)) {
      result.alreadyReceived++;
      return;
    }
    const upsert = await this.c.rawMessages.updateOne(
      { userId, source: raw.source, sourceRef: raw.sourceRef },
      { $setOnInsert: doc },
      { upsert: true },
    );
    if (!upsert.upsertedId) {
      result.alreadyReceived++;
      return;
    }
    if (!parsed) {
      if (aiFallback) result.queuedForAi++;
      else result.ignored++;
      return;
    }
    // Bank alerts from a plain mobile number can be spoofed: they need the user's
    // confirmation and never change balances.
    const unverified = raw.source === 'sms' && isPhoneNumberSender(raw.sender);
    if (parsed.balance && !unverified) await this.transactions.recordBalance(userId, parsed.balance, raw.sourceRef);
    if (!parsed.transaction) {
      result.ignored++;
      return;
    }
    const stored = await this.transactions.insert(
      userId,
      { ...fromParsed(parsed.transaction, raw.sourceRef), ...(unverified ? { status: 'needs_review' as const } : {}), rawMessageId: doc._id },
      { checkDuplicates: true },
    );
    await this.c.rawMessages.updateOne(
      { _id: doc._id },
      { $set: { status: stored.duplicateOf ? 'duplicate' : 'parsed', transactionId: stored.doc._id, updatedAt: new Date() } },
    );
    if (stored.created) result.transactions++;
    else result.duplicates++;
  }

  /** The receipt acknowledges durable storage. Rules and extraction run on the worker. */
  async receiveSms(userId: string, deviceId: string, messages: RawSms[]) {
    const acknowledged: string[] = [];
    const excluded: string[] = [];
    const writes: AnyBulkWriteOperation<RawMessageDoc>[] = [];
    const now = new Date();
    for (const sms of messages) {
      if (!isFinancialSmsCandidate(sms)) {
        excluded.push(sms.id);
        continue;
      }
      const key = { userId, source: 'sms' as const, sourceRef: `${deviceId}:${sms.id}` };
      writes.push({ updateOne: {
        filter: key,
        update: { $setOnInsert: {
          ...key, _id: randomUUID(), deviceId, sender: sms.address, subject: null, body: sms.body,
          receivedAt: new Date(sms.date), status: 'pending_rules', transactionId: null,
          attempts: 0, claimUntil: null, error: null, createdAt: now, updatedAt: now,
        } },
        upsert: true,
      } });
      acknowledged.push(sms.id);
    }
    if (writes.length) await this.c.rawMessages.bulkWrite(writes, { ordered: false, writeConcern: { w: 'majority', j: true } });
    return { acknowledged, excluded };
  }

  async processNextSms(): Promise<boolean> {
    const now = new Date();
    const claimUntil = new Date(now.getTime() + 60_000);
    const raw = await this.c.rawMessages.findOneAndUpdate(
      { status: 'pending_rules', $or: [{ claimUntil: null }, { claimUntil: { $lte: now } }] },
      { $set: { claimUntil }, $inc: { attempts: 1 } },
      { sort: { receivedAt: -1 }, returnDocument: 'after' },
    );
    if (!raw) return false;
    try {
      await this.classifySms(raw, claimUntil);
    } catch (error) {
      await this.c.rawMessages.updateOne({ _id: raw._id, status: 'pending_rules', claimUntil }, {
        $set: {
          status: raw.attempts >= 5 ? 'failed' : 'pending_rules',
          claimUntil: raw.attempts >= 5 ? null : new Date(Date.now() + 30_000 * raw.attempts),
          error: 'SMS classification failed', updatedAt: new Date(),
        },
      });
      throw error;
    }
    return true;
  }

  private async classifySms(raw: RawMessageDoc, claimUntil: Date) {
    const sms = { id: raw.sourceRef, address: raw.sender, body: raw.body ?? '', date: raw.receivedAt.getTime() };
    const parsed = parseSms(sms);
    const unverified = isPhoneNumberSender(raw.sender);
    const needsExtraction = !unverified && !isNonTransactionNotice(sms.body);
    let status: RawMessageDoc['status'] = parsed ? 'parsed' : needsExtraction ? 'pending_ai' : 'ignored';
    if (parsed?.balance && !unverified) await this.transactions.recordBalance(raw.userId, parsed.balance, raw.sourceRef);
    let transactionId = null;
    if (parsed?.transaction) {
      const stored = await this.transactions.insert(raw.userId, {
        ...fromParsed(parsed.transaction, raw.sourceRef), rawMessageId: raw._id,
        ...(unverified ? { status: 'needs_review' as const } : {}),
      }, { checkDuplicates: true });
      transactionId = stored.doc._id;
      if (stored.duplicateOf) status = 'duplicate';
    }
    await this.c.rawMessages.updateOne({ _id: raw._id, status: 'pending_rules', claimUntil },
      { $set: { status, transactionId, attempts: 0, claimUntil: null, error: null, updatedAt: new Date() } });
  }

  async ingestSms(userId: string, deviceId: string, messages: RawSms[]): Promise<IngestResult> {
    const result: IngestResult = { received: messages.length, transactions: 0, alreadyReceived: 0, duplicates: 0, ignored: 0, queuedForAi: 0 };
    for (const sms of messages) {
      const parsed = parseSms(sms);
      if (!shouldIngestSms(sms, parsed)) {
        result.ignored++;
        continue;
      }
      await this.ingestOne(
        userId,
        {
          source: 'sms',
          sourceRef: `${deviceId}:${sms.id}`,
          deviceId,
          sender: sms.address,
          subject: null,
          body: sms.body.slice(0, 2000),
          receivedAt: new Date(sms.date),
        },
        parsed,
        result,
        // Unparsed business SMS with an amount are rare formats; let the AI try.
        !parsed,
      );
    }
    return result;
  }

  /**
   * Re-runs the current SMS rules over stored raw SMS, after a parser update.
   * - Messages that should no longer be stored (promos, notices) are marked
   *   ignored and their rule-made transactions are soft-deleted.
   * - Rule-parsed transactions get their parsed fields refreshed; a category
   *   the user chose is kept.
   * - Messages that now parse (were ignored / waiting for AI) become transactions.
   * - Balances are re-recorded from each message.
   * AI-read messages (ai_done) are left alone. Safe to run more than once.
   */
  async reparseSms(userId?: string): Promise<ReparseResult> {
    const result: ReparseResult = { scanned: 0, updated: 0, created: 0, removed: 0, unchanged: 0 };
    const cursor = this.c.rawMessages.find({ source: 'sms', status: { $nin: ['ai_done', 'pending_rules'] }, ...(userId ? { userId } : {}) });
    for await (const raw of cursor) {
      if (raw.body === undefined || raw.transactionPurged) continue;
      result.scanned++;
      const sms: RawSms = { id: raw.sourceRef, address: raw.sender, body: raw.body, date: raw.receivedAt.getTime() };
      const parsed = parseSms(sms);
      const now = new Date();
      const tx = raw.transactionId ? await this.c.transactions.findOne({ _id: raw.transactionId, userId: raw.userId }) : null;

      const unverified = isPhoneNumberSender(raw.sender);
      await this.c.balances.deleteMany({ userId: raw.userId, sourceRef: raw.sourceRef });
      if (parsed?.balance && !unverified) await this.transactions.recordBalance(raw.userId, parsed.balance, raw.sourceRef);

      if (!shouldIngestSms(sms, parsed)) {
        if (tx && !tx.deletedAt && tx.source === 'sms' && tx.categorySource !== 'user' && !tx.note) {
          await this.c.transactions.updateOne({ _id: tx._id }, { $set: { deletedAt: now, updatedAt: now } });
          result.removed++;
        }
        if (raw.status !== 'ignored') {
          await this.c.rawMessages.updateOne({ _id: raw._id }, { $set: { status: 'ignored', claimUntil: null, updatedAt: now } });
          if (!tx) result.removed++;
        } else result.unchanged++;
        continue;
      }

      if (!parsed?.transaction) {
        result.unchanged++;
        continue;
      }
      const fresh = fromParsed(parsed.transaction, raw.sourceRef);
      if (tx && tx.source === 'sms') {
        const rule = tx.categorySource === 'user' ? null : await this.transactions.matchCategoryRule(raw.userId, fresh.counterparty);
        const $set: Partial<TransactionDoc> = {
          direction: fresh.direction,
          amountPaise: fresh.amountPaise,
          institution: fresh.institution,
          accountKind: fresh.accountKind,
          accountLast4: fresh.accountLast4,
          cardLast4: fresh.cardLast4 ?? null,
          financeAccountId: await this.transactions.financeAccountId(raw.userId, fresh),
          channel: fresh.channel,
          counterparty: fresh.counterparty,
          reference: fresh.reference,
          balancePaise: fresh.balancePaise,
          ...(rule ? { categoryId: rule.categoryId, categorySource: 'rule' as const, categoryRuleId: rule._id }
            : tx.categorySource === 'rule' && !tx.categoryRuleId ? { categoryId: fresh.categoryId } : {}),
          updatedAt: now,
        };
        // Preserve a concurrent category edit while refreshing the parsed fields.
        const write = await this.c.transactions.updateOne({ _id: tx._id, updatedAt: tx.updatedAt, categorySource: tx.categorySource }, { $set });
        if (!write.matchedCount) {
          const { categoryId, categorySource, categoryRuleId, ...parsedFields } = $set;
          await this.c.transactions.updateOne({ _id: tx._id }, { $set: parsedFields });
        }
        result.updated++;
        continue;
      }
      if (!tx) {
        // A purge may have completed after the cursor read this message.
        if (raw.transactionId && await this.c.rawMessages.findOne({ _id: raw._id, transactionPurged: true })) continue;
        const stored = await this.transactions.insert(
          raw.userId,
          { ...fresh, ...(unverified ? { status: 'needs_review' as const } : {}), rawMessageId: raw._id },
          { checkDuplicates: true },
        );
        await this.c.rawMessages.updateOne(
          { _id: raw._id },
          { $set: { status: stored.duplicateOf ? 'duplicate' : 'parsed', transactionId: stored.doc._id, claimUntil: null, error: null, updatedAt: now } },
        );
        if (stored.created) result.created++;
        else result.unchanged++;
        continue;
      }
      result.unchanged++;
    }
    return result;
  }

  /** Financial emails from a connected Gmail account (called by the email module after each sync). */
  async ingestEmails(userId: string, emails: EmailInput[], accountId?: string): Promise<IngestResult> {
    const result: IngestResult = { received: emails.length, transactions: 0, alreadyReceived: 0, duplicates: 0, ignored: 0, queuedForAi: 0 };
    for (const email of emails) {
      if (!isFinancialEmail(email)) {
        result.ignored++;
        continue;
      }
      const parsed = parseEmail(email);
      await this.ingestOne(
        userId,
        {
          source: 'email',
          sourceRef: accountId ? accountId + ':' + email.id : email.id,
          deviceId: null,
          sender: email.fromEmail,
          subject: email.subject.slice(0, 300),
          body: email.text.slice(0, 8000),
          receivedAt: new Date(email.date),
        },
        parsed,
        result,
        // Receipts and bills from merchants need AI extraction.
        parsed === null,
      );
    }
    return result;
  }
}
