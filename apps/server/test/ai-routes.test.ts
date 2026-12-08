import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeVersion } from '../src/brainer/repository.js';
import { buildRuntime } from '../src/brainer/runtime.js';
import { applyDefaultRoutes, DEFAULT_AI_ROUTES, defaultRoutes } from '../src/shared/ai-routes.js';

const model = (id: string) => ({
  _id: id, id, name: id, capabilities: ['text', 'vision', 'decisions'], pricing: {}, supportedParameters: [], endpoints: {},
});

test('missing routes get the defaults on start; routes an admin set are kept unless reset', async () => {
  const runtime = await buildRuntime({ BRAINER_MODE: 'memory' }, true);
  try {
    const { repository, admin } = runtime;
    for (const id of ['anthropic/claude-haiku-5.5', 'openai/gpt-6-luna', 'anthropic/claude-sonnet-5.5', 'openai/gpt-6.2-sol', 'admin/choice']) {
      await repository.put('models', model(id) as never);
    }
    const start = await activeVersion(repository);
    await admin.changeConfig('test', start._id, { ...start.value, routes: {} });

    const filled = await applyDefaultRoutes(runtime, DEFAULT_AI_ROUTES, { overwrite: false, actor: 'test' });
    assert.equal(filled.changes.length, 5);
    let routes = (await activeVersion(repository)).value.routes;
    assert.equal(routes.decisions?.low?.primary, 'anthropic/claude-haiku-5.5');
    assert.deepEqual(routes.decisions?.low?.fallbacks, ['openai/gpt-6-luna']);
    assert.equal(routes.text?.high?.primary, 'anthropic/claude-sonnet-5.5');

    // An admin picks another model: a restart leaves it alone.
    const current = await activeVersion(repository);
    await admin.changeConfig('admin', current._id, {
      ...current.value, routes: { ...current.value.routes, decisions: { ...current.value.routes.decisions, low: { ...routes.decisions!.low!, primary: 'admin/choice', fallbacks: [] } } },
    });
    assert.deepEqual((await applyDefaultRoutes(runtime, DEFAULT_AI_ROUTES, { overwrite: false, actor: 'test' })).changes, []);
    assert.equal((await activeVersion(repository)).value.routes.decisions?.low?.primary, 'admin/choice');

    // The reset script puts the default back.
    const reset = await applyDefaultRoutes(runtime, DEFAULT_AI_ROUTES, { overwrite: true, actor: 'test' });
    assert.ok(reset.changes.some((c) => c.startsWith('decisions.low: admin/choice')));
    routes = (await activeVersion(repository)).value.routes;
    assert.equal(routes.decisions?.low?.primary, 'anthropic/claude-haiku-5.5');

    // A model that isn't offered any more is skipped, never saved.
    const gone = defaultRoutes({ AI_ROUTE_VISION_LOW: 'gone/model,openai/gpt-6-luna' }).filter((r) => r.capability === 'vision' && r.tier === 'low');
    const skipped = await applyDefaultRoutes(runtime, gone, { overwrite: true, actor: 'test' });
    assert.equal(skipped.changes.length, 0);
    assert.match(skipped.skipped[0], /gone\/model is not available/);
    assert.equal((await activeVersion(repository)).value.routes.vision?.low?.primary, 'anthropic/claude-haiku-5.5');
  } finally {
    await runtime.repository.close();
  }
});
