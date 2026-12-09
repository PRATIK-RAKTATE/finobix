import { randomUUID } from 'node:crypto';
import type { ItrMailboxSearch } from '@finobix/contracts';
import type { Collection } from 'mongodb';
import { mailboxFailure, type EmailSource } from '../../email/services/attachment.service.js';
import type { RawMessageDoc } from '../../finance/models.js';
import type { MailBillInput, StoredMailBills } from '../../mail/post.service.js';
import { GmailApiError } from '../../email/services/gmail.service.js';
import { withoutGateways } from '../../mail/search.service.js';
import { ApiError } from '../../shared/http.js';
import { putImmutable, type BlobStore } from '../../shared/blob-store.js';
import { fyOf } from '../extraction.types.js';
import type { Bill, ItrCollections, Run, Statement, StatementRow, TransactionCollection } from '../models.js';
import type { MatchStatus } from '../statement.types.js';
import type { BillsService } from './bills.service.js';
import { discoverCandidate } from './discovery.service.js';
import { mailBillFields, mailMessageId, type MailBills } from './mail-bills.js';
import { aliasKeys, merchantTokens } from './match-rules.js';
import { formatPaise } from './money.js';
import { DAY } from './statement-corroboration.js';

const ROW_BATCH = 20;
const GMAIL_PARALLEL = 4;
const GMAIL_WORK_MS = 4_000;
const GMAIL_REQUEST_MS = 10_000;
/** Statement rows the stored-mail search covers in one worker job, so a job stays short and the search resumes where it stopped. */
const SAVED_CHUNK = 100;
const SAVED_SPAN_MS = 31 * DAY;
const WINDOW = 7 * DAY;
/** A row is done when the matcher linked it or the user decided. */
const FOUND: MatchStatus[] = ['auto_matched', 'confirmed', 'rejected', 'ignored'];
const PAYMENT_RECEIPT = /payment (?:successful|received|confirmed)|paid successfully/i;
const BILL_WORDS = /invoice|receipt|order confirmation|premium|payment (?:successful|received|confirmed)|paid successfully/i;
const dateTime = (date: string) => Date.parse(date + 'T00:00:00+05:30');

export function indianGrouping(amount: string) {
  const [whole, fraction] = amount.split('.');
  const grouped = whole.length > 3 ? whole.slice(0, -3).replace(/\B(?=(\d{2})+$)/g, ',') + ',' + whole.slice(-3) : whole;
  return fraction === undefined ? grouped : grouped + '.' + fraction;
}

/**
 * Finds `amount` written as a whole figure: "Rs.499", "₹ 499.00", "INR 1,499." — but not inside
 * another number ("1,499" for 499, "4.99", "499,000").
 */
export function amountPattern(amount: string) {
  const escaped = amount.replace(/[.]/g, '\\.');
  return new RegExp(`(?<!\\d)(?<!\\d[.,])${escaped}(?!\\d|[.,]\\d)`);
}

export function mentionsAmount(content: string, amount: string) {
  return amountPattern(amount).test(content);
}

export { withoutGateways };

