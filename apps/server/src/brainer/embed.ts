import type { Express } from 'express';
import { createHttp } from './http.js';
import type { BrainerClient } from './index.js';
import { inferenceMethods } from './inference.js';
import { buildRuntime, scheduleMaintenance } from './runtime.js';

export interface BrainerManagementOptions {
  env?: NodeJS.ProcessEnv;
  assetsDirectory?: string;
}

export interface BrainerManagement extends BrainerClient {
  app: Express;
}

export async function createBrainerManagement(options: BrainerManagementOptions = {}): Promise<BrainerManagement> {
  const env = options.env ?? process.env;
  const runtime = await buildRuntime(env, true);
  try {
    const app = createHttp(runtime, options.assetsDirectory);
    const stopMaintenance = scheduleMaintenance(runtime);
    let closing: Promise<void> | undefined;
    return {
      app,
      brainer: inferenceMethods(async () => runtime.inference),
      close() {
        closing ??= stopMaintenance().finally(() => runtime.repository.close());
        return closing;
      }
    };
  } catch (error) {
    await runtime.repository.close();
    throw error;
  }
}
