/**
 * Finds records damaged before the accuracy fixes. Changes nothing unless --apply is given. From apps/server:
 *   node --env-file-if-exists=../../.env --import ./register-tsx.mjs scripts/repair-accuracy.ts [--user <id>] [--apply]
 * Run the report first, back up the database, and get the owner's approval before --apply on production.
 */
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/shared/config.js';
import { connectDatabase } from '../src/shared/db.js';
import { financeCollections } from '../src/finance/models.js';
import { TransactionsService } from '../src/finance/transactions.service.js';
import { AccuracyRepair } from '../src/repair/accuracy-repair.js';
import { BillMatcher, billCollections } from '../src/statements/bill-matcher.js';
import { statementCollections } from '../src/statements/extractor.js';

const { values } = parseArgs({ options: { apply: { type: 'boolean', default: false }, user: { type: 'string' } } });
const config = loadConfig();
const database = await connectDatabase(config.mongoUri, config.mongoDatabase);
try {
  const finance = await financeCollections(database.db);
  const statements = { ...await statementCollections(database.db), ...await billCollections(database.db) };
  const repair = new AccuracyRepair(finance, new TransactionsService(finance), statements, new BillMatcher(database.db, statements, null));
  console.log(JSON.stringify(await repair.run({ apply: values.apply, userId: values.user }), null, 2));
} finally {
  await database.close();
}
