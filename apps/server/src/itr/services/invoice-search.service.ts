import { randomUUID } from 'node:crypto';
import type { ItrMailboxSearch } from '@finobix/contracts';
import type { Collection } from 'mongodb';
import { mailboxFailure, type EmailSource } from '../../email/services/attachment.service.js';
import type { RawMessageDoc } from '../../finance/models.js';
import type { StoredMailBills } from '../../mail/post.service.js';
import type { AiRate } from '../../shared/ai-rate.js';
import { putImmutable, type BlobStore } from '../../shared/blob-store.js';
import { fyOf } from '../extraction.types.js';
import type { Bill, ItrCollections, Run, Statement, StatementRow, TransactionCollection } from '../models.js';
import type { BillsService } from './bills.service.js';
import { discoverCandidate } from './discovery.service.js';
import type { MailBills } from './mail-bills.js';
import { aliasKeys, merchantTokens } from './match-rules.js';
import { formatPaise } from './money.js';
import { DAY } from './statement-corroboration.js';

const ROW_BATCH = 8;
/** Statement rows looked up in the full-mailbox store per statement. */
const MAIL_ROWS = 2000;
const WINDOW = 7 * DAY;
const BILL_WORDS = /invoice|receipt|order confirmation|payment successful|premium|tax invoice/i;
const dateTime = (date: string) => Date.parse(date + 'T00:00:00+05:30');

export function indianGrouping(amount: string) {
  const [whole, fraction] = amount.split('.');
  const grouped = whole.length > 3 ? whole.slice(0, -3).replace(/\B(?=(\d{2})+$)/g, ',') + ',' + whole.slice(-3) : whole;
  return fraction === undefined ? grouped : grouped + '.' + fraction;
}

export function invoiceEmailTerms(row: Pick<StatementRow, 'date' | 'ref' | 'merchant' | 'narration' | 'amountPaise'>, aliases: Record<string, string>) {
  const merchant = row.merchant ?? row.narration;
  const explicitAlias = Object.entries(aliases).find(([from]) => merchant.toLowerCase().includes(from.toLowerCase()))?.[1];
  const terms = merchantTokens(explicitAlias ?? merchant).filter(token => /^[a-z0-9]{3,25}$/.test(token)).slice(0, 3);
  const alias = [...aliasKeys(merchant, 'narration')].filter(term => /^[a-z0-9 ]{3,30}$/.test(term));
  const ref = row.ref?.match(/^[A-Za-z0-9/-]{5,64}$/)?.[0];
  const words = [...new Set([...alias, ...terms])];
  const amount = formatPaise(row.amountPaise);
  const from = dateTime(row.date) - WINDOW;
  const to = dateTime(row.date) + WINDOW + DAY;
  // Indian invoices group as 1,23,456.00; also try the plain and Western forms.
  const indian = indianGrouping(amount);
  const amounts = [...new Set([amount, amount.replace(/\.00$/, ''), amount.replace(/\B(?=(\d{3})+\.)/g, ','), indian, indian.replace(/\.00$/, '')])];
  const merchantQuery = words.length ? `{${words.map(word => '"' + word + '"').join(' ')}}` : '';
  const paymentQuery = merchantQuery && `(${merchantQuery} {${amounts.map(value => '"' + value + '"').join(' ')}})`;
  const filter = ref && paymentQuery ? `{"${ref}" ${paymentQuery}}` : ref ? `"${ref}"` : paymentQuery;
  return { words, ref, amounts, from, to,
    query: filter ? `(after:${Math.floor(from / 1000) - 1} before:${Math.floor(to / 1000)} ${filter})` : '' };
}

export class InvoiceSearchService {
  constructor(
    private readonly c: ItrCollections, private readonly email: EmailSource, private readonly bills: BillsService,
    private readonly rate: AiRate, private readonly finance: TransactionCollection,
    private readonly raw: Collection<RawMessageDoc>, private readonly blobs: BlobStore,
    /** The full-mailbox store, when it is on: finds each row's bill by amount, date and narration. */
    private readonly storedMail?: { current?: StoredMailBills }, private readonly mailBills?: MailBills,
  ) {}

  async queue(statement: Statement) {
    await this.c.statements.updateOne({ userId: statement.userId, _id: statement._id }, {
      $set: { emailSearchStatus: 'queued' },
      $unset: { emailSearchAfter: '', mailboxes: '' },
    });
  }

