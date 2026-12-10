import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createBrainer } from '../../src/brainer/index.js';
import { connectDatabase } from '../../src/shared/db.js';
import { AiRate } from '../../src/shared/ai-rate.js';
import { itrCollections } from '../../src/itr/models.js';
import { ItrAiService } from '../../src/itr/services/ai.service.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;

test('ITR monthly AI budget: 0 means no limit but spend is still counted', { skip: !uri && 'set FINOBIX_TEST_MONGODB_URI to run' }, async t => {
  const database = await connectDatabase(uri!, 'finobix_itr_budget_' + randomUUID().replaceAll('-', ''));
  const { brainer, close } = await createBrainer({ BRAINER_MODE: 'memory' });
  t.after(async () => {
    await close();
    await database.db.dropDatabase();
    await database.close();
  });
  t.mock.method(brainer.decisions, 'low', async () => ({ output: { text: '{}' }, usage: { reportedUsd: 0.002 } }));
  const c = await itrCollections(database.db);
  const rate = new AiRate(database.db.collection('ai_rate'), 600);
  const month = new Date().toISOString().slice(0, 7);
  // The user has already spent far beyond the old $5 default this month.
  await c.budgets.insertOne({ _id: `owner:${month}`, userId: 'owner', month, reservedMicros: 50_000_000 });
  const call = (ai: ItrAiService) => ai.for({ userId: 'owner', kind: 'itr_extract', subjectId: 'bill', subjectType: 'itr_bill' })
    .decisions.low({ requestId: randomUUID(), input: { messages: [{ role: 'user', content: 'hi' }] } } as never);

  await assert.rejects(call(new ItrAiService(brainer, c.budgets, async () => {}, rate, 5_000_000)), { code: 'BUDGET' });

  await call(new ItrAiService(brainer, c.budgets, async () => {}, rate, 0));
  assert.equal((await c.budgets.findOne({ _id: `owner:${month}` }))!.reservedMicros, 50_002_000);
});
