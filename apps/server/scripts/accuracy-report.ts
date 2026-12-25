/**
 * Accuracy report (finobix_optimization.md A2): runs the real matcher and transaction rules on test/fixtures/accuracy.json.
 *   FINOBIX_TEST_MONGODB_URI=mongodb://127.0.0.1:27017 pnpm --filter @finobix/server accuracy [--json]
 * Rules only, no AI, so the result is the same every run. Uses its own temporary database.
 */
import { readFile } from 'node:fs/promises';
import { MongoClient } from 'mongodb';
import { financeCollections } from '../src/finance/models.js';
import { TransactionsService } from '../src/finance/transactions.service.js';
import { IngestService } from '../src/finance/ingest.service.js';
import { amountsIn, last4In, MATCH_VERSION, refsIn, senderDomain } from '../src/mail/match-index.js';
import { BillMatcher, billCollections, rowKeys } from '../src/statements/bill-matcher.js';
import { freshExtraction, statementCollections, type StatementDoc, type StoredRow } from '../src/statements/extractor.js';

type Foreign = { currency: string; amountMinor: number; decimals: number };
type Charge = { kind: string; date: string; narration: string; ref: string | null; direction: 'debit' | 'credit'; amountPaise: number; foreign?: Foreign; bill: string | null };
type Mail = { key: string; date: string; from: string; subject: string; type: string; text: string; pdfText?: string; foreign?: Foreign };
type Message = { payment: string; source: 'sms' | 'email'; at: string; sender: string; subject?: string; body: string };

const uri = process.env.FINOBIX_TEST_MONGODB_URI;
if (!uri) throw new Error('Set FINOBIX_TEST_MONGODB_URI to a test server (never production).');
const set = JSON.parse(await readFile(new URL('../test/fixtures/accuracy.json', import.meta.url), 'utf8')) as { cardLast4: string; charges: Charge[]; mails: Mail[]; messages: Message[] };
const client = await new MongoClient(uri, { serverSelectionTimeoutMS: 5000 }).connect();
const db = client.db(`finobix_accuracy_${process.pid}_${Date.now()}`);
const USER = 'test-user';
try {
  const c = { ...await statementCollections(db), ...await billCollections(db) };
  await db.collection('mail_messages').insertMany(set.mails.map((m) => ({
    _id: m.key, userId: USER, from: m.from, fromEmail: m.from, subject: m.subject, date: new Date(`${m.date}T10:00:00+05:30`), mailType: m.type, textHead: m.text, summary: null,
    extract: m.foreign ? { amountPaise: null, foreignAmount: m.foreign, reference: null, invoiceNo: null, merchant: null } : null,
    attachments: m.pdfText ? [{ id: `${m.key}-pdf`, filename: 'invoice.pdf', mimeType: 'application/pdf', size: 1, status: 'stored', storageKey: 'x' }] : [],
    match: {
      v: MATCH_VERSION, amounts: [...new Set(amountsIn(`${m.subject}\n${m.text}\n${m.pdfText ?? ''}`))], refs: refsIn(`${m.subject}\n${m.text}\n${m.pdfText ?? ''}`),
      attachmentAmounts: m.pdfText ? [{ id: `${m.key}-pdf`, amounts: amountsIn(m.pdfText) }] : [], last4: last4In(`${m.text}\n${m.pdfText ?? ''}`), domain: senderDomain(m.from), links: [], indexedAt: new Date(),
    },
  })) as never[]);

  // One statement per month, like a real card.
  const outcomes: { kind: string; charge: string; expected: string | null; confirmed: string | null; first: string | null }[] = [];
  for (const month of [...new Set(set.charges.map((x) => x.date.slice(0, 7)))].sort()) {
    const charges = set.charges.filter((x) => x.date.startsWith(month)).sort((a, b) => a.date.localeCompare(b.date));
    const id = month.padEnd(64, '0');
    const doc: StatementDoc = {
      _id: id, userId: USER, filename: `${month}.pdf`, sizeBytes: 1, saved: true, createdAt: new Date(),
      extraction: { ...freshExtraction(), status: 'verified', meta: { institution: 'X', accountLast4: set.cardLast4, kind: 'credit_card', periodFrom: null, periodTo: null, openingPaise: null, closingPaise: null } },
    };
    const rows = charges.map(({ kind: _k, bill: _b, foreign, ...r }, index) => ({ ...r, foreignAmount: foreign ?? null, _id: `${id}:${index}`, userId: USER, statementId: id, index, page: 1, balancePaise: null, flags: [] })) as StoredRow[];
    await c.documents.insertOne(doc);
    await c.rows.insertMany(rows);
    await new BillMatcher(db, c, null).matchStatement(doc);
    const keys = rowKeys(rows);
    for (const [i, x] of charges.entries()) {
      const bills = await c.bills.find({ statementId: id, rowKey: keys[i] }).sort({ score: -1, _id: 1 }).toArray();
      const confirmed = bills.find((b) => b.status === 'confirmed')?.mailId ?? null;
      outcomes.push({ kind: x.kind, charge: `${x.date} ${x.narration}`, expected: x.bill, confirmed, first: confirmed ?? bills[0]?.mailId ?? null });
    }
  }

  const finance = await financeCollections(db);
  const ingest = new IngestService(finance, new TransactionsService(finance));
  const refs = new Map<string, string>();
  for (const [i, m] of set.messages.entries()) {
    const date = Date.parse(m.at);
    if (m.source === 'sms') await ingest.ingestSms(USER, 'device', [{ id: String(i), address: m.sender, body: m.body, date }]);
    else await ingest.ingestEmails(USER, [{ id: String(i), fromEmail: m.sender, subject: m.subject ?? '', text: m.body, date }]);
    refs.set(m.source === 'sms' ? `device:${i}` : String(i), m.payment);
  }
  const perTransaction = new Map<string, Set<string>>();
  const perPayment = new Map<string, Set<string>>();
  for (const raw of await finance.rawMessages.find({ userId: USER }).toArray()) {
    const payment = refs.get(raw.sourceRef);
    if (!payment || !raw.transactionId) continue;
    perTransaction.set(raw.transactionId, (perTransaction.get(raw.transactionId) ?? new Set()).add(payment));
    perPayment.set(payment, (perPayment.get(payment) ?? new Set()).add(raw.transactionId));
  }

  const wrong = outcomes.filter((o) => o.confirmed && o.confirmed !== o.expected);
  const missed = outcomes.filter((o) => o.expected && o.confirmed !== o.expected);
  const report = {
    charges: outcomes.length,
    withBill: outcomes.filter((o) => o.expected).length,
    confirmedRight: outcomes.filter((o) => o.expected && o.confirmed === o.expected).length,
    wrongMatches: wrong.length,
    missedMatches: missed.length,
    /** Missed, but the right bill is the first suggestion. */
    missedButFirst: missed.filter((o) => o.first === o.expected).length,
    payments: new Set(set.messages.map((m) => m.payment)).size,
    paymentsFound: perPayment.size,
    wronglyMerged: [...perTransaction.values()].reduce((n, p) => n + p.size - 1, 0),
    duplicated: [...perPayment.values()].reduce((n, t) => n + t.size - 1, 0),
  };
  if (process.argv.includes('--json')) console.log(JSON.stringify({ ...report, wrong, missed }, null, 2));
  else {
    console.table(report);
    for (const [label, list] of [['Wrong matches', wrong], ['Missed matches', missed]] as const) {
      if (list.length) { console.log(`\n${label}`); console.table(list); }
    }
  }
} finally {
  await db.dropDatabase();
  await client.close();
}
