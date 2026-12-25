import { parseEmail, parseSms, referencesConflict } from '@finobix/parsers';
import type { FinanceCollections, RawMessageDoc, TransactionDoc } from '../finance/models.js';
import { fromParsed, type NewTransaction, type TransactionsService } from '../finance/transactions.service.js';
import { rowKeys, type BillCollections, type BillMatcher } from '../statements/bill-matcher.js';
import type { StatementCollections } from '../statements/extractor.js';

/**
 * Repairs records written before the accuracy fixes (finobix_optimization.md B11): payments merged into another one,
 * words saved as references, and bills the old rules confirmed. Report-only unless `apply` is set. Records the user
 * confirmed or edited are listed under `skipped` and never changed. Originals are copied to `accuracy_repair_backup` first.
 */
export type RepairReport = {
  applied: boolean;
  /** Messages merged into a transaction that is provably another payment. */
  mergedPayments: { rawMessageId: string; mergedInto: string; reason: 'direction' | 'reference' | 'word_reference' }[];
  /** Transactions whose reference is an ordinary word. */
  wordReferences: { transactionId: string; from: string; to: string | null }[];
  /** Rule-confirmed bills without matching reference, amount and date. */
  unprovenBills: { billId: string }[];
  skipped: { id: string; reason: 'user_decided' | 'transaction_deleted' | 'message_text_purged' }[];
};

const hasDigit = (reference: string) => /\d/.test(reference);
/** Rules confirm SMS and alert mail themselves; an AI-read record is confirmed only by the user. */
const userTouched = (t: TransactionDoc) => t.source === 'manual' || t.categorySource === 'user' || (t.categorySource === 'ai' && t.status === 'confirmed');

function reparse(raw: RawMessageDoc): NewTransaction | null {
  if (raw.body === undefined) return null;
  const date = raw.receivedAt.getTime();
  const parsed = raw.source === 'sms'
    ? parseSms({ id: raw.sourceRef, address: raw.sender, body: raw.body, date })
    : parseEmail({ id: raw.sourceRef, fromEmail: raw.sender, subject: raw.subject ?? '', text: raw.body, date });
  return parsed?.transaction ? { ...fromParsed(parsed.transaction, raw.sourceRef), rawMessageId: raw._id } : null;
}

export class AccuracyRepair {
  constructor(
    private readonly c: FinanceCollections,
    private readonly transactions: TransactionsService,
    private readonly statements: StatementCollections & BillCollections,
    private readonly matcher: BillMatcher,
  ) {}

  async run(options: { apply: boolean; userId?: string }): Promise<RepairReport> {
    const report: RepairReport = { applied: options.apply, mergedPayments: [], wordReferences: [], unprovenBills: [], skipped: [] };
    const scope = options.userId ? { userId: options.userId } : {};
    // Merged messages first: a word reference on the kept record is part of the evidence.
    await this.mergedPayments(scope, report);
    await this.wordReferences(scope, report);
    await this.unprovenBills(scope, report);
    return report;
  }

  private async backup(userId: string, collection: string, doc: unknown) {
    await this.c.repairBackups.insertOne({ userId, collection, doc, createdAt: new Date() });
  }

  private async mergedPayments(scope: { userId?: string }, report: RepairReport) {
    for await (const raw of this.c.rawMessages.find({ ...scope, status: 'duplicate', transactionId: { $type: 'string' } })) {
      const kept = await this.c.transactions.findOne({ _id: raw.transactionId!, userId: raw.userId });
      if (!kept) continue;
      const own = reparse(raw);
      if (!own) {
        if (raw.body === undefined) report.skipped.push({ id: raw._id, reason: 'message_text_purged' });
        continue;
      }
      const reason = own.direction !== kept.direction ? 'direction'
        : referencesConflict(own.reference, kept.reference) ? 'reference'
          : kept.reference && !hasDigit(kept.reference) && own.amountPaise !== kept.amountPaise ? 'word_reference' : null;
      if (!reason) continue;
      if (kept.deletedAt) { report.skipped.push({ id: raw._id, reason: 'transaction_deleted' }); continue; }
      // Direction and amount may differ because the user corrected them, not because two payments merged.
      if (reason !== 'reference' && userTouched(kept)) { report.skipped.push({ id: raw._id, reason: 'user_decided' }); continue; }
      report.mergedPayments.push({ rawMessageId: raw._id, mergedInto: kept._id, reason });
      if (!report.applied) continue;
      await this.backup(raw.userId, 'raw_messages', raw);
      const stored = await this.transactions.insert(raw.userId, own, { checkDuplicates: true });
      await this.c.rawMessages.updateOne({ _id: raw._id }, { $set: { transactionId: stored.doc._id, status: stored.duplicateOf ? 'duplicate' : 'parsed', updatedAt: new Date() } });
    }
  }

  private async wordReferences(scope: { userId?: string }, report: RepairReport) {
    for await (const tx of this.c.transactions.find({ ...scope, deletedAt: null, reference: { $type: 'string', $not: /\d/ } })) {
      if (userTouched(tx)) { report.skipped.push({ id: tx._id, reason: 'user_decided' }); continue; }
      const raw = tx.rawMessageId ? await this.c.rawMessages.findOne({ _id: tx.rawMessageId, userId: tx.userId }) : null;
      const to = (raw && reparse(raw)?.reference) ?? null;
      report.wordReferences.push({ transactionId: tx._id, from: tx.reference!, to });
      if (!report.applied) continue;
      await this.backup(tx.userId, 'transactions', tx);
      await this.c.transactions.updateOne({ _id: tx._id }, { $set: { reference: to, updatedAt: new Date() } });
    }
  }

  private async unprovenBills(scope: { userId?: string }, report: RepairReport) {
    const confirmed = await this.statements.bills.find({ ...scope, status: 'confirmed', decidedBy: 'rules' }).sort({ statementId: 1 }).toArray();
    for (const statementId of new Set(confirmed.map((b) => b.statementId))) {
      const doc = await this.statements.documents.findOne({ _id: statementId });
      if (!doc) continue;
      const rows = await this.statements.rows.find({ statementId }).sort({ index: 1 }).toArray();
      const keys = rowKeys(rows);
      for (const bill of confirmed.filter((b) => b.statementId === statementId)) {
        const row = rows[keys.indexOf(bill.rowKey)];
        const { scored } = row ? await this.matcher.candidates(doc, row, rows) : { scored: [] };
        if (scored.some((s) => s.mailId === bill.mailId && s.provenByRules)) continue;
        report.unprovenBills.push({ billId: bill._id });
        if (!report.applied) continue;
        await this.backup(bill.userId, 'statement_row_bills', bill);
        await this.statements.bills.updateOne({ _id: bill._id, decidedBy: 'rules' }, { $set: { status: 'candidate', updatedAt: new Date() } });
      }
    }
  }
}
