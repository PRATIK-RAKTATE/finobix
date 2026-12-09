import type { ItrStatementPhase, ItrStatementProgress } from '@finobix/contracts';
import type { ItrCollections, Statement } from '../models.js';

export async function statementProgress(c: ItrCollections, statement: Statement): Promise<ItrStatementProgress | undefined> {
  if (statement.status !== 'parsed') return undefined;
  const { userId, _id } = statement;
  const debit = { userId, statementId: _id, direction: 'debit' as const };
  const searchedTo = statement.savedSearchPending || !statement.gmailSearchConsent
    ? statement.savedSearchAfter ?? statement.emailSearchAfter : statement.emailSearchAfter;
  const billFilter = { userId, statementSearchIds: _id };
  const [rowsTotal, searched, rowsWithBills, billsFound, billsReading, billsWithErrors] = await Promise.all([
    c.rows.countDocuments(debit),
    c.rows.countDocuments({ ...debit, rowIndex: { $lte: searchedTo ?? -1 } }),
    c.matches.countDocuments({
      userId, source: 'statement', transactionId: { $regex: '^' + _id + ':' },
      status: { $in: ['auto_matched', 'confirmed', 'suggested'] }, 'billIds.0': { $exists: true },
    }),
    c.bills.countDocuments(billFilter),
    c.bills.countDocuments({ ...billFilter, status: { $in: ['candidate', 'processing'] } }),
    c.bills.countDocuments({ ...billFilter, status: { $in: ['error', 'needs_password'] } }),
  ]);
  const searching = statement.emailSearchStatus === 'queued' || statement.emailSearchStatus === 'searching';
  const phase: ItrStatementPhase = statement.matchingPending ? (statement.matchingStage === 'matching' ? 'matching' : 'checking')
    : searching ? (statement.savedSearchPending ? 'saved_mail' : 'gmail')
    : statement.emailSearchStatus === 'reading' ? 'reading_bills'
    : statement.emailSearchStatus === 'failed' || statement.matchingError ? 'failed'
    : 'done';
  const rowsSearched = phase === 'reading_bills' || statement.emailSearchStatus === 'complete' ? rowsTotal : searched;
  const elapsedSeconds = statement.searchPhaseStartedAt ? (Date.now() - statement.searchPhaseStartedAt) / 1000 : 0;
  const estimatedSecondsRemaining = searching && elapsedSeconds >= 2 && rowsSearched > 0 && rowsSearched < rowsTotal
    ? Math.ceil(elapsedSeconds * (rowsTotal - rowsSearched) / rowsSearched) : undefined;
  return { phase, rowsTotal, rowsWithBills, billsFound, billsReading, billsWithErrors, rowsSearched,
    ...(estimatedSecondsRemaining !== undefined ? { estimatedSecondsRemaining } : {}) };
}