export function invoiceEmailTerms(row: Pick<StatementRow, 'date' | 'ref' | 'merchant' | 'narration' | 'amountPaise'>, aliases: Record<string, string>) {
  const merchant = row.merchant ?? row.narration;
  const explicitAlias = Object.entries(aliases).find(([from]) => merchant.toLowerCase().includes(from.toLowerCase()))?.[1];
  const terms = withoutGateways(merchantTokens(explicitAlias ?? merchant).filter(token => /^[a-z0-9]{3,25}$/.test(token))).slice(0, 3);
  const fallback = terms.length ? [] : withoutGateways(merchantTokens(row.narration).filter(token => /^[a-z][a-z0-9]{2,24}$/.test(token))).slice(0, 3);
  const alias = [...aliasKeys(merchant, 'narration')].filter(term => /^[a-z0-9 ]{3,30}$/.test(term));
  const ref = row.ref?.match(/^[A-Za-z0-9/-]{5,64}$/)?.[0];
  const words = withoutGateways([...new Set([...alias, ...terms, ...fallback])]);
  const amount = formatPaise(row.amountPaise);
  const from = dateTime(row.date) - WINDOW;
  const to = dateTime(row.date) + WINDOW + DAY;
  // Indian invoices group as 1,23,456.00; also try the plain and Western forms.
  const indian = indianGrouping(amount);
  const western = amount.replace(/\B(?=(\d{3})+\.)/g, ',');
  const amounts = [...new Set([amount, western, indian].flatMap(value => [value, value.replace(/\.00$/, '')]))];
  const merchantQuery = words.length ? `{${words.map(word => '"' + word + '"').join(' ')}}` : '';
  const amountQuery = `{${amounts.map(value => '"' + value + '"').join(' ')}}`;
  const dateQuery = (start: number, end: number) => `after:${Math.floor(start / 1000) - 1} before:${Math.floor(end / 1000)}`;
  const sameDay = dateTime(row.date);
  const payment = merchantQuery ? `(${dateQuery(from, to)} ${merchantQuery} ${amountQuery})`
    : `(${dateQuery(sameDay, sameDay + DAY)} ${amountQuery})`;
  const query = ref ? `{(${dateQuery(from, to)} "${ref}") ${payment}}` : payment;
  return { words, ref, date: sameDay, amounts, amountPatterns: amounts.map(amountPattern), from, to, query };
}

export class InvoiceSearchService {
  constructor(
    private readonly c: ItrCollections, private readonly email: EmailSource, private readonly bills: BillsService,
    private readonly finance: TransactionCollection,
    private readonly raw: Collection<RawMessageDoc>, private readonly blobs: BlobStore,
    /** The full-mailbox store, when it is on: finds each row's bill by amount, date and narration. */
    private readonly storedMail?: { current?: StoredMailBills }, private readonly mailBills?: MailBills,
  ) {}

  /** Automatic work searches saved mail. The explicit action also authorizes Gmail for this search. */
  async queue(statement: Statement, options: { gmail?: boolean } = {}) {
    const resume = options.gmail && statement.emailSearchStatus === 'failed'
      && (statement.savedSearchPending || statement.gmailSearchConsent);
    const batch = resume && statement.gmailBatch;
    if (batch) {
      for (const mailbox of batch.mailboxes) delete mailbox.failure;
    }
    await this.c.statements.updateOne({ userId: statement.userId, _id: statement._id }, {
      $set: {
        emailSearchStatus: 'queued', updatedAt: Date.now(), searchPhaseStartedAt: Date.now(),
        ...(options.gmail ? { gmailSearchConsent: true } : {}),
        ...(resume ? {} : { savedSearchPending: true }),
        ...(batch ? { gmailBatch: batch } : {}),
      },
      $unset: { emailSearchError: '', ...(resume ? {} : {
        emailSearchAfter: '', savedSearchAfter: '', mailboxes: '', gmailBatch: '',
      }), ...(options.gmail ? {} : { gmailSearchConsent: '' }) },
    });
  }

  /**
   * The next `limit` debit rows after `after` that still need a bill. `cursor` is the last row looked at,
   * so the next call carries on from there; `exhausted` says no rows are left.
   */
  private async unmatched(statement: Statement, after = -1, limit = ROW_BATCH, maxSpan = Infinity) {
    const rows: StatementRow[] = [];
    let cursor = after;
    let oldest = Infinity;
    let newest = -Infinity;
    for (;;) {
      const batch = await this.c.rows.find({
        userId: statement.userId, statementId: statement._id, direction: 'debit', rowIndex: { $gt: cursor },
        'verification.corroboration': { $ne: 'conflict' },
      }).sort({ rowIndex: 1 }).limit(100).toArray();
      if (!batch.length) return { rows, cursor, exhausted: true };
      const matches = await this.c.matches.find({
        userId: statement.userId, source: 'statement', transactionId: { $in: batch.map(row => row._id) }, status: { $in: FOUND },
      }, { projection: { transactionId: 1 } }).toArray();
      const found = new Set(matches.map(match => match.transactionId));
      for (const row of batch) {
        if (found.has(row._id)) {
          cursor = row.rowIndex;
          continue;
        }
        const day = dateTime(row.date);
        oldest = Math.min(oldest, day);
        newest = Math.max(newest, day);
        if (newest - oldest > maxSpan) return { rows, cursor, exhausted: false };
        cursor = row.rowIndex;
        rows.push(row);
        if (rows.length >= limit) return { rows, cursor, exhausted: false };
      }
      if (batch.length < 100) return { rows, cursor, exhausted: true };
    }
  }

