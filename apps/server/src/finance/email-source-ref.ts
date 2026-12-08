import type { Db } from 'mongodb';
import type { EmailMessageLite } from '../email/models.js';
import type { FinanceCollections } from './models.js';

const migration = 'mailbox-scoped-email-source-ref';

/** Historical records lack a mailbox ID. Attribute them only when stored Gmail evidence identifies it. */
export async function migrateEmailSourceRefs(db: Db, c: FinanceCollections) {
  const known = db.collection<EmailMessageLite>('email_messages_lite');
  const refs = new Map<string, string>();
  const scope = async (userId: string, sourceRef: string) => {
    const key = userId + ':' + sourceRef;
    const cached = refs.get(key);
    if (cached) return cached;
    const evidence = await known.find({ userId, gmailMessageId: sourceRef }, { projection: { accountId: 1 } }).limit(2).toArray();
    const result = (evidence.length === 1 ? evidence[0].accountId : 'legacy') + ':' + sourceRef;
    if (refs.size >= 1000) refs.clear();
    refs.set(key, result);
    return result;
  };
  const legacy = { source: 'email' as const, sourceRef: { $not: /:/ } };
  for await (const item of c.rawMessages.find(legacy, { projection: { userId: 1, sourceRef: 1 } })) {
    const sourceRef = await scope(item.userId, item.sourceRef);
    const occupied = await c.rawMessages.findOne({ userId: item.userId, source: 'email', sourceRef }, { projection: { _id: 1 } });
    await c.rawMessages.updateOne({ userId: item.userId, _id: item._id, sourceRef: item.sourceRef }, {
      $set: { sourceRef: occupied ? 'legacy:' + item.sourceRef : sourceRef },
    }).catch(error => { if (error?.code !== 11000) throw error; });
  }
  for await (const item of c.transactions.find(legacy, { projection: { userId: 1, sourceRef: 1, rawMessageId: 1 } })) {
    const raw = item.rawMessageId && await c.rawMessages.findOne({ userId: item.userId, _id: item.rawMessageId }, { projection: { sourceRef: 1 } });
    const sourceRef = raw && raw.sourceRef.includes(':') ? raw.sourceRef : await scope(item.userId, item.sourceRef);
    const filter = { userId: item.userId, _id: item._id, sourceRef: item.sourceRef };
    try {
      await c.transactions.updateOne(filter, { $set: { sourceRef } });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      await c.transactions.updateOne(filter, { $set: { sourceRef: 'legacy:' + item.sourceRef } });
    }
  }
  for await (const item of c.balances.find(legacy, { projection: { userId: 1, sourceRef: 1 } })) {
    const filter = { userId: item.userId, _id: item._id, sourceRef: item.sourceRef };
    try {
      await c.balances.updateOne(filter, { $set: { sourceRef: await scope(item.userId, item.sourceRef) } });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      await c.balances.updateOne(filter, { $set: { sourceRef: 'legacy:' + item.sourceRef } });
    }
  }
  await db.collection<{ _id: string }>('finance_migrations').updateOne({ _id: migration }, { $setOnInsert: { _id: migration } }, { upsert: true });
}

export async function hasMailboxSourceRefs(db: Db) {
  return !!(await db.collection<{ _id: string }>('finance_migrations').findOne({ _id: migration }));
}

/**
 * A mailbox re-delivering a message proves where an unattributed (legacy) record came from.
 * Re-key the legacy raw message, its transaction and balance to the mailbox-scoped reference,
 * so the message is not stored or sent to AI a second time. Returns true when a record was claimed.
 */
export async function claimLegacyEmail(c: FinanceCollections, userId: string, gmailMessageId: string, scopedRef: string) {
  const legacyRef = 'legacy:' + gmailMessageId;
  const raw = await c.rawMessages.findOne({ userId, source: 'email', sourceRef: { $in: [legacyRef, gmailMessageId] } }, { projection: { sourceRef: 1 } });
  if (!raw) return false;
  try {
    const claimed = await c.rawMessages.updateOne({ userId, _id: raw._id, sourceRef: raw.sourceRef }, { $set: { sourceRef: scopedRef } });
    if (!claimed.modifiedCount) return false;
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return false;
    throw error;
  }
  const ignoreDuplicate = (error: { code?: number }) => { if (error?.code !== 11000) throw error; };
  const filter = { userId, source: 'email' as const, sourceRef: raw.sourceRef };
  await c.transactions.updateMany(filter, { $set: { sourceRef: scopedRef } }).catch(ignoreDuplicate);
  await c.balances.updateMany(filter, { $set: { sourceRef: scopedRef } }).catch(ignoreDuplicate);
  return true;
}
