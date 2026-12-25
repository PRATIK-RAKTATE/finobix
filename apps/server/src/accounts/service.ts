import { randomUUID } from 'node:crypto';
import type { Collection, Db, Filter } from 'mongodb';
import type { FinanceAccount, FinanceAccountBalanceGap, FinanceAccountGap, FinanceAccountKind, FinanceAccountMailbox, FinanceAccountSuggestion } from '@finobix/contracts';
import { institutionForEmail } from '@finobix/parsers';
import type { EmailAccount } from '../email/models.js';
import type { CryptoService } from '../email/services/crypto.service.js';
import type { BalanceDoc, TransactionDoc } from '../finance/models.js';
import type { MailMessage } from '../mail/models.js';
import { ApiError } from '../shared/http.js';
import type { StatementDoc } from '../statements/extractor.js';
import { accountForStatement, accountForTransaction, bankCode, matchingAccounts } from './match.js';
import { financeAccounts, type FinanceAccountDoc } from './models.js';

export type AccountInput = Pick<FinanceAccountDoc, 'institution' | 'kind' | 'last4' | 'name' | 'parentAccountId' | 'olderLast4' | 'upiIds'>;

const DAY = 86_400_000;
/** A statement is expected this long after its cycle's middle: cycle end plus a few days to arrive. */
const STATEMENT_DUE_DAYS = 36;
const midMonth = (month: string) => Date.parse(`${month}-15T00:00:00Z`);
const nextMonth = (month: string) => new Date(midMonth(month) + 31 * DAY).toISOString().slice(0, 7);

/** Months whose 15th lies in the period: every monthly cycle, calendar or card, contains exactly one. */
export function monthsCovered(from: string | null, to: string | null): string[] {
  if (!to) return [];
  const end = Date.parse(`${to}T00:00:00Z`);
  const start = from ? Date.parse(`${from}T00:00:00Z`) : end - 30 * DAY;
  const months: string[] = [];
  for (let m = new Date(start).toISOString().slice(0, 7); midMonth(m) <= end; m = nextMonth(m)) if (midMonth(m) >= start) months.push(m);
  return months;
}

/** The user's saved bank accounts and cards, and everything worked out from them. */
export class AccountsService {
  private readonly transactions: Collection<TransactionDoc>;
  private readonly balances: Collection<BalanceDoc>;
  private readonly statements: Collection<StatementDoc>;
  private readonly mail: Collection<MailMessage>;
  private readonly mailboxes: Collection<EmailAccount>;
  /** Called after a PDF password is saved, so locked mail is tried again. */
  onPasswordSaved: (userId: string) => Promise<unknown> = async () => undefined;
  /** Called after transactions were attached to accounts again. */
  onAttached: (userId: string) => Promise<unknown> = async () => undefined;

  private constructor(db: Db, private readonly accounts: Collection<FinanceAccountDoc>, private readonly crypto: CryptoService) {
    this.transactions = db.collection('transactions');
    this.balances = db.collection('balances');
    this.statements = db.collection('statement_uploads');
    this.mail = db.collection('mail_messages');
    this.mailboxes = db.collection('email_accounts');
  }

  static async create(db: Db, crypto: CryptoService) {
    return new AccountsService(db, await financeAccounts(db), crypto);
  }

  list(userId: string): Promise<FinanceAccountDoc[]> {
    return this.accounts.find({ userId }).sort({ institution: 1, kind: 1, last4: 1 }).toArray();
  }

  async get(userId: string, id: string): Promise<FinanceAccountDoc> {
    const doc = await this.accounts.findOne({ _id: id, userId });
    if (!doc) throw new ApiError('RESOURCE_NOT_FOUND', 'Account not found.');
    return doc;
  }

  async listForApi(userId: string): Promise<FinanceAccount[]> {
    const [accounts, evidence] = await Promise.all([this.list(userId), this.mailboxEvidence(userId)]);
    return accounts.map((a) => ({
      id: a._id, institution: a.institution, kind: a.kind, last4: a.last4, name: a.name, parentAccountId: a.parentAccountId,
      olderLast4: a.olderLast4, upiIds: a.upiIds, hasStatementPassword: !!a.statementPassword, mailboxes: evidence(a),
    }));
  }

