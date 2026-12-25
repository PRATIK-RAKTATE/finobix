/**
 * Accuracy test for the free AI models, with made-up data only. Nothing is read from or written to a database.
 * Sends the app's own prompts to every model in FREE_MODELS and to today's paid model, and prints a score table for
 * docs/decisions/free-ai-models.md. A model that passes every row of a job can get `passed: true` in src/shared/free-ai.ts.
 *
 * Uses about 125 of the day's 1,000 free requests, and a few cents of paid calls (skip those with --no-paid).
 * Takes about 7 minutes: the provider allows 20 free requests a minute.
 * Run from apps/server: node --env-file=../../.env --import ./register-tsx.mjs scripts/test-free-models.ts [--no-paid]
 */
import { inferenceMethods, InferenceEngine } from '../src/brainer/inference.js';
import { emptyConfiguration } from '../src/brainer/contracts.js';
import { Management } from '../src/brainer/management.js';
import { OpenRouter } from '../src/brainer/provider.js';
import { MemoryRepository } from '../src/brainer/repository.js';
import { CaptureStorage } from '../src/brainer/storage.js';
import type { Brainer } from '../src/brainer/index.js';
import { BrainerExtractor } from '../src/finance/extraction.service.js';
import { BrainerMailAi } from '../src/mail/ai.service.js';
import { AiCredits, AiPausedError } from '../src/shared/ai-credits.js';
import { AiMode } from '../src/shared/ai-mode.js';
import { applyDefaultRoutes, defaultRoutes } from '../src/shared/ai-routes.js';
import { FREE_MODELS, FreeAi, type FreeJob, type FreeModel } from '../src/shared/free-ai.js';
import { BrainerStatementAi } from '../src/statements/ai.js';
import { BrainerBillVerifier } from '../src/statements/bill-verify.js';

const key = process.env.BRAINER_OPENROUTER_API_KEY ?? process.env.OPENROUTER_API_KEY;
if (!key) throw new Error('Set BRAINER_OPENROUTER_API_KEY.');
const keyCheck = await fetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
if (!keyCheck.ok) throw new Error(`The OpenRouter key was refused (${keyCheck.status}). Nothing was tested.`);
const FREE_GAP_MS = 3_300; // under 20 requests a minute, for all models together
const AT_ONCE = 6;

const pad = (n: number) => String(n).padStart(2, '0');
const range = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));
const pick = <T>(list: readonly T[], i: number): T => list[i % list.length]!;
const SHOPS = ['Asha Stores', 'Blue Lotus Cafe', 'Kiran Medicals', 'Metro Fuels', 'Nila Books', 'Orbit Broadband'];

const MAILS = range(40, (i) => {
  const shop = pick(SHOPS, i);
  const rs = 120 + i * 37;
  return pick([
    { finance: true, type: 'bank_alert', from: 'alerts@examplebank.test', subject: `Rs ${rs}.00 debited from your account`, text: `Rs ${rs}.00 was debited from A/c XX4321 on ${pad(1 + (i % 28))}-12-2026 to ${shop}.` },
    { finance: false, type: 'otp_security', from: 'no-reply@examplebank.test', subject: 'Your one-time password', text: `${481200 + i} is your OTP to log in. Do not share it with anyone.` },
    { finance: true, type: 'receipt', from: 'billing@shop.test', subject: `Payment receipt from ${shop}`, text: `Thank you. We received your payment of Rs ${rs}.00 for order ${7000 + i}.` },
    { finance: false, type: 'promotion', from: 'offers@shop.test', subject: `Flat ${10 + i}% off this weekend`, text: `Shop at ${shop} and save up to Rs ${rs}. Offer ends Sunday. Unsubscribe any time.` },
    { finance: false, type: 'social', from: 'notify@social.test', subject: 'Ravi commented on your photo', text: 'Ravi: "Great picture!" See the comment and reply.' },
  ], i);
});

