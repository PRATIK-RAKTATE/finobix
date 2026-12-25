import type { Db } from 'mongodb';

/** AI work not done yet, for all users: mail to sort or read, messages and captures, statements. */
export async function aiWorkWaiting(db: Db): Promise<number> {
  const counts = await Promise.all([
    db.collection('mail_messages').countDocuments({ stage: { $in: ['stored', 'classified'] }, attempts: { $lt: 5 } }),
    db.collection('raw_messages').countDocuments({ status: 'pending_ai' }),
    db.collection('captures').countDocuments({ status: { $in: ['pending', 'processing'] } }),
    db.collection('statement_uploads').countDocuments({ saved: true, 'extraction.status': { $in: ['queued', 'reading'] } }),
  ]);
  return counts.reduce((a, n) => a + n, 0);
}