  /**
   * Finds bills in mail already on the server for the next chunk of rows, before Gmail is searched.
   * One call covers SAVED_CHUNK rows and saves where it stopped; `done` is true when every row is covered.
   * `changed` says bills were added, so the matcher should run. Stops early, without saving, when `shouldYield` says
   * a user request is waiting: the chunk is idempotent and runs again.
   */
  async stored(statement: Statement, signal: AbortSignal, shouldYield?: () => Promise<boolean>): Promise<{ done: boolean; changed: boolean }> {
    const { userId, _id } = statement;
    const filter = { userId, _id };
    if (statement.verification?.status !== 'verified') {
      await this.c.statements.updateOne(filter, { $set: { updatedAt: Date.now() }, $unset: { savedSearchPending: '', savedSearchAfter: '', emailSearchStatus: '' } });
      return { done: true, changed: false };
    }
    const settings = await this.bills.settings(userId);
    const { rows, cursor, exhausted } = await this.unmatched(statement, statement.savedSearchAfter ?? -1, SAVED_CHUNK, SAVED_SPAN_MS);
    const finish = async () => {
      await this.c.statements.updateOne(filter, exhausted
        ? { $set: { savedSearchAfter: cursor, searchPhaseStartedAt: Date.now(), updatedAt: Date.now(),
          ...(!statement.gmailSearchConsent ? { emailSearchStatus: 'reading' as const } : {}) }, $unset: { savedSearchPending: '' } }
        : { $set: { savedSearchAfter: cursor, updatedAt: Date.now() } });
      return { done: exhausted, changed };
    };
    let changed = false;
    if (!rows.length) return finish();
    const filters = rows.map(row => invoiceEmailTerms(row, settings.merchantAliases));
    const from = filters.reduce((earliest, filter) => Math.min(filter.from, earliest), Infinity);
    const to = filters.reduce((latest, filter) => Math.max(filter.to, latest), 0);
    const stored = this.email.savedCandidates?.(userId, from, to) ?? [];
    const store = this.storedMail?.current;
    if (store && this.mailBills) {
      const payments = rows.map(row => ({ amountPaise: row.amountPaise, date: row.date,
        text: [row.merchant, row.narration, row.ref, row.upiVpa].filter(Boolean).join(' ') }));
      for await (const input of store.forStatementRows(userId, payments, shouldYield)) {
        signal.throwIfAborted();
        if (await shouldYield?.()) return { done: false, changed };
        const messageId = mailMessageId(input.mailId);
        const known = await this.c.bills.findOne({ userId, messageId }, { projection: { _id: 1 } });
        const linked = await this.linkStoredBill(statement, input);
        changed ||= !known && linked;
      }
    }
    if (await shouldYield?.()) return { done: false, changed };
    // Index by local calendar day so each email is compared only to nearby debits.
    const byDay = new Map<number, typeof filters>();
    for (const filter of filters) {
      for (let date = filter.from; date < filter.to; date += DAY) {
        const key = Math.floor((date + 330 * 60_000) / DAY);
        const entries = byDay.get(key) ?? [];
        entries.push(filter);
        byDay.set(key, entries);
      }
    }
    const relevant = (when: number, subject: string, sender: string, body: string) => {
      const content = (subject + ' ' + sender + ' ' + body.slice(0, 15_000)).toLowerCase();
      if (!BILL_WORDS.test(content)) return false;
      const day = Math.floor((when + 330 * 60_000) / DAY);
      return byDay.get(day)?.some(filter =>
        (filter.ref && content.includes(filter.ref.toLowerCase())) ||
        (filter.amountPatterns.some(pattern => pattern.test(content)) &&
          (filter.words.some(merchant => content.includes(merchant)) ||
            (PAYMENT_RECEIPT.test(content) && day === Math.floor((filter.date + 330 * 60_000) / DAY)))));
    };
    const storedKeys = new Set<string>();
    const linkKnown = async (messageId: string) => (await this.c.bills.updateMany({ userId, messageId },
      { $addToSet: { statementSearchIds: _id } })).matchedCount > 0;
    for await (const message of stored) {
      signal.throwIfAborted();
      if (await shouldYield?.()) return { done: false, changed };
      if (!relevant(message.date, message.subject, message.fromEmail, message.textBody)) continue;
      storedKeys.add(message.accountId + ':' + message.gmailMessageId);
      const fy = fyOf(message.date);
      if (await linkKnown(message._id) || await this.reuseMail(statement, message.accountId, message.gmailMessageId)) continue;
      const mailbox = await this.email.mailbox?.(userId, message.accountId);
      const attachments = await this.email.savedAttachments?.(userId, message._id) ?? [];
      changed = true;
      let localAttachment = false;
      for (const attachment of attachments) {
        try {
          await this.email.getAttachment(userId, attachment._id, false);
        } catch (error) {
          if ((error as { status?: number }).status === 404) continue;
          throw error;
        }
        localAttachment = true;
        await this.insertStored({
          userId, fy, statementId: _id, messageId: message._id, accountId: message.accountId, mailbox,
          attachmentId: attachment._id, filename: attachment.filename, mimeType: attachment.mimeType, documentSource: 'attachment',
          emailDate: message.date, subject: message.subject, fromEmail: message.fromEmail,
        });
      }
      if (!localAttachment) await this.insertStored({
        userId, fy, statementId: _id, messageId: message._id, accountId: message.accountId, mailbox, filename: 'email.txt',
        mimeType: 'text/plain', documentSource: 'email_body', emailDate: message.date, subject: message.subject, fromEmail: message.fromEmail,
      });
    }
    const ingested = this.finance.find({
      userId, source: 'email', deletedAt: null, direction: 'debit', rawMessageId: { $type: 'string' },
      occurredAt: { $gte: new Date(from), $lt: new Date(to) },
    }).batchSize(100);
    const processTransactions = async (batch: Awaited<ReturnType<typeof ingested.toArray>>) => {
      const messages = await this.raw.find({ userId, _id: { $in: batch.map(txn => txn.rawMessageId!) }, source: 'email' }).toArray();
      const byId = new Map(messages.map(message => [message._id, message]));
      for (const txn of batch) {
        signal.throwIfAborted();
        if (await shouldYield?.()) return false;
        const raw = byId.get(txn.rawMessageId!);
        if (!raw?.body || !relevant(txn.occurredAt.getTime(), raw.subject ?? '', raw.sender, raw.body)) continue;
        if (storedKeys.has(raw.sourceRef) || await linkKnown(raw._id)) continue;
        const [accountId, gmailMessageId] = raw.sourceRef.split(':', 2);
        if (gmailMessageId && await this.reuseMail(statement, accountId, gmailMessageId)) continue;
        const fy = fyOf(raw.receivedAt.getTime());
        const storageKey = `itr/docs/email/${raw._id}/text`;
        await this.c.originals.updateOne({ userId, key: storageKey }, { $setOnInsert: { _id: randomUUID(), userId, key: storageKey } }, { upsert: true });
        await putImmutable(this.blobs, userId, storageKey, Buffer.from(raw.body), 'text/plain');
        await this.insertStored({
          userId, fy, statementId: _id, messageId: raw._id, accountId: gmailMessageId && accountId !== 'legacy' ? accountId : undefined,
          mailbox: gmailMessageId ? await this.email.mailbox?.(userId, accountId) : undefined,
          storageKey, filename: 'email.txt', mimeType: 'text/plain', documentSource: 'email_body',
          emailDate: raw.receivedAt.getTime(), subject: raw.subject ?? '', fromEmail: raw.sender, transactionId: txn._id,
        });
        changed = true;
      }
      return true;
    };
    let batch: Awaited<ReturnType<typeof ingested.toArray>> = [];
    for await (const txn of ingested) {
      batch.push(txn);
      if (batch.length < 100) continue;
      if (!(await processTransactions(batch))) return { done: false, changed };
      batch = [];
    }
    if (batch.length && !(await processTransactions(batch))) return { done: false, changed };
    return finish();
  }