const PAYMENTS = range(30, (i) => {
  const credit = i % 3 === 2;
  const amount = 99.5 + i * 211;
  const date = `2026-12-${pad(1 + (i % 28))}`;
  return {
    amount, date, direction: credit ? 'credit' : 'debit',
    text: credit
      ? `Dear customer, Rs.${amount.toFixed(2)} credited to A/c XX4321 on ${date} by NEFT from ${pick(SHOPS, i)}. Example Bank`
      : `Rs.${amount.toFixed(2)} spent on card XX9876 at ${pick(SHOPS, i)} on ${date}. Avl limit Rs.${50_000 - i}. Example Bank`,
  };
});

const STATEMENTS = range(10, (n) => {
  let balance = 10_000 + n * 500;
  const opening = balance;
  const rows = range(12, (i) => {
    const amount = 100 + ((n * 131 + i * 77) % 900);
    const credit = i % 4 === 3;
    balance += credit ? amount : -amount;
    return `${pad(1 + i * 2)}/12/2026  ${credit ? 'NEFT' : 'UPI'} ${pick(SHOPS, i)}  ${credit ? '' : `${amount}.00`}  ${credit ? `${amount}.00` : ''}  ${balance}.00`;
  });
  return { opening, closing: balance, rows: rows.length, text: `--- page 1 ---\nExample Bank  Account XXXX4321\nStatement 01/12/2026 to 31/12/2026\nOpening balance ${opening}.00\nDate  Narration  Debit  Credit  Balance\n${rows.join('\n')}\nClosing balance ${balance}.00` };
});

const BILLS = range(20, (i) => {
  const shop = pick(SHOPS, i);
  const amount = 350 + i * 45;
  const date = `2026-12-${pad(2 + i)}`;
  const same = i % 2 === 0;
  return {
    same,
    row: { date, narration: `POS ${shop.toUpperCase()}`, ref: null, amountRupees: `${amount}.00`, foreignAmount: null, cardLast4: '9876' },
    mail: { key: 'c1', from: 'billing@shop.test', subject: `Receipt from ${same ? shop : pick(SHOPS, i + 1)}`, mailDate: date, daysAfterRow: 0, attachments: [], text: `Total paid: Rs ${same ? amount : amount + 612}.00 on ${date}. Invoice INV-${900 + i}.` },
  };
});

const repository = new MemoryRepository();
const provider = new OpenRouter(key);
const storage = new CaptureStorage(repository, undefined);
const engine = new InferenceEngine(repository, provider, storage);
const admin = new Management(repository, provider, storage, engine);
const configuration = emptyConfiguration();
await admin.seedLocal({ ...configuration, capture: { ...configuration.capture, request: false, response: false, media: false } }, await provider.discover(AbortSignal.timeout(60_000)));
await applyDefaultRoutes({ repository, admin }, defaultRoutes(process.env), { overwrite: true, actor: 'test-free-models' });
const sdk = inferenceMethods(async () => engine);

const categories = [{ id: 'food', label: 'Food' }, { id: 'shopping', label: 'Shopping' }, { id: 'health', label: 'Health' }, { id: 'transport', label: 'Transport' }, { id: 'uncategorized', label: 'Other' }];
const errors = new Map<string, number>();
const attempt = async (run: () => Promise<boolean[]>, checks: number, retries = 2): Promise<boolean[]> => {
  try { return await run(); } catch (error) {
    // The provider did not answer: that says nothing about accuracy, so ask again.
    if (error instanceof AiPausedError && error.sent && retries) return attempt(run, checks, retries - 1);
    const message = error instanceof Error ? error.message.slice(0, 120) : 'unknown';
    errors.set(message, (errors.get(message) ?? 0) + 1);
    return range(checks, () => false);
  }
};

