import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { itrCollections, type Bill } from '../../src/itr/models.js';
import { BillsService } from '../../src/itr/services/bills.service.js';
import { ItrWork } from '../../src/itr/work.js';
import { connectDatabase } from '../../src/shared/db.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;

async function setup(t: test.TestContext) {
  const database = await connectDatabase(uri!, 'finobix_itr_work_' + randomUUID().replaceAll('-', ''));
  t.after(async () => {
    await database.db.dropDatabase();
    await database.close();
  });
  return itrCollections(database.db);
}

test('ITR work: user requests, review and matching while a scan runs', { skip: !uri }, async t => {
  const c = await setup(t);
  const userId = randomUUID();
  const reconciled: string[] = [];
  const work = new ItrWork(c, null as never, null as never, null as never, async () => true, async (_user, fy) => {
    reconciled.push(fy);
  });

  await t.test('the worker yields to a waiting user request after its current document', async () => {
    const gate = () => { let open!: () => void; return { wait: new Promise<void>(r => { open = r; }), open: () => open() }; };
    const until = async (check: () => Promise<boolean>) => { while (!(await check())) await sleep(10); };
    const documentGate = gate();
    const requestGate = gate();
    let requestRan = false;
    const document = work.handle(userId, () => documentGate.wait, { worker: true });
    await until(async () => Boolean((await c.work.findOne({ userId }))?.lease));
    const request = work.handle(userId, async () => { requestRan = true; await requestGate.wait; }, { waitMs: 10_000 });
    await until(async () => Boolean((await c.work.findOne({ userId }))?.wantedUntil));
    documentGate.open();
    await document;
    // Without yielding, the worker could take the lease again before the waiting request polls.
    await assert.rejects(work.handle(userId, async () => undefined, { worker: true }), { status: 409 });
    await until(async () => requestRan);
    requestGate.open();
    await request;
    assert.equal((await c.work.findOne({ userId }))?.wantedUntil, undefined, 'the request clears its claim');
    await work.handle(userId, async () => undefined, { worker: true });
  });

  await t.test('a completed scan reconciles its financial year', async () => {
    const now = Date.now();
    await c.runs.insertOne({
      _id: randomUUID(), userId, fy: '2025-26', accountIds: [], active: true, state: 'running',
      discovered: true, emailsScanned: 0, startedAt: now, updatedAt: now,
    });
    await work.runOnce();
    assert.equal((await c.runs.findOne({ userId }))?.state, 'completed');
    assert.deepEqual(reconciled, ['2025-26']);
  });

  await t.test('review rejects a stale copy of a bill', async () => {
    const bills = new BillsService(c, null as never, null as never, null as never, null as never);
    const now = Date.now();
    const bill: Bill = {
      _id: randomUUID(), userId, fy: '2025-26', runId: randomUUID(), accountId: randomUUID(), messageId: randomUUID(),
      documentSource: 'email_body', filename: 'email.txt', mimeType: 'text/plain', emailDate: now, subject: 'Invoice',
      fromEmail: 'billing@example.com', reasons: ['gmail_query'], status: 'needs_review', createdAt: now, updatedAt: now,
    };
    await c.bills.insertOne(bill);
    await bills.review(bill, 'edit', { title: 'Hosting' });
    await assert.rejects(bills.review(bill, 'reject'), { status: 409 });
    assert.equal((await bills.get(userId, bill._id)).status, 'needs_review');
    assert.equal((await bills.review(await bills.get(userId, bill._id), 'reject')).status, 'rejected');
  });
});
