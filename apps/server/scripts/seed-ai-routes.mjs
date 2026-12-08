/**
 * Resets the Brainer routes to Finobix's defaults (src/shared/ai-routes.ts), overwriting
 * whatever an admin set for those routes. The server already fills in missing routes on
 * start, so this is only needed to undo admin changes.
 * Run from the project root: node --env-file-if-exists=.env apps/server/scripts/seed-ai-routes.mjs
 * Override a route with an env var, e.g. AI_ROUTE_DECISIONS_LOW="primary/model,fallback/model".
 */
import '../register-tsx.mjs';

const { buildRuntime } = await import('../src/brainer/runtime.ts');
const { activeVersion } = await import('../src/brainer/repository.ts');
const { applyDefaultRoutes, defaultRoutes } = await import('../src/shared/ai-routes.ts');

const runtime = await buildRuntime(process.env);
try {
  if (runtime.memory || !runtime.providerConfigured) {
    throw new Error('Route setup requires a persistent Brainer database and an OpenRouter API key');
  }
  const current = await activeVersion(runtime.repository);
  const capture = current.value.capture;
  if (capture.request || capture.response || capture.media) {
    console.warn('Warning: Brainer payload capture is on, so model inputs (emails, statements, images) are stored in the Brainer database.');
  }
  const result = await applyDefaultRoutes(runtime, defaultRoutes(process.env), { overwrite: true, actor: 'seed-ai-routes-script' });
  for (const line of result.skipped) console.warn('Skipped ' + line);
  if (!result.changes.length) console.log('Nothing to change');
  for (const line of result.changes) console.log(line);
  if (result.version) console.log(`Saved configuration ${result.version}. Monthly Brainer budget: ${current.value.monthlyBudgetUsd ?? 'none'} USD (unchanged).`);
} finally {
  await runtime.repository.close();
}
