import { NodeSDK } from '@opentelemetry/sdk-node';
import { createApp } from './app.js';
import { createBrainerManagement } from './brainer/embed.js';
import { logger } from './brainer/observe.js';
import { ensureDefaultRoutes } from './shared/ai-routes.js';
import { createBlobStore } from './shared/blob-store.js';
import { loadConfig } from './shared/config.js';
import { connectDatabase } from './shared/db.js';

// Startup / shutdown sequence adapted from the amailer starter.
const telemetry = process.env.OTEL_EXPORTER_OTLP_ENDPOINT ? new NodeSDK({ serviceName: 'finobix-server' }) : undefined;
telemetry?.start();

try {
  const config = loadConfig(process.env);
  if (config.masterPassword) logger.warn({ event: 'master_password_enabled' });
  const database = await connectDatabase(config.mongoUri, config.mongoDatabase);
  const management = await createBrainerManagement({ env: process.env });
  // A fresh or wiped Brainer database gets the default AI models; routes an admin set are kept.
  await ensureDefaultRoutes(process.env);
  try {
    const blobs = createBlobStore(process.env, { production: config.production, localDir: config.localStorageDir });
    const itrBlobs = blobs.kind === 'r2' ? createBlobStore(process.env, { production: config.production, localDir: config.localStorageDir, caller: 'itr' }) : blobs;
    const mailBlobs = blobs.kind === 'r2' ? createBlobStore(process.env, { production: config.production, localDir: config.localStorageDir, caller: 'mail' }) : blobs;
    const finobix = await createApp({
      config,
      env: process.env,
      database,
      brainer: management.brainer,
      blobs,
      itrBlobs,
      mailBlobs,
      brainerConsole: management.app,
    });

    const server = finobix.app.listen(config.port, config.host, (error?: Error) => {
      if (error) return;
      if (config.workersEnabled) finobix.startWorkers();
      logger.info({ event: 'finobix_listening', host: config.host, port: config.port, storage: blobs.kind });
    });

    let closing = false;
    const shutdown = async () => {
      if (closing) return;
      closing = true;
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        setTimeout(() => {
          server.closeAllConnections();
          resolve();
        }, 5000).unref();
      });
      await finobix.close();
      await management.close();
      await database.close();
      await telemetry?.shutdown();
    };
    process.once('SIGTERM', () => void shutdown());
    process.once('SIGINT', () => void shutdown());
    server.once('error', (error) => {
      logger.error({ event: 'finobix_listen_failed', reason: error.message });
      process.exitCode = 1;
      void shutdown();
    });
  } catch (error) {
    await management.close();
    await database.close();
    throw error;
  }
} catch (error) {
  logger.error({ event: 'finobix_start_failed', reason: error instanceof Error ? error.message.slice(0, 200) : 'Check settings and connectivity' });
  await telemetry?.shutdown();
  process.exitCode = 1;
}
