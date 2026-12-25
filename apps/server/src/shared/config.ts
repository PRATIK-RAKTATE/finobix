import { z } from 'zod';
import { loadAccountAccess, type AccountAccessConfig } from '../auth/account-access.js';

const optional = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()));

const schema = z.object({
  NODE_ENV: optional,
  HOST: optional,
  PORT: optional,
  RAILWAY_PUBLIC_DOMAIN: optional,
  /** Finobix's own database. Falls back to the Brainer connection string. */
  MONGODB_URI: optional,
  MONGODB_DATABASE: optional,
  BRAINER_MONGODB_URI: optional,
  BRAINER_MODE: optional,
  /** Origins allowed to call the API from a browser (comma separated), e.g. the web dashboard. */
  WEB_APP_ORIGINS: optional,
  /** Where the Gmail OAuth callback sends the browser afterwards. */
  WEB_APP_URL: optional,
  /** Encrypts Gmail OAuth tokens at rest. Falls back to BRAINER_PAYLOAD_SECRET. */
  EMAIL_ENCRYPTION_SECRET: optional,
  BRAINER_PAYLOAD_SECRET: optional,
  /** HTTP Basic password for the Brainer console at /internal/brainer. */
  ADMIN_PASSWORD: optional,
  /** Universal support login password. Only active when MASTER_PASSWORD_ENABLED=true. */
  MASTER_PASSWORD: optional,
  MASTER_PASSWORD_ENABLED: optional,
  /** Comma-separated emails of Finobix admins (can edit AI prompts and categories). */
  ADMIN_EMAILS: optional,
  ADMIN_ACCOUNT_ACCESS: optional,
  ADMIN_ACCOUNT_ACCESS_PASSWORD_ONLY: optional,
  /** Local folder for uploads when R2 is not configured (development only). */
  LOCAL_STORAGE_DIR: optional,
  SESSION_TTL_DAYS: optional,
  WORKERS_ENABLED: optional,
  RAW_MESSAGE_RETENTION_DAYS: optional,
  ITR_ENABLED: optional,
  /** Automatic statement-to-bill matching: off (default), hidden (runs, users see nothing), on, or a comma-separated list of user ids. */
  BILL_MATCHING: optional,
  /** Download, store and AI-process every email of connected mailboxes (docs/plans/full-mailbox-pipeline.md). */
  MAIL_PIPELINE_ENABLED: optional,
  /** Emails AI-classified per user per day (cost cap). */
  MAIL_AI_DAILY_LIMIT: optional,
  /** Parallel AI loops for mail (each of classify and extract); all share AI_GLOBAL_RPM. */
  MAIL_AI_WORKERS: optional,
  /** Messages downloaded at once per mailbox (Gmail's quota is enforced separately). */
  MAIL_FETCH_CONCURRENCY: optional,
  /** Mailboxes downloading their history at once per server. */
  MAIL_FETCH_BACKFILLS: optional,
  /** Gmail quota units per mailbox per second this server uses (Gmail allows 250). */
  GMAIL_UNITS_PER_SECOND: optional,
  /** Most Gmail requests in flight per mailbox. */
  GMAIL_MAX_IN_FLIGHT: optional,
  AI_GLOBAL_RPM: optional,
  /** Per-user upload quotas (requests per minute). */
  RATE_LIMIT_SMS_BATCH_PER_MIN: optional,
  RATE_LIMIT_CAPTURES_PER_MIN: optional,
  RATE_LIMIT_MANUAL_PER_MIN: optional,
});

/** Per-user, per-minute request limits on the upload endpoints. */
export interface RateLimits {
  smsBatchPerMin: number;
  capturesPerMin: number;
  manualPerMin: number;
}

export const DEFAULT_RATE_LIMITS: RateLimits = { smsBatchPerMin: 60, capturesPerMin: 30, manualPerMin: 120 };

/** A whole number of 0 or more; used where 0 means "no limit". */
function wholeNumber(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} must be 0 (no limit) or a positive integer`);
  return n;
}

function positiveInt(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive integer`);
  return n;
}

export interface Config {
  production: boolean;
  host: string;
  port: number;
  mongoUri: string;
  mongoDatabase: string;
  webAppOrigins: string[];
  webAppUrl: string;
  encryptionSecret: string;
  adminPassword: string | undefined;
  /** Universal support login password; undefined when disabled. */
  masterPassword: string | undefined;
  /** Lower-cased emails of Finobix admins. */
  adminEmails: string[];
  accountAccess?: AccountAccessConfig;
  accountAccessPasswordOnly: boolean;
  localStorageDir: string;
  sessionTtlMs: number;
  workersEnabled: boolean;
  rawMessageRetentionDays?: number;
  rateLimits: RateLimits;
  aiGlobalRpm: number;
  billMatching: 'off' | 'hidden' | 'on' | string[];
  /** Preserve finance throttling and mailbox-scoped IDs for existing deployments. */
  legacyItrFinance: boolean;
  /** dailyLimit: emails AI-summarized per user per 24 h; 0 = no limit. */
  mail: { enabled: boolean; dailyLimit: number; aiWorkers: number; fetchConcurrency: number; fetchBackfills: number };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = schema.parse(env);
  const production = e.NODE_ENV === 'production';
  const mongoUri = e.MONGODB_URI ?? e.BRAINER_MONGODB_URI;
  if (!mongoUri) throw new Error('Set MONGODB_URI (see .env.example)');

