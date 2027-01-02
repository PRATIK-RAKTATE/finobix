import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import { financeCollections } from '../src/finance/models.js';
import { TransactionsService, type NewTransaction } from '../src/finance/transactions.service.js';
import { MailMatchIndexer } from '../src/mail/match-index.js';
import { mailCollections, type MailCollections, type MailMessage } from '../src/mail/models.js';
import { MailSearch } from '../src/mail/search.service.js';
import { MailStore } from '../src/mail/store.service.js';
import { createBlobStore, type BlobStore } from '../src/shared/blob-store.js';
import { parseSearch } from '../src/shared/search-text.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;
const skip = !uri && 'set FINOBIX_TEST_MONGODB_URI to run';
let client: MongoClient;
let db: Db;
let service: TransactionsService;
let c: MailCollections;
let blobs: BlobStore;
let store: MailStore;
let search: MailSearch;
let dir: string;
before(async () => {
  if (!uri) return;
  client = await new MongoClient(uri).connect();
  db = client.db(`finobix_search_${process.pid}_${Date.now()}`);
  service = new TransactionsService(await financeCollections(db));
  c = await mailCollections(db);
  dir = await mkdtemp(join(tmpdir(), 'finobix-search-'));
  blobs = createBlobStore({}, { production: false, localDir: dir });
  store = new MailStore(c, blobs, { getAttachmentBytes: async () => Buffer.alloc(0) });
  search = new MailSearch(c);
  service.mailSearch = (userId, words) => search.transactions(userId, words);
});
after(async () => { if (client) { await db.dropDatabase(); await client.close(); await rm(dir, { recursive: true, force: true }); } });

let n = 0;
const add = async (userId: string, over: Partial<NewTransaction>) => (await service.insert(userId, {
  source: 'email', sourceRef: `s${++n}`, direction: 'debit', amountPaise: 10000, currency: 'INR', foreignAmount: null, occurredAt: new Date(Date.UTC(2026, 11, 10, 0, n)),
  institution: null, accountKind: 'bank', accountLast4: null, channel: 'upi', counterparty: null, reference: null, balancePaise: null,
  categoryId: 'uncategorized', categorySource: 'rule', status: 'confirmed', note: null, ...over,
} as NewTransaction, { checkDuplicates: false })).doc;
const find = (userId: string, text: string, over = {}) => service.list(userId, { limit: 50, search: text, ...over });
const names = async (userId: string, text: string) => (await find(userId, text)).items.map((t) => t.counterparty);

/** A one-page PDF with this text. */
function pdf(text: string): Buffer {
  const stream = `BT /F1 12 Tf 40 700 Td (${text}) Tj ET`;
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let out = '%PDF-1.4\n';
  const at = objects.map((o, i) => { const pos = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return pos; });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}
const mail = async (userId: string, id: string, over: { subject?: string; text?: string; pdf?: string; transactionId?: string; day?: number }) => {
  await store.save({ _id: userId, userId } as never, {
    gmailMessageId: id, threadId: id, historyId: '1', subject: over.subject ?? `Mail ${id}`, from: 'Shop <shop@example.com>', fromEmail: 'shop@example.com', to: 'me', cc: '',
    date: Date.UTC(2026, 11, over.day ?? 5), snippet: '', labelIds: ['INBOX'], textBody: over.text ?? 'hello', htmlBody: '', attachments: [],
  } as never);
  const filter = { userId, gmailId: id };
  if (over.pdf) {
    await blobs.put(userId, `mail/att/${id}`, pdf(over.pdf), 'application/pdf');
    await c.messages.updateOne(filter, { $set: { attachments: [{ id: '0', filename: 'bill.pdf', mimeType: 'application/pdf', size: 900, status: 'stored', storageKey: `mail/att/${id}`, sha256: id }] } });
  }
  if (over.transactionId) await c.messages.updateOne(filter, { $set: { posting: { transaction: 'created', transactionId: over.transactionId, billIds: [], note: null, postedAt: new Date() } } });
  return (await c.messages.findOne(filter)) as MailMessage;
};
const index = async () => { const indexer = new MailMatchIndexer(c, store); while (await indexer.indexOnce()) { /* drain */ } };

