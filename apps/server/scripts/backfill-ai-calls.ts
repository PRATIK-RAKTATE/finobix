/**
 * One-off: copies AI calls made before the per-user AI log existed (29 Nov 2026)
 * from Brainer's request log into `ai_calls`, matching each call to its user by
 * content. Those Brainer request ids were random, so matching uses the stored input:
 *   - fx-cat:  payee + amount + direction → the transaction AI was asked to categorize
 *   - fx-text: "From: <sender>\n<body>"    → the SMS / email the rules couldn't read
 * Calls that can't be matched to exactly one record are skipped. Safe to re-run.
 *
 * Reads Brainer through its management API on the running server. From apps/server:
 *   node --env-file-if-exists=../../.env --import ./register-tsx.mjs scripts/backfill-ai-calls.ts [http://127.0.0.1:4100]
 */
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../src/shared/config.js';
import { connectDatabase } from '../src/shared/db.js';
import { financeCollections, type AiCallDoc } from '../src/finance/models.js';

const base = `${(process.argv[2] ?? `http://127.0.0.1:${process.env.PORT ?? 4000}`).replace(/\/+$/, '')}/internal/brainer/api`;
const auth: Record<string, string> = process.env.ADMIN_PASSWORD
  ? { Authorization: `Basic ${Buffer.from(`admin:${process.env.ADMIN_PASSWORD}`).toString('base64')}` }
  : {};

async function get<T>(path: string): Promise<T> {
  const res = await fetch(base + path, { headers: auth });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

interface BrainerRow {
  _id: string;
  requestId: string;
  capability: 'decisions' | 'vision';
  tier: string;
  status: string;
  startedAt: number;
  latencyMs?: number;
  model?: string;
  provider?: string;
  usage?: { inputTokens?: number; outputTokens?: number; reportedUsd?: number };
  error?: { code?: string };
}
type Payload = { messages?: { role: string; content: unknown }[] } & Record<string, unknown>;

const config = loadConfig();
const database = await connectDatabase(config.mongoUri, config.mongoDatabase);
const c = await financeCollections(database.db);
const stats = { scanned: 0, inserted: 0, already: 0, unmatched: 0, notFinobix: 0 };

try {
  for (let offset = 0; ; offset += 100) {
    const page = await get<{ rows: BrainerRow[]; hasMore: boolean }>(`/requests?limit=100&offset=${offset}`);
    for (const row of page.rows) {
      stats.scanned++;
      const prefix = row.requestId.split('-').slice(0, 2).join('-');
      if (!['fx-cat', 'fx-text', 'fx-image'].includes(prefix)) {
        stats.notFinobix++;
        continue;
      }
      if (await c.aiCalls.findOne({ requestId: row.requestId }, { projection: { _id: 1 } })) {
        stats.already++;
        continue;
      }
      const input = await get<Payload>(`/requests/${row._id}/payload/request`).catch(() => null);
      const output = await get<{ text?: string | null; decision?: unknown; finishReason?: string }>(`/requests/${row._id}/payload/response`).catch(() => null);
      const user = input?.messages?.find((m) => m.role === 'user')?.content;
      if (typeof user !== 'string') {
        stats.unmatched++;
        continue;
      }

      let match: Pick<AiCallDoc, 'userId' | 'kind' | 'subjectType' | 'subjectId'> | null = null;
      if (prefix === 'fx-cat') {
        const d = JSON.parse(user) as { direction: 'debit' | 'credit'; amountRupees: number; counterparty: string | null; message: string | null };
        const amountPaise = Math.round(d.amountRupees * 100);
        // Best: the original SMS text (it carries a unique bank reference number).
        if (d.message) {
          const raws = await c.rawMessages
            .find({ body: { $regex: `^${d.message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` }, transactionId: { $ne: null } })
            .limit(2)
            .toArray();
          if (raws.length === 1) {
            const tx = await c.transactions.findOne({ _id: raws[0]!.transactionId!, amountPaise });
            if (tx) match = { userId: tx.userId, kind: 'categorize', subjectType: 'transaction', subjectId: tx._id };
          }
        }
        // Fallback for manual entries (no SMS): payee + amount + direction, if unique.
        if (!match) {
          const found = await c.transactions
            .find({ aiCategorizedAt: { $ne: null }, direction: d.direction, amountPaise, counterparty: d.counterparty })
            .limit(2)
            .toArray();
          if (found.length === 1) match = { userId: found[0]!.userId, kind: 'categorize', subjectType: 'transaction', subjectId: found[0]!._id };
        }
      } else if (prefix === 'fx-text') {
        const content = /Content:\n"""\n([\s\S]*)\n"""/.exec(user)?.[1] ?? '';
        const from = /^From: (.+)\n/.exec(content);
        if (from) {
          const body = content.slice(from[0].length).replace(/^Subject: .*\n\n/, '');
          const found = await c.rawMessages.find({ sender: from[1], body }).limit(2).toArray();
          if (found.length === 1) {
            const raw = found[0]!;
            match = { userId: raw.userId, kind: raw.source === 'email' ? 'email' : 'sms', subjectType: 'raw_message', subjectId: raw._id };
          }
        }
      }
      if (!match) {
        stats.unmatched++;
        continue;
      }
      const ok = row.status === 'success';
      await c.aiCalls.insertOne({
        _id: randomUUID(),
        ...match,
        requestId: row.requestId,
        capability: row.capability,
        tier: 'low',
        status: ok ? 'success' : 'error',
        errorCode: ok ? null : (row.error?.code ?? row.status.toUpperCase()),
        errorMessage: null,
        model: row.model ?? null,
        provider: row.provider ?? null,
        inputTokens: row.usage?.inputTokens ?? null,
        outputTokens: row.usage?.outputTokens ?? null,
        costUsd: row.usage?.reportedUsd ?? null,
        latencyMs: row.latencyMs ?? 0,
        input,
        output: output ? { text: output.text ?? null, decision: output.decision ?? null, finishReason: output.finishReason ?? null } : null,
        createdAt: new Date(row.startedAt),
      });
      stats.inserted++;
    }
    if (!page.hasMore) break;
  }
  console.log(JSON.stringify(stats));
} finally {
  await database.close();
}