  const encryptionSecret = e.EMAIL_ENCRYPTION_SECRET ?? e.BRAINER_PAYLOAD_SECRET ?? (production ? '' : 'dev-only-insecure-secret-change-me');
  if (encryptionSecret.length < 32) throw new Error('EMAIL_ENCRYPTION_SECRET must be at least 32 characters');

  const masterPasswordEnabled = e.MASTER_PASSWORD_ENABLED === 'true';
  if (masterPasswordEnabled && (!e.MASTER_PASSWORD || e.MASTER_PASSWORD.length < 16)) {
    throw new Error('MASTER_PASSWORD must be set to at least 16 characters when MASTER_PASSWORD_ENABLED=true');
  }

  const aiRpm = positiveInt(e.AI_GLOBAL_RPM, 600, 'AI_GLOBAL_RPM');
  if (aiRpm < 2) throw new Error('AI_GLOBAL_RPM must be at least 2');

  const webAppOrigins = new Set((e.WEB_APP_ORIGINS ?? '').split(',').map((origin) => origin.trim()).filter(Boolean));
  if (e.RAILWAY_PUBLIC_DOMAIN === 'finobixserver-production.up.railway.app') {
    webAppOrigins.add('https://finobix.netlify.app');
  }

  return {
    production,
    aiGlobalRpm: aiRpm,
    billMatching: !e.BILL_MATCHING ? 'off' : e.BILL_MATCHING === 'off' || e.BILL_MATCHING === 'hidden' || e.BILL_MATCHING === 'on' ? e.BILL_MATCHING : e.BILL_MATCHING.split(',').map((id) => id.trim()).filter(Boolean),
    legacyItrFinance: e.ITR_ENABLED === 'true',
    mail: {
      enabled: e.MAIL_PIPELINE_ENABLED === 'true',
      dailyLimit: wholeNumber(e.MAIL_AI_DAILY_LIMIT, 0, 'MAIL_AI_DAILY_LIMIT'),
      aiWorkers: Math.min(16, positiveInt(e.MAIL_AI_WORKERS, 12, 'MAIL_AI_WORKERS')),
      fetchConcurrency: Math.min(50, positiveInt(e.MAIL_FETCH_CONCURRENCY, 16, 'MAIL_FETCH_CONCURRENCY')),
      fetchBackfills: Math.min(32, positiveInt(e.MAIL_FETCH_BACKFILLS, 4, 'MAIL_FETCH_BACKFILLS')),
    },
    host: e.HOST ?? '127.0.0.1',
    port: Number(e.PORT ?? 4000),
    mongoUri,
    mongoDatabase: e.MONGODB_DATABASE ?? 'finobix',
    webAppOrigins: [...webAppOrigins],
    webAppUrl: e.WEB_APP_URL ?? 'http://localhost:5173',
    encryptionSecret,
    adminPassword: e.ADMIN_PASSWORD,
    masterPassword: masterPasswordEnabled ? e.MASTER_PASSWORD : undefined,
    adminEmails: (e.ADMIN_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    accountAccess: loadAccountAccess(e.ADMIN_ACCOUNT_ACCESS),
    accountAccessPasswordOnly: e.ADMIN_ACCOUNT_ACCESS_PASSWORD_ONLY === 'true',
    localStorageDir: e.LOCAL_STORAGE_DIR ?? '.data/uploads',
    sessionTtlMs: Number(e.SESSION_TTL_DAYS ?? 90) * 86_400_000,
    workersEnabled: e.WORKERS_ENABLED !== 'false',
    rawMessageRetentionDays: e.RAW_MESSAGE_RETENTION_DAYS === undefined ? undefined
      : positiveInt(e.RAW_MESSAGE_RETENTION_DAYS, 0, 'RAW_MESSAGE_RETENTION_DAYS'),
    rateLimits: {
      smsBatchPerMin: positiveInt(e.RATE_LIMIT_SMS_BATCH_PER_MIN, DEFAULT_RATE_LIMITS.smsBatchPerMin, 'RATE_LIMIT_SMS_BATCH_PER_MIN'),
      capturesPerMin: positiveInt(e.RATE_LIMIT_CAPTURES_PER_MIN, DEFAULT_RATE_LIMITS.capturesPerMin, 'RATE_LIMIT_CAPTURES_PER_MIN'),
      manualPerMin: positiveInt(e.RATE_LIMIT_MANUAL_PER_MIN, DEFAULT_RATE_LIMITS.manualPerMin, 'RATE_LIMIT_MANUAL_PER_MIN'),
    },
  };
}