  private async unmatched(statement: Statement, after = -1, limit = ROW_BATCH) {
    const rows: StatementRow[] = [];
    let cursor = after;
    while (rows.length < limit) {
      const batch = await this.c.rows.find({
        userId: statement.userId, statementId: statement._id, direction: 'debit', rowIndex: { $gt: cursor },
        'verification.corroboration': { $ne: 'conflict' },
      }).sort({ rowIndex: 1 }).limit(100).toArray();
      if (!batch.length) break;
      const matches = await this.c.matches.find({ userId: statement.userId, source: 'statement', transactionId: { $in: batch.map(row => row._id) } }).toArray();
      const found = new Set(matches.filter(match => match.billIds.length || ['ignored', 'rejected', 'confirmed'].includes(match.status)).map(match => match.transactionId));
      rows.push(...batch.filter(row => !found.has(row._id)));
      if (batch.length < 100) break;
      cursor = batch.at(-1)!.rowIndex;
    }
    return rows.slice(0, limit);
  }

  /** Find invoice evidence already on the server before querying Gmail. */
  async stored(statement: Statement, signal: AbortSignal) {
    const { userId } = statement;
    const settings = await this.bills.settings(userId);
    const rows = await this.unmatched(statement, -1, 25_001);
    if (!rows.length) return;
    const filters = rows.map(row => invoiceEmailTerms(row, settings.merchantAliases));
    const from = filters.reduce((earliest, filter) => Math.min(filter.from, earliest), Infinity);
    const to = filters.reduce((latest, filter) => Math.max(filter.to, latest), 0);
    const stored = await this.email.savedCandidates?.(userId, from, to, 5000) ?? [];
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
      if (!BILL_WORDS.test(subject + ' ' + body)) return false;
      const content = (subject + ' ' + sender + ' ' + body.slice(0, 15_000)).toLowerCase();
      return byDay.get(Math.floor((when + 330 * 60_000) / DAY))?.some(filter =>
        (filter.ref && content.includes(filter.ref.toLowerCase())) ||
        (filter.words.some(merchant => content.includes(merchant)) &&
          filter.amounts.some(amount => new RegExp(`(?:^|[^\\d.])${amount.replace(/[.]/g, '\\.')}([^\\d.]|$)`).test(content))));
    };
    for (const message of stored) {
      signal.throwIfAborted();
      if (!relevant(message.date, message.subject, message.fromEmail, message.textBody)) continue;
      const fy = fyOf(message.date);
      const mailbox = await this.email.mailbox?.(userId, message.accountId);
      const attachments = await this.email.savedAttachments?.(userId, message._id) ?? [];
      const any = await this.c.bills.findOne({ userId, fy, messageId: message._id }, { projection: { _id: 1 } });
      if (any) continue;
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
          userId, fy, messageId: message._id, accountId: message.accountId, mailbox,
          attachmentId: attachment._id, filename: attachment.filename, mimeType: attachment.mimeType, documentSource: 'attachment',
          emailDate: message.date, subject: message.subject, fromEmail: message.fromEmail,
        });
      }
      if (!localAttachment) await this.insertStored({
        userId, fy, messageId: message._id, accountId: message.accountId, mailbox, filename: 'email.txt',
        mimeType: 'text/plain', documentSource: 'email_body', emailDate: message.date, subject: message.subject, fromEmail: message.fromEmail,
      });
    }
    const ingested = this.finance.find({
      userId, source: 'email', deletedAt: null, direction: 'debit', rawMessageId: { $type: 'string' },
      occurredAt: { $gte: new Date(from), $lt: new Date(to) },
    }).limit(5000);
    for await (const txn of ingested) {
      signal.throwIfAborted();
      const raw = await this.raw.findOne({ userId, _id: txn.rawMessageId!, source: 'email' });
      if (!raw?.body || !relevant(txn.occurredAt.getTime(), raw.subject ?? '', raw.sender, raw.body)) continue;
      const [accountId, gmailMessageId] = raw.sourceRef.split(':', 2);
      if (stored.some(message => message.accountId === accountId && message.gmailMessageId === gmailMessageId)) continue;
      const fy = fyOf(raw.receivedAt.getTime());
      const storageKey = `itr/docs/email/${raw._id}/text`;
      await this.c.originals.updateOne({ userId, key: storageKey }, { $setOnInsert: { _id: randomUUID(), userId, key: storageKey } }, { upsert: true });
      await putImmutable(this.blobs, userId, storageKey, Buffer.from(raw.body), 'text/plain');
      await this.insertStored({
        userId, fy, messageId: raw._id, accountId: gmailMessageId && accountId !== 'legacy' ? accountId : undefined,
        mailbox: gmailMessageId ? await this.email.mailbox?.(userId, accountId) : undefined,
        storageKey, filename: 'email.txt', mimeType: 'text/plain', documentSource: 'email_body',
        emailDate: raw.receivedAt.getTime(), subject: raw.subject ?? '', fromEmail: raw.sender, transactionId: txn._id,
      });
    }
    await this.fromStoredMail(userId, rows, signal);
  }

  /** Each unmatched row's bill from the full-mailbox store, queued as a bill the matcher then links to the row. */
  private async fromStoredMail(userId: string, rows: StatementRow[], signal: AbortSignal) {
    const store = this.storedMail?.current;
    if (!store || !this.mailBills) return;
    for (const row of rows.slice(0, MAIL_ROWS)) {
      signal.throwIfAborted();
      const text = [row.merchant, row.narration, row.ref, row.upiVpa].filter(Boolean).join(' ');
      for (const input of await store.forStatementRow(userId, { amountPaise: row.amountPaise, date: row.date, text })) {
        signal.throwIfAborted();
        await this.mailBills.fromMail(userId, input);
      }
    }
  }

  private async insertStored(fields: Pick<Bill, 'userId' | 'fy' | 'messageId' | 'accountId' | 'mailbox' | 'attachmentId'
      | 'storageKey' | 'filename' | 'mimeType' | 'documentSource' | 'emailDate' | 'subject' | 'fromEmail' | 'transactionId'>) {
    const now = Date.now();
    const bill: Bill = {
      ...fields, _id: randomUUID(), origin: 'gmail', status: 'candidate', standalone: true, storedOnly: true,
      originalReady: true, reasons: [], createdAt: now, updatedAt: now,
    };
    await this.c.bills.updateOne({ userId: bill.userId, fy: bill.fy, messageId: bill.messageId, attachmentId: bill.attachmentId ?? { $exists: false } },
      { $setOnInsert: bill }, { upsert: true });
  }

  async remoteBatch(statement: Statement, signal: AbortSignal) {
    const { userId, _id, fy } = statement;
    const filter = { userId, _id };
    if (statement.verification?.status !== 'verified') {
      await this.c.statements.updateOne(filter, { $unset: { emailSearchStatus: '' } });
      return;
    }
    const rows = await this.unmatched(statement, statement.emailSearchAfter, ROW_BATCH);
    if (!rows.length) {
      await this.c.statements.updateOne(filter, { $set: { emailSearchStatus: 'complete' } });
      return;
    }
    await this.c.statements.updateOne(filter, { $set: { emailSearchStatus: 'searching' } });
    const settings = await this.bills.settings(userId);
    const queries = rows.map(row => invoiceEmailTerms(row, settings.merchantAliases)).filter(entry => entry.query);
    const reports = new Map((statement.mailboxes ?? []).map(item => [item.accountId, item]));
    const report = (result: ItrMailboxSearch) => {
      if (reports.get(result.accountId)?.status !== 'failed') reports.set(result.accountId, result);
    };
    if (queries.length) {
      await this.rate.take('itr', signal);
      const query = `{${queries.map(entry => entry.query).join(' ')}} {invoice receipt "tax invoice" "payment successful" premium has:attachment} -in:sent`;
      const now = Date.now();
      const targeted: Run = { _id: randomUUID(), userId, fy, state: 'running', active: false, discovered: true, accountIds: [],
        emailsScanned: 0, startedAt: now, updatedAt: now };
      const window = { from: Math.min(...queries.map(entry => entry.from)), to: Math.max(...queries.map(entry => entry.to)) };
      for await (const hit of this.email.search(userId, query, [], { report, limitPerMailbox: 50, signal })) {
        signal.throwIfAborted();
        try {
          await discoverCandidate(this.c, this.email, targeted, hit, settings, signal, window);        } catch (error) {
          signal.throwIfAborted();
          report(mailboxFailure(hit, error));
        }
      }
    }
    const mailboxes = [...reports.values()];
    await this.c.statements.updateOne(filter, { $set: {
      emailSearchAfter: rows.at(-1)!.rowIndex, mailboxes,
      emailSearchStatus: rows.length < ROW_BATCH ? 'complete' : 'queued',
    } });
  }

}