  private async reuseMail(statement: Statement, accountId: string, gmailMessageId: string) {
    const input = await this.storedMail?.current?.forMessage(statement.userId, accountId, gmailMessageId);
    if (!input || !mailBillFields(input)) return false;
    return this.linkStoredBill(statement, input);
  }

  private async linkStoredBill(statement: Statement, input: MailBillInput) {
    if (!this.mailBills) return false;
    const ids = await this.mailBills.fromMail(statement.userId, input, { prefill: true });
    if (!ids.length) return false;
    await this.c.bills.updateMany({ userId: statement.userId, _id: { $in: ids } }, { $addToSet: { statementSearchIds: statement._id } });
    return true;
  }

  private async insertStored({ statementId, ...fields }: { statementId: string } & Pick<Bill, 'userId' | 'fy' | 'messageId' | 'accountId' | 'mailbox' | 'attachmentId'
      | 'storageKey' | 'filename' | 'mimeType' | 'documentSource' | 'emailDate' | 'subject' | 'fromEmail' | 'transactionId'>) {
    const now = Date.now();
    const bill: Bill = {
      ...fields, _id: randomUUID(), origin: 'gmail', status: 'candidate', standalone: true, storedOnly: true,
      originalReady: true, reasons: [], createdAt: now, updatedAt: now, statementSearchIds: [statementId],
    };
    await this.c.bills.updateOne({ userId: bill.userId, fy: bill.fy, messageId: bill.messageId, attachmentId: bill.attachmentId ?? { $exists: false } },
      { $setOnInsert: bill }, { upsert: true });
  }