test('search text is read as amounts, ranges, dates and words', () => {
  const now = new Date('2027-01-02T10:00:00Z');
  const p = (s: string) => parseSearch(s, now);
  const amounts = (s: string) => p(s).amounts.map((a) => [a.paise, a.exact]);
  assert.deepEqual(amounts('50'), [[5000, false]]);
  for (const s of ['₹50', '₹ 50', 'Rs. 50', 'rs 50', 'INR 50', '50.00']) assert.deepEqual(amounts(s), [[5000, true]], s);
  assert.deepEqual(amounts('18,478.80'), [[1847880, true]]);
  assert.deepEqual(p('>5000').ranges, [{ min: 500001 }]);
  assert.deepEqual(p('<= 500').ranges, [{ max: 50000 }]);
  assert.deepEqual(p('above 5,000').ranges, [{ min: 500001 }]);
  assert.deepEqual(p('100-500').ranges, [{ min: 10000, max: 50000 }]);
  assert.deepEqual(p('628709907888').words, ['628709907888'], 'a reference, not an amount');
  const day = (s: string) => p(s).dates.map((d) => [d.from.toISOString(), d.to.toISOString()]);
  for (const s of ['31 dec', 'Dec 31', '31st December 2026', '31/12/2026', '31-12-26', '2026-12-31']) assert.deepEqual(day(s), [['2026-12-30T18:30:00.000Z', '2026-12-31T18:30:00.000Z']], s);
  for (const s of ['december', 'dec 2026']) assert.deepEqual(day(s), [['2026-11-30T18:30:00.000Z', '2026-12-31T18:30:00.000Z']], s);
  assert.deepEqual(day('1 jan'), [['2026-12-31T18:30:00.000Z', '2027-01-01T18:30:00.000Z']]);
  assert.deepEqual(day('31 feb').length, 1, 'no such day: the month, and 31 as a number');
  assert.deepEqual(p('marks & spencer').words, ['marks', 'spencer']);
  assert.deepEqual([p('amazon 2810').words, amounts('amazon 2810')], [['amazon'], [[281000, false]]]);
});

test('an amount finds itself first, then the closest', { skip }, async () => {
  for (const rupees of [30, 44, 46.5, 60, 450, 4512, 45, 9000]) await add('a', { amountPaise: rupees * 100, counterparty: `p${rupees}x` });
  await add('a', { amountPaise: 99900, counterparty: 'account', accountLast4: '0045' });
  const r = await find('a', '45');
  assert.deepEqual(r.items.map((t) => t.amountPaise / 100), [45, 44, 46.5, 60, 30, 450, 4512]);
  assert.equal(r.pagination.total, 7);
  assert.deepEqual((await find('a', '₹45')).items.map((t) => t.amountPaise), [4500], 'with a rupee sign: only that amount');
  const close = await find('a', '45.50');
  assert.deepEqual([close.pagination.similar, close.items[0].amountPaise], [true, 4500], 'no exact one: the closest');
  assert.deepEqual((await find('a', '>1000')).items.map((t) => t.amountPaise / 100).sort(), [4512, 9000]);
  assert.deepEqual((await find('a', '40-50')).items.length, 3);
  // The same order across pages.
  const seen: number[] = [];
  let cursor: string | undefined;
  do {
    const page = await find('a', '45', { limit: 2, cursor });
    seen.push(...page.items.map((t) => t.amountPaise / 100));
    cursor = page.pagination.nextCursor ?? undefined;
  } while (cursor);
  assert.deepEqual(seen, [45, 44, 46.5, 60, 30, 450, 4512]);
  await assert.rejects(find('a', '45', { cursor: Buffer.from('["x","y"]').toString('base64url') }), /Invalid cursor/);
});

