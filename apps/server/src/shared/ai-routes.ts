import { BrainerError } from '../brainer/index.js';
import { logger } from '../brainer/observe.js';
import type { Capability, Model, Tier } from '../brainer/contracts.js';
import type { Management } from '../brainer/management.js';
import { activeVersion, type Repository } from '../brainer/repository.js';
import { buildRuntime } from '../brainer/runtime.js';
import { FREE_MODELS } from './free-ai.js';

/**
 * Default Brainer routes for every AI call Finobix makes (finance and mail).
 * The server fills in any of these that are missing when it starts; a route an
 * admin has set (Brainer console, /internal/brainer) is never touched.
 * `scripts/seed-ai-routes.mjs` resets them to these defaults on purpose.
 */
export interface RouteDefault {
  capability: Capability;
  tier: Tier;
  primary: string;
  fallbacks: string[];
  timeoutMs: number;
  deadlineMs: number;
  reserveUsd: number;
}

const HAIKU = 'anthropic/claude-haiku-5.5';
const LUNA = 'openai/gpt-6-luna';

export const DEFAULT_AI_ROUTES: RouteDefault[] = [
  { capability: 'decisions', tier: 'low', primary: HAIKU, fallbacks: [LUNA], timeoutMs: 30_000, deadlineMs: 90_000, reserveUsd: 0.01 },
  { capability: 'vision', tier: 'low', primary: HAIKU, fallbacks: [LUNA], timeoutMs: 60_000, deadlineMs: 120_000, reserveUsd: 0.02 },
  { capability: 'decisions', tier: 'medium', primary: HAIKU, fallbacks: [LUNA], timeoutMs: 60_000, deadlineMs: 120_000, reserveUsd: 0.05 },
  { capability: 'vision', tier: 'medium', primary: HAIKU, fallbacks: [LUNA], timeoutMs: 60_000, deadlineMs: 120_000, reserveUsd: 0.05 },
  { capability: 'text', tier: 'high', primary: 'anthropic/claude-sonnet-5.5', fallbacks: ['openai/gpt-6.2-sol'], timeoutMs: 120_000, deadlineMs: 240_000, reserveUsd: 0.25 },
];

const BASE = { retries: 1, concurrency: 16, parameters: {} };

/** The defaults with env overrides applied, e.g. AI_ROUTE_DECISIONS_LOW="primary/model,fallback/model". */
export function defaultRoutes(env: NodeJS.ProcessEnv): RouteDefault[] {
  return DEFAULT_AI_ROUTES.map((route) => {
    const override = env[`AI_ROUTE_${route.capability.toUpperCase()}_${route.tier.toUpperCase()}`];
    const models = override?.split(',').map((s) => s.trim()).filter(Boolean);
    return models?.length ? { ...route, primary: models[0], fallbacks: models.slice(1) } : route;
  });
}

export type RouteResult = { changes: string[]; skipped: string[]; version?: string };

/**
 * Writes default routes into the active Brainer configuration.
 * `overwrite: false` (server start) fills only routes that don't exist; `true` (the script) resets them.
 * A route whose primary model isn't offered any more is skipped; a missing fallback is dropped.
 */
export async function applyDefaultRoutes(
  runtime: { repository: Repository; admin: Management },
  routes: RouteDefault[],
  options: { overwrite: boolean; actor: string },
): Promise<RouteResult> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await applyOnce(runtime, routes, options);
    } catch (error) {
      // Another server instance changed the configuration at the same moment: look again.
      if (error instanceof BrainerError && error.code === 'CONFLICT' && attempt < 2) continue;
      throw error;
    }
  }
}

async function applyOnce(runtime: { repository: Repository; admin: Management }, routes: RouteDefault[], options: { overwrite: boolean; actor: string }): Promise<RouteResult> {
  const { repository, admin } = runtime;
  const current = await activeVersion(repository);
  const wanted = routes.filter((r) => options.overwrite || !current.value.routes[r.capability]?.[r.tier]);
  const result: RouteResult = { changes: [], skipped: [] };
  if (!wanted.length) return result;

  let catalog: Model[] | undefined;
  const model = async (id: string, capability: Capability): Promise<boolean> => {
    let found: Pick<Model, 'capabilities'> | undefined = (await repository.get('models', id)) ?? undefined;
    if (!found) {
      catalog ??= await admin.provider.discover(AbortSignal.timeout(15_000));
      const discovered = catalog.find((m) => m.id === id);
      if (discovered) {
        await repository.put('models', { ...discovered, _id: discovered.id } as never);
        found = discovered;
      }
    }
    return !!found?.capabilities.includes(capability);
  };

  const next = { ...current.value.routes };
  for (const route of wanted) {
    const name = `${route.capability}.${route.tier}`;
    if (!(await model(route.primary, route.capability))) {
      result.skipped.push(`${name}: ${route.primary} is not available for ${route.capability}`);
      continue;
    }
    const fallbacks: string[] = [];
    for (const id of route.fallbacks) {
      if (id !== route.primary && (await model(id, route.capability))) fallbacks.push(id);
      else result.skipped.push(`${name}: fallback ${id} is not available`);
    }
    const previous = current.value.routes[route.capability]?.[route.tier];
    const { capability: _c, tier: _t, ...defaults } = route;
    next[route.capability] = { ...next[route.capability], [route.tier]: { ...BASE, ...defaults, ...(previous ?? {}), primary: route.primary, fallbacks } };
    const before = previous ? [previous.primary, ...previous.fallbacks].join(' → ') : '(none)';
    result.changes.push(`${name}: ${before} ⇒ ${[route.primary, ...fallbacks].join(' → ')}`);
  }
  if (!result.changes.length) return result;
  const version = await admin.changeConfig(options.actor, current._id, { ...current.value, routes: next });
  result.version = version._id;
  return result;
}

/** Brainer only calls models it has a record of: keep the free ones current. Not part of any route, so paid mode never uses them. */
async function syncFreeModels(runtime: { repository: Repository; admin: Management }): Promise<void> {
  const wanted = new Set(Object.values(FREE_MODELS).flat().map((m) => m.id));
  for (const model of await runtime.admin.provider.discover(AbortSignal.timeout(15_000))) {
    if (wanted.has(model.id)) await runtime.repository.put('models', { ...model, _id: model.id } as never);
  }
}

/**
 * Server start: fill in missing routes so a fresh or wiped Brainer database still works.
 * Best effort: a failure is logged and never stops the server. Set AI_DEFAULT_ROUTES=off to skip.
 */
export async function ensureDefaultRoutes(env: NodeJS.ProcessEnv): Promise<void> {
  if (env.AI_DEFAULT_ROUTES === 'off' || env.BRAINER_MODE === 'memory') return;
  let runtime: Awaited<ReturnType<typeof buildRuntime>> | undefined;
  try {
    runtime = await buildRuntime(env);
    if (!runtime.providerConfigured) return;
    const result = await applyDefaultRoutes(runtime, defaultRoutes(env), { overwrite: false, actor: 'finobix-startup-defaults' });
    if (result.changes.length) logger.info({ event: 'ai_default_routes_set', changes: result.changes, version: result.version });
    if (result.skipped.length) logger.warn({ event: 'ai_default_routes_skipped', skipped: result.skipped });
    await syncFreeModels(runtime);
  } catch (error) {
    logger.warn({ event: 'ai_default_routes_failed', reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
  } finally {
    await runtime?.repository.close().catch(() => undefined);
  }
}
