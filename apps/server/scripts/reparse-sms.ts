/**
 * Re-runs the current SMS parser rules over stored raw SMS (after a parser
 * update in packages/parsers). Usage, from apps/server:
 *   node --env-file-if-exists=../../.env --import ./register-tsx.mjs scripts/reparse-sms.ts [userId]
 */
import { loadConfig } from '../src/shared/config.js';
import { connectDatabase } from '../src/shared/db.js';
import { financeCollections } from '../src/finance/models.js';
import { TransactionsService } from '../src/finance/transactions.service.js';
import { IngestService } from '../src/finance/ingest.service.js';

const config = loadConfig();
const database = await connectDatabase(config.mongoUri, config.mongoDatabase);
try {
  const collections = await financeCollections(database.db);
  const ingest = new IngestService(collections, new TransactionsService(collections));
  const result = await ingest.reparseSms(process.argv[2]);
  console.log(JSON.stringify(result));
} finally {
  await database.close();
}
