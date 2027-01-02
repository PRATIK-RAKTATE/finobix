import type { Db } from 'mongodb';
import type { MailMessage } from '../mail/models.js';
import type { FinanceCollections } from './models.js';

const migration = 'auto-confirm-ai-read-payments';

/**
 * One time: AI-read payments that waited for the user are counted, like new ones. Left alone: bank messages (held because
 * the sender can be faked), confirmations the user took back, and receipts that may repeat a recorded payment.
 */
export async function confirmWaitingPayments(db: Db, c: FinanceCollections) {
  const done = db.collection<{ _id: string }>('finance_migrations');
  if (await done.findOne({ _id: migration })) return;
  const unclear = await db.collection<MailMessage>('mail_messages')
    .find({ 'posting.note': /^Several payments of this amount fit this receipt/ }, { projection: { posting: 1 } }).toArray();
  await c.transactions.updateMany(
    {
      _id: { $nin: unclear.flatMap((m) => m.posting?.transactionId ?? []) }, source: { $in: ['email', 'image', 'text'] },
      status: 'needs_review', keepInReview: { $ne: true }, deletedAt: null,
    },
    { $set: { status: 'confirmed', confirmedBy: 'auto', updatedAt: new Date() } },
  );
  await done.updateOne({ _id: migration }, { $setOnInsert: { _id: migration } }, { upsert: true });
}
