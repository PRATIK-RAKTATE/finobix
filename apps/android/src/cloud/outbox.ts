import { Directory, File, Paths } from 'expo-file-system';
import { openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite';
import { ApiError, type ApiClient, type ImageFile, type NewTransaction } from './api';

export type Submission =
  | { kind: 'manual'; body: NewTransaction }
  | { kind: 'text'; text: string; note?: string }
  | { kind: 'image'; file: ImageFile; note?: string };

type Entry = {
  id: string;
  idempotencyKey: string;
  payload: string;
  fileUri: string | null;
  attempts: number;
  nextAttemptAt: number;
};

const files = () => new Directory(Paths.document, 'finobix-outbox');
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
let database: SQLiteDatabase | undefined;

function db() {
  if (database) return database;
  const connection = openDatabaseSync('finobix-outbox.db');
  connection.execSync(`
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS outbox (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL,
      idempotencyKey TEXT NOT NULL, payload TEXT NOT NULL, fileUri TEXT,
      attempts INTEGER NOT NULL DEFAULT 0, lastError TEXT,
      createdAt INTEGER NOT NULL, nextAttemptAt INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS outbox_error (owner TEXT PRIMARY KEY, message TEXT NOT NULL);
  `);
  database = connection;
  return connection;
}

export function enqueue(owner: string, input: Submission, key: string) {
  const conn = db();
  if (conn.getFirstSync('SELECT id FROM outbox WHERE id = ? AND owner = ?', key, owner)) return;
  let copy: File | undefined;
  try {
    if (input.kind === 'image') {
      const dir = files();
      dir.create({ intermediates: true, idempotent: true });
      copy = new File(dir, key);
      const original = new File(input.file.uri);
      if (original.size > MAX_IMAGE_BYTES) throw new ApiError('Payload too large', 413);
      original.copySync(copy, { overwrite: true });
      if (copy.size > MAX_IMAGE_BYTES) throw new ApiError('Payload too large', 413);
      input = { ...input, file: { ...input.file, uri: copy.uri } };
    }
    conn.runSync(
      'INSERT INTO outbox (id, owner, kind, idempotencyKey, payload, fileUri, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
      key, owner, input.kind, key, JSON.stringify(input), copy?.uri ?? null, Date.now(),
    );
  } catch (error) {
    if (copy?.exists) copy.delete();
    throw error;
  }
}

export function clearOutbox() {
  db().execSync('DELETE FROM outbox; DELETE FROM outbox_error;');
  const dir = files();
  if (dir.exists) dir.delete();
}

export function outboxStatus(owner: string) {
  const conn = db();
  return {
    count: conn.getFirstSync<{ count: number }>('SELECT count(*) AS count FROM outbox WHERE owner = ?', owner)?.count ?? 0,
    error: conn.getFirstSync<{ message: string }>('SELECT message FROM outbox_error WHERE owner = ?', owner)?.message ?? null,
  };
}

export function canRetry(error: unknown) {
  return error instanceof ApiError && (error.status === 0 || error.status >= 500);
}

export function sendSubmission(client: ApiClient, item: Submission, key: string) {
  switch (item.kind) {
    case 'manual': return client.createTransaction(item.body, key);
    case 'text': return client.captureText(item.text, item.note, key);
    case 'image': return client.captureImage(item.file, item.note, key);
  }
}

export async function drainOutbox(client: ApiClient, owner: string, current: () => boolean, force: boolean) {
  const conn = db();
  let sent = 0;
  while (current()) {
    const row = conn.getFirstSync<Entry>('SELECT * FROM outbox WHERE owner = ? ORDER BY createdAt, rowid LIMIT 1', owner);
    if (!row) break;
    if (!force && row.nextAttemptAt > Date.now()) return { sent, nextAttemptAt: row.nextAttemptAt };

    try {
      if (row.fileUri && !new File(row.fileUri).exists) throw new ApiError('A saved receipt file is unavailable.', 422);
      await sendSubmission(client, JSON.parse(row.payload) as Submission, row.idempotencyKey);
      if (!current()) break;
      sent++;
    } catch (error) {
      if (!current()) break;
      const message = error instanceof Error ? error.message : 'Sync failed.';
      if (!(error instanceof ApiError) || canRetry(error)) {
        const nextAttemptAt = Date.now() + Math.min(300_000, 5_000 * 2 ** Math.min(row.attempts, 6));
        conn.runSync('UPDATE outbox SET attempts = attempts + 1, lastError = ?, nextAttemptAt = ? WHERE id = ?', message, nextAttemptAt, row.id);
        return { sent, nextAttemptAt };
      }
      conn.runSync('INSERT OR REPLACE INTO outbox_error (owner, message) VALUES (?, ?)', owner, message);
    }
    conn.runSync('DELETE FROM outbox WHERE id = ?', row.id);
    if (row.fileUri) {
      const file = new File(row.fileUri);
      if (file.exists) file.delete();
    }
  }
  return { sent, nextAttemptAt: null };
}
