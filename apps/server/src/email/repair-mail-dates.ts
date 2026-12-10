import type { Db } from 'mongodb';
import { EARLIEST_MAIL_TIME } from './services/gmail.service.js';

/**
 * Email copies saved before impossible Gmail dates were rejected (1 Jan 1970, year 2626) get the
 * time Finobix stored them instead. Mail dated 1970 can only have come in through live sync, where
 * that is when it arrived; a far-future date also passed the history search, so its Date header is
 * broken too and the storage time is the best date there is. Safe to run on every start.
 */
export async function repairImpossibleMailDates(db: Db, now = Date.now()) {
  const impossible = (field: string) => ({
    $or: [{ [field]: { $lt: new Date(EARLIEST_MAIL_TIME) } }, { [field]: { $gt: new Date(now + 86_400_000) } }],
  });
  const [mail, finance] = await Promise.all([
    db.collection('mail_messages').updateMany(impossible('date'), [{ $set: { date: '$createdAt' } }]),
    db.collection('raw_messages').updateMany({ source: 'email', ...impossible('receivedAt') }, [{ $set: { receivedAt: '$createdAt' } }]),
  ]);
  return { mailCopies: mail.modifiedCount, financialEmails: finance.modifiedCount };
}