  private async write<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); } catch (error) {
      if ((error as { code?: number }).code === 11000) throw new ApiError('RESOURCE_CONFLICT', 'This account is already saved.');
      throw error;
    }
  }

  private async checkParent(userId: string, input: Pick<AccountInput, 'kind' | 'parentAccountId'>) {
    if (!input.parentAccountId) return;
    if (input.kind !== 'debit_card') throw new ApiError('VALIDATION_ERROR', 'Only a debit card belongs to a bank account.');
    if ((await this.get(userId, input.parentAccountId)).kind !== 'bank') throw new ApiError('VALIDATION_ERROR', 'A debit card belongs to a bank account.');
  }

  async create(userId: string, input: AccountInput): Promise<FinanceAccountDoc> {
    await this.checkParent(userId, input);
    const now = new Date();
    const doc: FinanceAccountDoc = { ...input, institution: bankCode(input.institution) ?? input.institution, _id: randomUUID(), userId, mailboxes: [], statementPassword: null, createdAt: now, updatedAt: now };
    await this.write(() => this.accounts.insertOne(doc));
    await this.attachAll(userId);
    return doc;
  }

  async update(userId: string, id: string, patch: Partial<AccountInput>): Promise<FinanceAccountDoc> {
    const next = { ...await this.get(userId, id), ...patch };
    await this.checkParent(userId, next);
    if (next.kind !== 'bank' && await this.accounts.countDocuments({ userId, parentAccountId: id })) {
      throw new ApiError('RESOURCE_CONFLICT', 'Debit cards belong to this bank account. Move them first.');
    }
    if (patch.institution) patch = { ...patch, institution: bankCode(patch.institution) ?? patch.institution };
    await this.write(() => this.accounts.updateOne({ _id: id, userId }, { $set: { ...patch, updatedAt: new Date() } }));
    await this.attachAll(userId);
    return this.get(userId, id);
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.get(userId, id);
    await this.accounts.updateMany({ userId, parentAccountId: id }, { $set: { parentAccountId: null, updatedAt: new Date() } });
    await this.accounts.deleteOne({ _id: id, userId });
    await this.statements.updateMany({ userId, financeAccountId: id }, { $set: { financeAccountId: null } });
    await this.attachAll(userId);
  }

  /** Two saved entries are the same account (a replaced card, a typo): `from` becomes part of `into`. */
  async merge(userId: string, into: string, from: string): Promise<FinanceAccountDoc> {
    if (into === from) throw new ApiError('VALIDATION_ERROR', 'Choose two different accounts.');
    const [keep, gone] = await Promise.all([this.get(userId, into), this.get(userId, from)]);
    if (keep.kind !== gone.kind || (keep.institution && gone.institution && keep.institution !== gone.institution)) {
      throw new ApiError('VALIDATION_ERROR', 'Only accounts of the same bank and type can be merged.');
    }
    const decided = new Set(keep.mailboxes.map((m) => m.mailboxId));
    await this.accounts.updateMany({ userId, parentAccountId: from }, { $set: { parentAccountId: into } });
    await this.statements.updateMany({ userId, financeAccountId: from }, { $set: { financeAccountId: into } });
    await this.accounts.updateOne({ _id: into, userId }, {
      $set: {
        olderLast4: [...new Set([...keep.olderLast4, ...gone.olderLast4, gone.last4])].filter((d) => d !== keep.last4),
        upiIds: [...new Set([...keep.upiIds, ...gone.upiIds])],
        mailboxes: [...keep.mailboxes, ...gone.mailboxes.filter((m) => !decided.has(m.mailboxId))],
        statementPassword: keep.statementPassword ?? gone.statementPassword ?? null,
        parentAccountId: keep.parentAccountId ?? gone.parentAccountId, name: keep.name ?? gone.name, updatedAt: new Date(),
      },
    });
    await this.accounts.deleteOne({ _id: from, userId });
    await this.attachAll(userId);
    return this.get(userId, into);
  }

  // ── Transactions ─────────────────────────────────────────────────────

  async forTransaction(userId: string, tx: Parameters<typeof accountForTransaction>[1]): Promise<string | null> {
    return tx.accountLast4 || tx.cardLast4 ? accountForTransaction(await this.list(userId), tx) : null;
  }

  /** Sets the account on every stored transaction again; unclear ones are left blank. */
  async attachAll(userId: string): Promise<void> {
    const accounts = await this.list(userId);
    type Key = Pick<TransactionDoc, 'institution' | 'accountKind' | 'accountLast4' | 'cardLast4'>;
    const groups = await this.transactions.aggregate<{ _id: Key }>([
      { $match: { userId } },
      { $group: { _id: { institution: '$institution', accountKind: '$accountKind', accountLast4: '$accountLast4', cardLast4: { $ifNull: ['$cardLast4', null] } } } },
    ]).toArray();
    for (const { _id: key } of groups) {
      const financeAccountId = accountForTransaction(accounts, key);
      await this.transactions.updateMany({ userId, ...key, financeAccountId: { $ne: financeAccountId } } as Filter<TransactionDoc>, { $set: { financeAccountId } });
    }
    await this.onAttached(userId);
  }

  /** Accounts seen in messages and statements that are not saved yet, most used first. */
  async suggestions(userId: string): Promise<FinanceAccountSuggestion[]> {
    const accounts = await this.list(userId);
    const found = new Map<string, FinanceAccountSuggestion>();
    const add = (s: FinanceAccountSuggestion) => {
      if (matchingAccounts(accounts, { institution: s.institution, kind: s.kind ?? 'card', last4: s.last4 }).length) return;
      const key = `${s.institution}|${s.kind === 'bank' ? 'bank' : 'card'}|${s.last4}`;
      const old = found.get(key);
      found.set(key, old ? { ...old, kind: old.kind ?? s.kind, parentLast4: old.parentLast4 ?? s.parentLast4, transactions: old.transactions + s.transactions } : s);
    };
    const [seen, statements] = await Promise.all([
      this.transactions.aggregate<{ _id: { institution: string | null; accountKind: string; accountLast4: string; cardLast4: string | null }; n: number }>([
        { $match: { userId, deletedAt: null, accountLast4: { $regex: /^\d{4}$/ }, accountKind: { $in: ['bank', 'card'] } } },
        { $group: { _id: { institution: '$institution', accountKind: '$accountKind', accountLast4: '$accountLast4', cardLast4: { $ifNull: ['$cardLast4', null] } }, n: { $sum: 1 } } },
      ]).toArray(),
      this.statements.find({ userId, saved: true, 'extraction.meta.accountLast4': { $type: 'string' } }, { projection: { 'extraction.meta': 1 } }).toArray(),
    ]);
    for (const { _id: k, n } of seen) {
      const institution = bankCode(k.institution);
      add({ institution, kind: k.accountKind === 'bank' ? 'bank' : null, last4: k.accountLast4, parentLast4: null, transactions: n });
      if (k.cardLast4) add({ institution, kind: 'debit_card', last4: k.cardLast4, parentLast4: k.accountLast4, transactions: n });
    }
    for (const s of statements) {
      const meta = s.extraction!.meta!;
      if (meta.kind !== 'other') add({ institution: bankCode(meta.institution), kind: meta.kind, last4: meta.accountLast4!, parentLast4: null, transactions: 0 });
    }
    return [...found.values()].sort((a, b) => b.transactions - a.transactions || a.last4.localeCompare(b.last4));
  }

  // ── Mailboxes ────────────────────────────────────────────────────────

  async decideMailbox(userId: string, id: string, mailboxId: string, decision: 'confirmed' | 'rejected' | null): Promise<void> {
    const account = await this.get(userId, id);
    if (!await this.mailboxes.findOne({ _id: mailboxId, userId }, { projection: { _id: 1 } })) throw new ApiError('RESOURCE_NOT_FOUND', 'Mailbox not found.');
    const mailboxes = account.mailboxes.filter((m) => m.mailboxId !== mailboxId);
    if (decision) mailboxes.push({ mailboxId, status: decision });
    await this.accounts.updateOne({ _id: id, userId }, { $set: { mailboxes, updatedAt: new Date() } });
  }

  /**
   * Which mailbox receives an account's mail, from mail already stored: the bank's own alerts and statements that name
   * the account are strong evidence. Merchant receipts are used only when there is no bank mail at all.
   */
  private async mailboxEvidence(userId: string): Promise<(a: FinanceAccountDoc) => FinanceAccountMailbox[]> {
    const boxes = new Map((await this.mailboxes.find({ userId }, { projection: { email: 1 } }).toArray()).map((m) => [m._id, m.email]));
    const groups = await this.mail.aggregate<{ _id: { mailboxId: string; from: string; bankMail: boolean; last4: string }; n: number }>([
      { $match: { userId, 'match.last4.0': { $exists: true }, mailType: { $in: ['bank_alert', 'card_alert', 'statement', 'receipt', 'invoice'] } } },
      { $unwind: '$match.last4' },
      { $group: { _id: { mailboxId: '$accountId', from: '$fromEmail', bankMail: { $in: ['$mailType', ['bank_alert', 'card_alert', 'statement']] }, last4: '$match.last4' }, n: { $sum: 1 } } },
    ]).toArray();
    return (a) => {
      const digits = new Set([a.last4, ...a.olderLast4]);
      const count = (bankMail: boolean) => {
        const n = new Map<string, number>();
        for (const g of groups) {
          if (g._id.bankMail !== bankMail || !digits.has(g._id.last4) || !boxes.has(g._id.mailboxId)) continue;
          if (bankMail && institutionForEmail(g._id.from) !== a.institution) continue;
          n.set(g._id.mailboxId, (n.get(g._id.mailboxId) ?? 0) + g.n);
        }
        return n;
      };
      const strong = count(true);
      const found = strong.size ? strong : count(false);
      const what = strong.size ? `${a.institution} email` : 'receipt';
      const decided = new Map(a.mailboxes.map((m) => [m.mailboxId, m.status]));
      return [...new Set([...decided.keys(), ...found.keys()])].filter((id) => boxes.has(id)).map((mailboxId) => {
        const n = found.get(mailboxId) ?? 0;
        return {
          mailboxId, email: boxes.get(mailboxId)!, status: decided.get(mailboxId) ?? 'suggested',
          reason: n ? `${n} ${what}${n === 1 ? '' : 's'} for ··${a.last4} in ${boxes.get(mailboxId)}` : null,
        };
      });
    };
  }

  // ── Statements ───────────────────────────────────────────────────────

  linkOf(accounts: FinanceAccountDoc[], doc: Pick<StatementDoc, 'extraction' | 'financeAccountId'>) {
    const meta = doc.extraction?.meta;
    return meta ? accountForStatement(accounts, meta, doc.financeAccountId ?? null) : null;
  }

  async chooseForStatement(userId: string, statementId: string, financeAccountId: string | null): Promise<void> {
    if (financeAccountId && (await this.get(userId, financeAccountId)).kind === 'debit_card') throw new ApiError('VALIDATION_ERROR', 'Choose the bank account of this debit card.');
    await this.statements.updateOne({ _id: statementId, userId }, { $set: { financeAccountId } });
    const doc = await this.statements.findOne({ _id: statementId, userId });
    if (doc) await this.keepPassword(doc);
  }

  /** The password the user typed for a statement also opens the next one: keep it with the account. */
  async keepPassword(doc: StatementDoc): Promise<void> {
    if (!doc.password) return;
    const link = this.linkOf(await this.list(doc.userId), doc);
    if (link?.state === 'linked') await this.accounts.updateOne({ _id: link.financeAccountId, userId: doc.userId }, { $set: { statementPassword: doc.password } });
  }

  async setPassword(userId: string, id: string, password: string | null): Promise<void> {
    await this.get(userId, id);
    await this.accounts.updateOne({ _id: id, userId }, { $set: { statementPassword: password ? this.crypto.encryptJson(password) : null, updatedAt: new Date() } });
    if (password) await this.onPasswordSaved(userId);
  }

  /** Saved passwords, the given account's first. */
  async passwords(userId: string, firstId?: string | null): Promise<string[]> {
    const docs = await this.accounts.find({ userId, statementPassword: { $type: 'object' } }).toArray();
    docs.sort((a, b) => Number(b._id === firstId) - Number(a._id === firstId));
    return docs.flatMap((d) => { try { return [this.crypto.decryptJson<string>(d.statementPassword!)]; } catch { return []; } });
  }

  /**
   * Compares consecutive reported balances of each bank account with the payments recorded between them. A difference
   * means a payment is probably missing (or recorded twice). Only shown; nothing is created from it.
   */
  async balanceGaps(userId: string): Promise<FinanceAccountBalanceGap[]> {
    const gaps: FinanceAccountBalanceGap[] = [];
    const day = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    for (const a of (await this.list(userId)).filter((x) => x.kind === 'bank')) {
      const [balances, txs] = await Promise.all([
        this.balances.find({ userId, accountLast4: { $in: [a.last4, ...a.olderLast4] } }).sort({ reportedAt: 1, _id: 1 }).toArray(),
        this.transactions.find({ userId, financeAccountId: a._id, deletedAt: null }).sort({ occurredAt: 1 }).toArray(),
      ]);
      const own = balances.filter((b) => !bankCode(b.institution) || !a.institution || bankCode(b.institution) === a.institution);
      for (const [i, to] of own.entries()) {
        const from = own[i - 1];
        if (!from) continue;
        // Statement rows have a date but no time: on the day of a balance their order is unknown.
        if (txs.some((t) => t.source === 'statement' && [day(from.reportedAt), day(to.reportedAt)].includes(day(t.occurredAt)))) continue;
        const between = txs.filter((t) => t.occurredAt > from.reportedAt && t.occurredAt <= to.reportedAt);
        const expected = between.reduce((n, t) => n + (t.direction === 'credit' ? t.amountPaise : -t.amountPaise), from.balancePaise);
        if (expected !== to.balancePaise) {
          gaps.push({ financeAccountId: a._id, from: from.reportedAt.toISOString(), to: to.reportedAt.toISOString(), differencePaise: to.balancePaise - expected });
        }
      }
    }
    return gaps;
  }

  // ── What is missing ──────────────────────────────────────────────────

  async gaps(userId: string, now = Date.now()): Promise<FinanceAccountGap[]> {
    const [accounts, statements, boxes, lockedBills] = await Promise.all([
      this.list(userId),
      this.statements.find({ userId, saved: true }).toArray(),
      this.mailboxes.find({ userId }).toArray(),
      this.mail.countDocuments({ userId, $or: [{ 'match.locked': true }, { 'extract.lockedAttachments.0': { $exists: true } }] } as Filter<MailMessage>),
    ]);
    const gaps: FinanceAccountGap[] = [];
    const covered = new Map<string, Set<string>>();
    for (const s of statements) {
      if (s.extraction?.status === 'needs_password') gaps.push({ type: 'locked_statement', action: 'enter_password', statementId: s._id, filename: s.filename });
      const link = this.linkOf(accounts, s);
      if (link?.state !== 'linked') continue;
      const months = covered.get(link.financeAccountId) ?? new Set();
      for (const m of monthsCovered(s.extraction!.meta!.periodFrom, s.extraction!.meta!.periodTo)) months.add(m);
      covered.set(link.financeAccountId, months);
    }
    for (const a of accounts) {
      if (a.kind === 'debit_card') continue;
      const months = covered.get(a._id);
      if (months?.size) {
        for (let m = [...months].sort()[0]; midMonth(m) + STATEMENT_DUE_DAYS * DAY < now; m = nextMonth(m)) {
          if (!months.has(m)) gaps.push({ type: 'missing_statement', action: 'upload_statement', financeAccountId: a._id, month: m });
        }
      }
      if (!a.mailboxes.some((m) => m.status === 'confirmed')) gaps.push({ type: 'no_mailbox', action: 'link_mailbox', financeAccountId: a._id });
    }
    if (lockedBills) gaps.push({ type: 'locked_bills', action: 'enter_password', count: lockedBills });
    for (const b of boxes) if (b.status !== 'connected') gaps.push({ type: 'mailbox_disconnected', action: 'reconnect_mailbox', mailboxId: b._id, email: b.email });
    return gaps;
  }

  readonly userData = {
    export: async (userId: string) => ({ financeAccounts: await this.listForApi(userId) }),
    delete: async (userId: string) => { await this.accounts.deleteMany({ userId }); },
  };
}

export type { FinanceAccountKind };