test('bank, category, account, note, reference, date and several words', { skip }, async () => {
  await add('b', { counterparty: 'Amazon', amountPaise: 281000, categoryId: 'shopping', occurredAt: new Date('2026-12-31T10:59:00Z') });
  await add('b', { counterparty: 'Amazon', amountPaise: 19900, occurredAt: new Date('2026-11-20T10:00:00Z') });
  await add('b', { counterparty: 'GOOGLEWORKSP', amountPaise: 1847880, institution: 'HDFC', accountLast4: '5270', note: 'card payment', occurredAt: new Date('2026-12-15T10:00:00Z') });
  await add('b', { counterparty: 'Tea', amountPaise: 933000, institution: 'ICICI', occurredAt: new Date('2026-10-01T10:00:00Z') });
  await add('b', { counterparty: 'Milk', amountPaise: 1000, accountLast4: '9330', reference: '628709907888', categoryId: 'pets', occurredAt: new Date('2026-10-02T10:00:00Z') });
  await add('other', { counterparty: 'Amazon', amountPaise: 281000 });
  assert.equal((await find('b', 'amazon')).items.length, 2, 'never another user');
  assert.deepEqual((await find('b', '2810 amazon')).items.map((t) => t.amountPaise), [281000]);
  assert.deepEqual(await names('b', 'hdfc'), ['GOOGLEWORKSP']);
  assert.deepEqual(await names('b', 'state bank of india'), []);
  assert.deepEqual(await names('b', 'shopping'), ['Amazon']);
  assert.deepEqual((await service.list('b', { limit: 5, search: 'my pets' }, [{ id: 'pets', label: 'My Pets' }])).items.map((t) => t.counterparty), ['Milk']);
  assert.deepEqual(await names('b', '18,478'), ['GOOGLEWORKSP']);
  assert.deepEqual(await names('b', '9330'), ['Tea', 'Milk'], 'the amount, then that account');
  assert.deepEqual(await names('b', '628709907888'), ['Milk']);
  assert.deepEqual(await names('b', 'card payment'), ['GOOGLEWORKSP']);
  assert.deepEqual(await names('b', '31 dec 2026'), ['Amazon']);
  assert.deepEqual((await find('b', 'amazon november 2026')).items.map((t) => t.amountPaise), [19900]);
  assert.deepEqual((await find('b', 'amazon', { from: new Date('2026-12-01') })).items.length, 1, 'filters still apply');
  const typo = await find('b', 'amazn');
  assert.deepEqual([typo.items.length, typo.pagination.similar], [2, true]);
  assert.deepEqual(await names('b', 'google workspace'), ['GOOGLEWORKSP'], 'the bank shortens the name');
  assert.deepEqual(await names('b', '.*'), []);
});

test('a merchant name always finds all its payments, whatever the name looks like', { skip }, async () => {
  // "Apply to past payments" in the transaction drawer picks exact names out of this search.
  for (const name of ['December', '100-500', '45', 'Cafe 31 Dec', '>50', 'A']) {
    await add('m', { counterparty: name, amountPaise: 777700 });
    assert.ok((await names('m', name)).includes(name), name);
  }
});

test('text in the email and its PDF finds the payment and the mail, PDF first', { skip }, async () => {
  const inPdf = await add('e', { counterparty: 'Shop One', occurredAt: new Date('2026-12-01T00:00:00Z') });
  const inMail = await add('e', { counterparty: 'Shop Two', occurredAt: new Date('2026-12-09T00:00:00Z') });
  await mail('e', 'p', { pdf: 'Bluetooth headphones WH-1000 Total 2,454.40', transactionId: inPdf._id, day: 1 });
  await mail('e', 't', { text: `${'padding '.repeat(600)} bluetooth headphones`, transactionId: inMail._id, day: 9 });
  await mail('e', 'x', { text: 'bluetooth speaker', day: 8 });
  await mail('e2', 'other', { pdf: 'Bluetooth headphones' });
  await index();
  const r = await find('e', 'bluetooth headphones');
  assert.deepEqual(r.items.map((t) => [t.counterparty, t.foundInPdf]), [['Shop One', true], ['Shop Two', false]], 'the older one is in a PDF');
  const ids = async (text: string) => {
    const found = await search.find({ userId: 'e' }, text);
    return Promise.all(found.map(async (m) => (await c.messages.findOne({ _id: m.id }))!.gmailId));
  };
  assert.deepEqual(await ids('Headphones bluetooth'), ['p', 't'], 'every word, in any order, beyond the first 2,000 characters');
  assert.deepEqual(await ids('bluetooth'), ['p', 't', 'x']);
  assert.deepEqual(await ids('2454.40'), ['p'], 'an amount however it is written');
  assert.deepEqual(await ids('speaker bluetooth'), ['x']);
  assert.deepEqual(await ids('shop@exam'), ['t', 'x', 'p'], 'part of a word');
  assert.deepEqual(await ids('nothing like this'), []);
  // Deleting the mail deletes its text.
  await store.purge('e', await c.messages.find({ userId: 'e' }).toArray(), { tombstone: false });
  assert.equal(await c.searchText.countDocuments({ userId: 'e' }), 0);
  assert.equal(await c.searchText.countDocuments({ userId: 'e2' }), 1);
});
