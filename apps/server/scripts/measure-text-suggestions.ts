/**
 * Compares automatic matching with and without BILL_TEXT_SUGGESTIONS on real statements. Saves no results, calls no AI.
 * Every new suggestion is listed, to be marked right or wrong by hand. Usage, from apps/server:
 *   node --env-file-if-exists=../../.env --import ./register-tsx.mjs scripts/measure-text-suggestions.ts <statementId>...
 */
import { AccountsService } from '../src/accounts/service.js';
import { CryptoService } from '../src/email/services/crypto.service.js';
import { mailCollections } from '../src/mail/models.js';
import { MailSearch } from '../src/mail/search.service.js';
import { loadConfig } from '../src/shared/config.js';
import { connectDatabase } from '../src/shared/db.js';
import { BillMatcher, SHOW_FROM, billCollections } from '../src/statements/bill-matcher.js';
import { statementCollections } from '../src/statements/extractor.js';

const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Give one or more statement ids.');
const config = loadConfig();
const { db, close } = await connectDatabase(config.mongoUri, config.mongoDatabase);
try {
  const c = { ...await statementCollections(db), ...await billCollections(db) };
  const matcher = new BillMatcher(db, c, null, await AccountsService.create(db, new CryptoService(config.encryptionSecret)));
  matcher.mailSearch = new MailSearch(await mailCollections(db));
  for (const id of ids) {
    const doc = await c.documents.findOne({ _id: id });
    if (!doc) { console.log(`${id}: not found`); continue; }
    const rows = await c.rows.find({ statementId: id, userId: doc.userId }).sort({ index: 1 }).toArray();
    const debits = rows.filter((r) => r.direction === 'debit');
    const ms = { old: 0, new: 0 };
    const without = { old: 0, new: 0 };
    const suggestions: string[] = [];
    for (const row of debits) {
      // Old and new take turns at going first, so neither always gets the warm cache.
      for (const mode of row.index % 2 ? ['old', 'new'] as const : ['new', 'old'] as const) {
        matcher.textSuggestions = mode === 'new';
        const start = performance.now();
        const { scored } = await matcher.candidates(doc, row, rows);
        ms[mode] += performance.now() - start;
        if (!scored.some((s) => s.score >= SHOW_FROM || s.textOnly)) without[mode]++;
        if (mode === 'new') for (const s of scored.filter((x) => x.textOnly)) {
          suggestions.push(`  [ ] row ${row.index + 1} ${row.date} Rs ${(row.amountPaise / 100).toFixed(2)} ${row.narration}\n      ${s.mail.date.toISOString().slice(0, 10)} ${s.mail.from}: ${s.mail.subject} (${s.reasons[0]})`);
        }
      }
    }
    console.log(`${id}: ${debits.length} charges · without a suggestion ${without.old} -> ${without.new} · time ${Math.round(ms.old)} -> ${Math.round(ms.new)} ms · ${suggestions.length} new suggestions\n${suggestions.join('\n')}`);
  }
} finally {
  await close();
}
