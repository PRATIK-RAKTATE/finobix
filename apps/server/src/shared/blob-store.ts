import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, opendir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { createStorageModule, type StorageHandle } from '#r2store';
import { logger } from '../brainer/observe.js';

/**
 * Private object storage for user uploads (receipt images). Uses the shared
 * r2store module in R2; falls back to a local folder in development so the
 * app works before R2 credentials are set.
 */
export interface BlobStore {
  readonly kind: 'r2' | 'local';
  put(userId: string, key: string, body: Buffer, contentType: string): Promise<void>;
  get(userId: string, key: string): Promise<Buffer>;
  delete(userId: string, key: string): Promise<void>;
  /** Tenant-scoped inventory, supported by the built-in storage adapters. */
  bytesUsed?(userId: string, signal: AbortSignal): Promise<number>;
}

/** Maps generic or files-specific R2 settings onto r2store's `files` domain. */
function resolveR2FilesEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv | undefined {
  const bucket = env.R2_FILES_BUCKET || env.R2_BUCKET;
  const accountId = env.R2_FILES_ACCOUNT_ID || env.R2_ACCOUNT_ID || env.CLOUDFLARE_ACCOUNT_ID;
  const endpoint = env.R2_FILES_ENDPOINT || env.R2_ENDPOINT;
  const accessKeyId = env.R2_FILES_ACCESS_KEY_ID || env.R2_ACCESS_KEY_ID;
  const secretAccessKey = env.R2_FILES_SECRET_ACCESS_KEY || env.R2_SECRET_ACCESS_KEY;
  if (!bucket || !accessKeyId || !secretAccessKey || (!accountId && !endpoint)) return undefined;
  return {
    R2_ENABLED_DOMAINS: 'files',
    R2_FILES_BUCKET: bucket,
    ...(accountId ? { R2_FILES_ACCOUNT_ID: accountId.toLowerCase() } : {}),
    ...(endpoint ? { R2_FILES_ENDPOINT: endpoint } : {}),
    R2_FILES_ACCESS_KEY_ID: accessKeyId,
    R2_FILES_SECRET_ACCESS_KEY: secretAccessKey,
    R2_OPERATION_TIMEOUT_MS: env.R2_OPERATION_TIMEOUT_MS || '30000',
    R2_MAX_ATTEMPTS: env.R2_MAX_ATTEMPTS || '2',
    R2_MAX_OBJECT_BYTES: String(25 * 1024 * 1024),
  };
}

class R2BlobStore implements BlobStore {
  readonly kind = 'r2' as const;
  private readonly storage;
  private inventory?: StorageHandle;

  constructor(private readonly env: NodeJS.ProcessEnv, caller: 'finance' | 'itr' | 'mail') {
    this.storage = createStorageModule({
      env,
      grants: { [caller]: { files: ['upload', 'get', 'head', 'delete'] } },
    })[caller].files;
  }

  async put(userId: string, key: string, body: Buffer, contentType: string) {
    await this.storage.upload({ scope: { tenantId: userId }, key, body, contentType, ifAbsent: true });
  }

  async get(userId: string, key: string) {
    const { body } = await this.storage.get({ scope: { tenantId: userId }, key });
    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  }

  async delete(userId: string, key: string) {
    await this.storage.delete({ scope: { tenantId: userId }, key });
  }

  async bytesUsed(userId: string, signal: AbortSignal) {
    const inventory = this.inventory ??= createStorageModule({
      env: this.env,
      grants: { admin: { files: ['list'] } },
    }).admin.files;
    let bytes = 0;
    let cursor: string | undefined;
    do {
      const page = await inventory.list({ scope: { tenantId: userId }, cursor, limit: 1000, signal });
      for (const object of page.objects) {
        if (object.size === undefined) throw new Error('Object inventory is missing a size');
        bytes += object.size;
      }
      cursor = page.cursor;
    } while (cursor);
    return bytes;
  }
}

class LocalBlobStore implements BlobStore {
  readonly kind = 'local' as const;
  private readonly root: string;

  constructor(directory: string) {
    this.root = resolve(directory);
  }

  private tenantRoot(userId: string) {
    if (!/^[A-Za-z0-9_-]+$/.test(userId)) throw new Error('Invalid storage key');
    return resolve(this.root, userId);
  }

  private path(userId: string, key: string) {
    const tenantRoot = this.tenantRoot(userId);
    const target = resolve(tenantRoot, key);
    if (!target.startsWith(tenantRoot + sep)) throw new Error('Invalid storage key');
    return target;
  }

  async put(userId: string, key: string, body: Buffer) {
    const target = this.path(userId, key);
    await mkdir(dirname(target), { recursive: true });
    const temp = target + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, body, { flag: 'wx', mode: 0o600 });
      await link(temp, target);
    } finally {
      await rm(temp, { force: true });
    }
  }

  get(userId: string, key: string) {
    return readFile(this.path(userId, key));
  }

  async delete(userId: string, key: string) {
    await rm(this.path(userId, key), { force: true });
  }

  bytesUsed(userId: string, signal: AbortSignal) {
    return localBytes(this.tenantRoot(userId), signal);
  }
}

async function localBytes(directory: string, signal: AbortSignal): Promise<number> {
  let bytes = 0;
  try {
    signal.throwIfAborted();
    for await (const entry of await opendir(directory)) {
      signal.throwIfAborted();
      const path = join(directory, entry.name);
      if (entry.isDirectory()) bytes += await localBytes(path, signal);
      else if (entry.isFile() && !/\.[\da-f-]{36}\.tmp$/i.test(entry.name)) {
        try {
          bytes += (await lstat(path)).size;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return bytes;
}

/** Stores an immutable object. Retries of a content-addressed write reuse its bytes. */
export async function putImmutable(blobs: BlobStore, userId: string, key: string, body: Buffer, contentType: string) {
  try {
    await blobs.put(userId, key, body, contentType);
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code !== 'EEXIST' && code !== 'CONFLICT') throw error;
    if (!(await blobs.get(userId, key)).equals(body)) throw error;
  }
}

export function createBlobStore(env: NodeJS.ProcessEnv, options: { production: boolean; localDir: string; caller?: 'finance' | 'itr' | 'mail' }): BlobStore {
  const r2Env = resolveR2FilesEnv(env);
  if (r2Env) return new R2BlobStore(r2Env, options.caller ?? 'finance');
  if (options.production) throw new Error('R2 credentials (R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY) are required in production');
  logger.warn({ event: 'blob_store_local', dir: join(options.localDir) });
  return new LocalBlobStore(options.localDir);
}