  /** Checkpoints a row batch and the current Gmail pages before it moves on. */
  async remoteBatch(statement: Statement, signal: AbortSignal, shouldYield?: () => Promise<boolean>) {
    const { userId, _id, fy } = statement;
    const filter = { userId, _id };
    if (!statement.gmailSearchConsent || statement.verification?.status !== 'verified') {
      await this.c.statements.updateOne(filter, { $set: { emailSearchStatus: 'reading', updatedAt: Date.now() },
        $unset: { gmailBatch: '' } });
      return;
    }
    if (await shouldYield?.()) return;
    const settings = await this.bills.settings(userId);
    let batch = statement.gmailBatch;
    if (!batch) {
      const { rows, cursor, exhausted } = await this.unmatched(statement, statement.emailSearchAfter, ROW_BATCH);
      if (!rows.length) {
        await this.c.statements.updateOne(filter, { $set: { emailSearchStatus: 'reading', emailSearchAfter: cursor, updatedAt: Date.now() } });
        return;
      }
      const queries = rows.map(row => invoiceEmailTerms(row, settings.merchantAliases));
      const mailboxes = await this.email.searchMailboxes?.(userId) ?? [];
      if (!mailboxes.length || !this.email.searchPage) throw new ApiError('RESOURCE_CONFLICT', 'Connect a Gmail mailbox to search.');
      batch = {
        query: `{${queries.map(entry => entry.query).join(' ')}} {invoice receipt "tax invoice" "payment successful" "payment received" "payment confirmed" "paid successfully" premium has:attachment} -in:sent`,
        from: Math.min(...queries.map(entry => entry.from)), to: Math.max(...queries.map(entry => entry.to)),
        after: cursor, exhausted, mailboxes,
      };
      await this.c.statements.updateOne(filter, { $set: { gmailBatch: batch, emailSearchStatus: 'searching', updatedAt: Date.now() } });
    }
    const started = Date.now();
    const run: Run = { _id: randomUUID(), userId, fy, state: 'running', active: false, discovered: true, accountIds: [],
      emailsScanned: 0, startedAt: started, updatedAt: started };
    const { query, from, to, mailboxes, after, exhausted } = batch;
    const reportFailure = (mailbox: typeof mailboxes[number], error: unknown) => {
      signal.throwIfAborted();
      const report = mailboxFailure({ accountId: mailbox.accountId, mailbox: mailbox.email }, error);
      if (report.status === 'failed') mailbox.failure = report.reason;
    };
    const checkpoint = async () => {
      signal.throwIfAborted();
      await this.c.statements.updateOne(filter, { $set: { gmailBatch: batch!, updatedAt: Date.now() } });
    };
    const needPages = mailboxes.filter(mailbox => !mailbox.done && !mailbox.failure && !mailbox.pending?.length).slice(0, GMAIL_PARALLEL);
    if (needPages.length) {
      const request = AbortSignal.any([signal, AbortSignal.timeout(GMAIL_REQUEST_MS)]);
      await Promise.all(needPages.map(async mailbox => {
        try {
          const page = await this.email.searchPage!(userId, mailbox.accountId, query, mailbox.nextPage, request);
          mailbox.pending = page.ids;
          mailbox.nextPage = page.nextPage;
          mailbox.done = !page.ids.length && !page.nextPage;
        } catch (error) {
          if (error instanceof GmailApiError && error.status === 400) delete mailbox.nextPage;
          reportFailure(mailbox, error);
        }
      }));
      await checkpoint();
    }
    while (Date.now() - started < GMAIL_WORK_MS && !(await shouldYield?.())) {
      const pending = mailboxes.filter(mailbox => !mailbox.failure).flatMap(mailbox =>
        (mailbox.pending ?? []).slice(0, GMAIL_PARALLEL).map(id => ({ mailbox, id }))).slice(0, GMAIL_PARALLEL);
      if (!pending.length) break;
      const request = AbortSignal.any([signal, AbortSignal.timeout(GMAIL_REQUEST_MS)]);
      await Promise.all(pending.map(async ({ mailbox, id }) => {
        try {
          if (!(await this.reuseMail(statement, mailbox.accountId, id))) {
            await discoverCandidate(this.c, this.email, run, { accountId: mailbox.accountId, mailbox: mailbox.email, gmailMessageId: id },
              settings, request, { from, to, statementId: _id });
          }
        } catch (error) {
          if (!(error instanceof GmailApiError && error.status === 404)) {
            reportFailure(mailbox, error);
            return;
          }
        }
        mailbox.pending = mailbox.pending?.filter(messageId => messageId !== id);
        mailbox.done = !mailbox.pending?.length && !mailbox.nextPage;
      }));
      await checkpoint();
    }
    if (mailboxes.some(mailbox => !mailbox.done && !mailbox.failure)) return;

    const reports = new Map((statement.mailboxes ?? []).map(result => [result.accountId, result]));
    for (const { accountId, email, failure } of mailboxes) {
      const report: ItrMailboxSearch = failure ? { accountId, email, status: 'failed', reason: failure } : { accountId, email, status: 'searched' };
      reports.set(accountId, report);
    }
    const failed = mailboxes.some(mailbox => mailbox.failure);
    await this.c.statements.updateOne(filter, {
      $set: { mailboxes: [...reports.values()], updatedAt: Date.now(), ...(failed ? {} : {
        emailSearchAfter: after, emailSearchStatus: exhausted ? 'reading' : 'queued',
      }) },
      ...(failed ? {} : { $unset: { gmailBatch: '' } }),
    });
    if (failed) throw new ApiError('RESOURCE_CONFLICT', 'Gmail could not finish searching one or more mailboxes.');
  }
}
