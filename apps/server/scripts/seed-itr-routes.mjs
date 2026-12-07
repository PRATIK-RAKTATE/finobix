/**
 * Configure the Brainer routes used by the internal ITR prototype.
 * Run from the project root: node --env-file-if-exists=.env apps/server/scripts/seed-itr-routes.mjs
 */
import { isDeepStrictEqual } from 'node:util';
import '../register-tsx.mjs';

const { buildRuntime } = await import('../src/brainer/runtime.ts');
const { activeVersion } = await import('../src/brainer/repository.ts');

const targets = [
  ['decisions', 'medium', process.env.ITR_DECISIONS_MODEL || 'anthropic/claude-haiku-5.5'],
  ['vision', 'medium', process.env.ITR_VISION_MODEL || 'anthropic/claude-haiku-5.5'],
  ['text', 'high', process.env.ITR_ESCALATION_MODEL || 'anthropic/claude-sonnet-5.5'],
];
const route = {
  fallbacks: [],
  timeoutMs: 60000,
  deadlineMs: 120000,
  retries: 1,
  concurrency: 16,
  reserveUsd: 0.01,
  parameters: {},
};

const runtime = await buildRuntime(process.env);
try {
  if (runtime.memory || !runtime.providerConfigured) {
    throw new Error('ITR route setup requires a persistent Brainer database and an OpenRouter API key');
  }

  const { repository, admin } = runtime;
  const current = await activeVersion(repository);
  const capture = current.value.capture;
  if (capture.request || capture.response || capture.media || capture.system
    || capture.toolDefinitions || capture.toolCalls || capture.toolResults) {
    throw new Error('Disable Brainer payload capture for the ITR environment before configuring routes.');
  }
  let discovered;
  for (const [capability, , modelId] of targets) {
    let model = await repository.get('models', modelId);
    if (!model) {
      discovered ??= await admin.provider.discover(AbortSignal.timeout(15_000));
      model = discovered.find(entry => entry.id === modelId);
      if (!model) throw new Error(`${modelId} is missing from the OpenRouter catalog`);
      await repository.put('models', { ...model, _id: model.id });
    }
    if (!model.capabilities.includes(capability)) throw new Error(`${modelId} does not support ${capability}`);
  }

  const routes = { ...current.value.routes };
  const changes = [];
  for (const [capability, tier, modelId] of targets) {
    const target = { ...route, primary: modelId, reserveUsd: tier === 'high' ? 0.25 : 0.05 };
    const previous = routes[capability]?.[tier];
    if (isDeepStrictEqual(previous, target)) {
      console.log(`${capability}.${tier} already uses ${modelId}`);
      continue;
    }
    routes[capability] = { ...routes[capability], [tier]: target };
    changes.push(`${capability}.${tier}: ${previous?.primary ?? '(none)'} → ${modelId}`);
  }

  if (!changes.length) {
    console.log('Nothing to change');
  } else {
    const version = await admin.changeConfig('seed-itr-routes-script', current._id, { ...current.value, routes });
    for (const change of changes) console.log(change);
    console.log(`Saved configuration ${version._id}. Raise the Brainer monthly budget / OpenRouter key limit manually if needed.`);
  }
} finally {
  await runtime.repository.close();
}
