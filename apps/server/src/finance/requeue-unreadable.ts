import type { Db, Filter } from 'mongodb';
import type { MailMessage } from '../mail/models.js';
import type { FinanceCollections } from './models.js';

const migration = 'requeue-unreadable-ai-answers';
/** How a rejected answer was saved: the validator's list of problems. Other failures start differently. */
const REJECTED = /^\[\s*\{/;

/**
 * One time: messages that failed because the AI's answer was rejected, mostly for writing the date as "23-12-2026",
 * are read again. Posting checks for duplicates, so a payment already recorded from another source is not added twice.
 */
export async function requeueUnreadable(db: Db, c: FinanceCollections) {
  const done = db.collection<{ _id: string }>('finance_migrations');
  if (await done.findOne({ _id: migration })) return;
  const again = { attempts: 0, claimUntil: null, error: null, updatedAt: new Date() };
  await c.rawMessages.updateMany({ status: 'failed', error: REJECTED, body: { $exists: true } }, { $set: { ...again, status: 'pending_ai' } });
  await db.collection<MailMessage>('mail_messages').updateMany(
    { stage: 'classified', error: REJECTED } as Filter<MailMessage>,
    { $set: { ...again, claimToken: null, failedRetries: 0 } },
  );
  await done.updateOne({ _id: migration }, { $setOnInsert: { _id: migration } }, { upsert: true });
}