/** One row of checks per sample. `need` is the share that must be right for the job to pass. */
const JOBS: { job: FreeJob; name: string; need: number; run(b: Brainer): Promise<boolean[][]> }[] = [
  {
    job: 'decision', name: 'Mail sorting (about money, type)', need: 0.95,
    run: (b) => series(range(8, (g) => MAILS.slice(g * 5, g * 5 + 5)), (group) => attempt(async () => {
      const items = await new BrainerMailAi(b).classify('test', group.map((m, i) => ({ i, from: m.from, subject: m.subject, date: '2026-12-10', labels: [], attachments: [], text: m.text })), categories, 'test');
      return group.flatMap((m, i) => { const got = items.find((x) => x.i === i); return [got?.isFinance === m.finance, got?.type === m.type]; });
    }, group.length * 2)),
  },
  {
    job: 'decision', name: 'Bill checks (same payment or not)', need: 0.95,
    run: (b) => series(BILLS, (bill) => attempt(async () => {
      const [got] = await new BrainerBillVerifier(b).verify('test', 'test', { row: bill.row, candidates: [bill.mail] as never });
      return [(got?.verdict === 'same_payment') === bill.same];
    }, 1)),
  },
  {
    job: 'text', name: 'Payments (amount, date, debit/credit)', need: 0.98,
    run: (b) => series(PAYMENTS, (p) => attempt(async () => {
      const got = await new BrainerExtractor(b).fromText(p.text);
      return [got.amount === p.amount, got.occurredOn === p.date, got.direction === p.direction];
    }, 3)),
  },
  {
    job: 'text', name: 'Statements (rows and totals add up)', need: 1,
    run: (b) => series(STATEMENTS, (s) => attempt(async () => {
      const got = await new BrainerStatementAi(b).readChunk('test', 'test', { filename: 'made-up.pdf', totalPages: 1, pages: [1], text: s.text, images: [], tier: 'medium', variant: 'a' } as never);
      const total = got.rows.reduce((sum, r) => sum + (r.credit ?? 0) - (r.debit ?? 0), s.opening);
      return [got.rows.length === s.rows && Math.abs(total - s.closing) < 0.01];
    }, 1)),
  },
];

async function series<T>(items: T[], run: (item: T) => Promise<boolean[]>): Promise<boolean[][]> {
  const out: boolean[][] = [];
  const queue = [...items.entries()];
  await Promise.all(range(AT_ONCE, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) out[next[0]] = await run(next[1]);
  }));
  return out;
}

let nextFree = 0;
const rate = {
  take: async () => {
    const at = Math.max(Date.now(), nextFree);
    nextFree = at + FREE_GAP_MS;
    await new Promise((r) => setTimeout(r, at - Date.now()));
  },
};
/** The model lists do not change during the test. */
const pages = new Map<string, Promise<string>>();
const cachedFetch = (async (url: string, init?: RequestInit) => {
  if (!pages.has(url)) pages.set(url, fetch(url, init).then((r) => r.text()));
  return new Response(await pages.get(url));
}) as typeof fetch;

/** The app's own free path, with only this model in it. New for every call, so one provider error does not rest the others. */
function only(job: FreeJob, model: FreeModel): Brainer {
  const models: Record<FreeJob, FreeModel[]> = { decision: [], text: [], vision: [], [job]: [{ ...model, passed: true }] };
  const fresh = () => new AiMode(async () => 'free', new AiCredits(undefined), new FreeAi({ key, models, rate, fetcher: cachedFetch })).brainer(sdk, 'waiting');
  return new Proxy(sdk, { get: (_, capability) => Reflect.get(fresh(), capability) });
}

console.log('| Job | Model | Correct | Needed | Result |\n|---|---|---|---|---|');
const lines = await Promise.all(JOBS.flatMap(({ job, name, need, run }) => {
  const candidates: [string, Brainer][] = FREE_MODELS[job].map((m) => [m.id, only(job, m)]);
  if (!process.argv.includes('--no-paid')) candidates.push(['paid model (today)', sdk]);
  return candidates.map(async ([id, brainer]) => {
    const checks = (await run(brainer)).flat();
    const share = checks.filter(Boolean).length / checks.length;
    return `| ${name} | ${id} | ${(share * 100).toFixed(1)}% | ${need * 100}% | ${share >= need ? 'pass' : 'FAIL'} |`;
  });
}));
console.log(lines.join('\n'));
if (errors.size) console.log('\nErrors (counted as wrong):', Object.fromEntries(errors));
