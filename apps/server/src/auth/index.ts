import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import express, { type Request, type RequestHandler, type Router } from 'express';
import type { Collection, Db } from 'mongodb';
import { z } from 'zod';
import { ApiError, ok, parse, rateLimit } from '../shared/http.js';
import type { UserDataProvider } from '../shared/user-data.js';
import { allowsAccountAccess, verifyAccountAccessCode, type AccountAccessConfig } from './account-access.js';
import { DUMMY_HASH, hashPassword, verifyPassword } from './password.js';

export interface User {
  _id: string;
  email: string;
  name: string | null;
  passwordHash: string;
  deletingAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface Session {
  /** sha256 of the bearer token; the token itself is never stored. */
  _id: string;
  userId: string;
  client: 'android' | 'web' | 'other';
  deviceName: string | null;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
  delegatedBy?: { userId: string; sessionId: string };
}

/** Audit record for every successful login with MASTER_PASSWORD. */
interface MasterPasswordLogin {
  userId: string;
  email: string;
  ip: string | null;
  userAgent: string | null;
  client: Session['client'];
  deviceName: string | null;
  at: Date;
}

export interface AuthedUser {
  id: string;
  email: string;
  name: string | null;
  createdAt: Date;
  isAdmin: boolean;
}

declare module 'express-serve-static-core' {
  interface Locals {
    user?: AuthedUser;
    sessionId?: string;
    accountAccess?: boolean;
  }
}

const TOKEN_PREFIX = 'fbx_';
const ACCOUNT_ACCESS_TTL_MS = 15 * 60_000;
const ADMIN_REAUTH_TTL_MS = 5 * 60_000;

const NewPassword = z.string().min(8, 'Password must be at least 8 characters').max(128);
const credentials = z.object({
  email: z.email().max(254).transform((e) => e.toLowerCase()),
  password: NewPassword,
});

const registerBody = credentials.extend({ name: z.string().trim().min(1).max(80).optional() }).strict();
const loginBody = credentials
  .extend({
    client: z.enum(['android', 'web', 'other']).default('other'),
    deviceName: z.string().trim().max(80).optional(),
  })
  .strict();

const accountAccessBody = z.object({
  email: credentials.shape.email,
  code: z.string().regex(/^\d{6}$/).optional(),
  password: NewPassword.optional(),
  reason: z.string().trim().min(1).max(300).optional(),
}).strict().refine(value => !value.code || Boolean(value.reason), {
  path: ['reason'],
  message: 'Enter a reason when confirming access with an authenticator code.',
});

const changePasswordBody = z.object({ currentPassword: z.string().min(1).max(128), newPassword: NewPassword }).strict();
const deleteAccountBody = z.object({ password: z.string().min(1).max(128) }).strict();

const hashToken = (token: string) => createHash('sha256').update(token).digest('base64url');

function publicUser(user: Pick<User, '_id' | 'email' | 'name' | 'createdAt'>, adminEmails: readonly string[] = []) {
  return { id: user._id, email: user.email, name: user.name, createdAt: user.createdAt.toISOString(), isAdmin: adminEmails.includes(user.email) };
}

export interface AuthModule {
  router: Router;
  /** Rejects the request with 401 unless it carries a valid bearer token. Sets `res.locals.user`. */
  requireUser: RequestHandler;
  /** Like `requireUser`, then 403 unless the user's email is in ADMIN_EMAILS. */
  requireAdmin: RequestHandler;
  canOpenAccounts(adminUserId: string): boolean;
  accountAccessPasswordOnly: boolean;
  accountAccessTarget(token: string, adminUserId: string, adminSessionId: string): Promise<string>;
  /**
   * Registers a module's per-user data for `GET /v1/me/export` and `DELETE /v1/me`.
   * Exports merge in registration order; deletion runs in reverse order.
   */
  addUserDataProvider(provider: UserDataProvider): void;
}

export async function createAuthModule(options: {
  db: Db;
  sessionTtlMs: number;
  adminEmails?: string[];
  masterPassword?: string;
  accountAccess?: AccountAccessConfig;
  accountAccessPasswordOnly?: boolean;
  webAppUrl?: string;
}): Promise<AuthModule> {
  const adminEmails = options.adminEmails ?? [];
  const { accountAccess, accountAccessPasswordOnly = false } = options;
  const users: Collection<User> = options.db.collection('users');
  const sessions: Collection<Session> = options.db.collection('sessions');
  const masterLogins: Collection<MasterPasswordLogin> = options.db.collection('auth_audit');
  const accessAudit = options.db.collection<{
    _id: string;
    adminUserId: string;
    targetUserId: string;
    reason: string;
    authorizedAt: Date;
    verification: 'admin-password' | 'authenticator';
  }>('admin_account_access_audit');
  await Promise.all([
    users.createIndex({ email: 1 }, { unique: true }),
    sessions.createIndex({ userId: 1 }),
    sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    masterLogins.createIndex({ userId: 1, at: -1 }),
  ]);

  // Hashed once so comparison is constant time regardless of password length.
  const masterKey = options.masterPassword === undefined
    ? undefined
    : createHash('sha256').update(options.masterPassword).digest();
  const isMasterPassword = (password: string) =>
    masterKey !== undefined && timingSafeEqual(createHash('sha256').update(password).digest(), masterKey);

  async function issueSession(
    userId: string, client: Session['client'], deviceName: string | null, delegation?: {
      actor: NonNullable<Session['delegatedBy']>;
      expiresAt: Date;
    },
  ) {
    const token = TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const now = new Date();
    const expiresAt = delegation?.expiresAt ?? new Date(now.getTime() + options.sessionTtlMs);
    await sessions.insertOne({
      _id: hashToken(token), userId, client, deviceName, createdAt: now, lastUsedAt: now, expiresAt,
      ...(delegation ? { delegatedBy: delegation.actor } : {}),
    });
    return { accessToken: token, tokenType: 'Bearer', expiresAt: expiresAt.toISOString() };
  }

  const requireUser: RequestHandler = async (req, res, next) => {
    const header = req.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token.startsWith(TOKEN_PREFIX)) return next(new ApiError('AUTHENTICATION_REQUIRED'));
    const id = hashToken(token);
    const now = new Date();
    const session = await sessions.findOne({ _id: id, expiresAt: { $gt: now } });
    if (!session) return next(new ApiError('AUTHENTICATION_REQUIRED', 'Session expired or invalid. Log in again.'));
    const user = await users.findOne({ _id: session.userId }, { projection: { passwordHash: 0 } });
    if (!user || (user.deletingAt && !(req.method === 'DELETE' && req.path === '/me'))) {
      return next(new ApiError('AUTHENTICATION_REQUIRED'));
    }
    if (session.delegatedBy) {
      const actor = session.delegatedBy;
      if (actor.userId !== accountAccess?.adminUserId) return next(new ApiError('AUTHENTICATION_REQUIRED'));
      const [admin, parent] = await Promise.all([
        users.findOne({ _id: actor.userId, deletingAt: { $exists: false } }, { projection: { email: 1 } }),
        sessions.findOne({ _id: actor.sessionId, userId: actor.userId, expiresAt: { $gt: now }, delegatedBy: { $exists: false } }),
      ]);
      if (!admin || !parent || !adminEmails.includes(admin.email)) {
        return next(new ApiError('AUTHENTICATION_REQUIRED'));
      }
      if (!allowsAccountAccess(req.method, req.baseUrl + req.path)) {
        return next(new ApiError('ACCESS_DENIED', 'Admin account access is read-only and limited to dashboard data.'));
      }
      res.locals.accountAccess = true;
    } else if (now.getTime() - session.lastUsedAt.getTime() > 3_600_000) {
      // Normal sessions slide. Delegated sessions always expire at their original deadline.
      await sessions.updateOne({ _id: id }, { $set: { lastUsedAt: now, expiresAt: new Date(now.getTime() + options.sessionTtlMs) } });
    }
    res.locals.user = { id: user._id, email: user.email, name: user.name, createdAt: user.createdAt, isAdmin: !session.delegatedBy && adminEmails.includes(user.email) };
    res.locals.sessionId = id;
    next();
  };

  const requireAdmin: RequestHandler = (req, res, next) => {
    return requireUser(req, res, (err?: unknown) => {
      if (err) return next(err);
      if (!res.locals.user?.isAdmin) return next(new ApiError('ACCESS_DENIED', 'Only Finobix admins can do this.'));
      next();
    });
  };

  const limiter = rateLimit({
    windowMs: 60_000,
    max: 10,
    key: (req: Request) => `${req.ip}:${String(req.body?.email ?? '').toLowerCase()}`,
  });

  const router = express.Router();
  const json = express.json({ limit: '16kb' });

  router.post('/auth/register', json, limiter, async (req, res) => {
    const body = parse(registerBody, req.body);
    const now = new Date();
    const user: User = {
      _id: randomUUID(),
      email: body.email,
      name: body.name ?? null,
      passwordHash: await hashPassword(body.password),
      createdAt: now,
      updatedAt: now,
    };
    try {
      await users.insertOne(user);
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw new ApiError('USER_ALREADY_EXISTS');
      throw error;
    }
    const session = await issueSession(user._id, 'other', null);
    res.location('/v1/me');
    ok(res, { user: publicUser(user, adminEmails), ...session }, undefined, 201);
  });

  router.post('/auth/login', json, limiter, async (req, res) => {
    const body = parse(loginBody, req.body);
    const user = await users.findOne({ email: body.email });
    const valid = await verifyPassword(body.password, user?.passwordHash ?? DUMMY_HASH);
    const viaMasterPassword = !valid && isMasterPassword(body.password);
    if (!user || (!valid && !viaMasterPassword) || user.deletingAt) throw new ApiError('INVALID_CREDENTIALS');
    if (viaMasterPassword) {
      await masterLogins.insertOne({
        userId: user._id,
        email: user.email,
        ip: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
        client: body.client,
        deviceName: body.deviceName ?? null,
        at: new Date(),
      });
    }
    const session = await issueSession(user._id, body.client, body.deviceName ?? null);
    ok(res, { user: publicUser(user, adminEmails), ...session });
  });

  const accountAccessLimiter = rateLimit({ windowMs: 60_000, max: 5, key: (_req, res) => res.locals.user!.id });
  router.post('/admin/account-access', requireAdmin, accountAccessLimiter, json, async (req, res) => {
    const actor = { userId: res.locals.user!.id, sessionId: res.locals.sessionId! };
    if (!accountAccess || actor.userId !== accountAccess.adminUserId) {
      throw new ApiError('ACCESS_DENIED', 'This admin account is not enrolled for account access.');
    }
    const { email, code, reason, password } = parse(accountAccessBody, req.body);
    if (!code && (!accountAccessPasswordOnly || !password)) {
      throw new ApiError('ACCESS_DENIED', 'Confirm this account access with the configured admin credentials.');
    }
    const now = new Date();
    const parent = await sessions.findOne({
      _id: actor.sessionId, userId: actor.userId, delegatedBy: { $exists: false },
      expiresAt: { $gt: now },
    });
    if (!parent) throw new ApiError('AUTHENTICATION_REQUIRED', 'Sign in again before starting admin account access.');
    if (password !== undefined) {
      const admin = await users.findOne({ _id: actor.userId, deletingAt: { $exists: false } });
      if (!admin || !(await verifyPassword(password, admin.passwordHash))) {
        throw new ApiError('INVALID_CREDENTIALS', 'The admin password is incorrect.');
      }
    } else if (parent.createdAt.getTime() <= now.getTime() - ADMIN_REAUTH_TTL_MS) {
      throw new ApiError('AUTHENTICATION_REQUIRED', 'Sign in again before starting admin account access.');
    }
    const step = code ? verifyAccountAccessCode(accountAccess.totpKey, code, now) : undefined;
    if (code && step === undefined) throw new ApiError('ACCESS_DENIED', 'The authenticator code is invalid or has expired.');
    const target = await users.findOne({ email, deletingAt: { $exists: false } }, {
      projection: { _id: 1, email: 1, name: 1, createdAt: 1 },
    });
    if (!target) throw new ApiError('RESOURCE_NOT_FOUND', 'Finobix user not found.');

    try {
      // A code's audit ID also claims its time step across all API instances.
      await accessAudit.insertOne({
        _id: step === undefined ? randomUUID() : `${actor.userId}:${step}`,
        adminUserId: actor.userId,
        targetUserId: target._id,
        reason: reason ?? 'Admin panel account access',
        authorizedAt: now,
        verification: code ? 'authenticator' : 'admin-password',
      });
    } catch (error) {
      if (step !== undefined && (error as { code?: number }).code === 11000) {
        throw new ApiError('ACCESS_DENIED', 'That authenticator code was already used.');
      }
      throw error;
    }
    const expiresAt = new Date(Math.min(parent.expiresAt.getTime(), now.getTime() + ACCOUNT_ACCESS_TTL_MS));
    const session = await issueSession(target._id, 'web', 'Admin account access', { actor, expiresAt });
    ok(res, { user: publicUser(target), ...session, webAppUrl: options.webAppUrl }, undefined, 201);
  });

  router.post('/auth/logout', requireUser, async (_req, res) => {
    await sessions.deleteOne({ _id: res.locals.sessionId });
    res.status(204).end();
  });

  router.get('/me', requireUser, async (_req, res) => {
    const user = await users.findOne({ _id: res.locals.user!.id });
    if (!user) throw new ApiError('RESOURCE_NOT_FOUND');
    ok(res, publicUser(user, res.locals.accountAccess ? [] : adminEmails));
  });

  // ── Account management (web Settings) ──────────────────────────────────
  const providers: UserDataProvider[] = [];
  /** Guards the endpoints that check the password against guessing with a stolen token. */
  const passwordLimiter = rateLimit({ windowMs: 60_000, max: 10, key: (_req, res) => res.locals.user!.id });

  async function userWithPassword(userId: string, password: string): Promise<User> {
    const user = await users.findOne({ _id: userId });
    if (!user || !(await verifyPassword(password, user.passwordHash))) throw new ApiError('INVALID_CREDENTIALS', 'The password is incorrect.');
    return user;
  }

  router.post('/me/password', requireUser, passwordLimiter, json, async (req, res) => {
    const body = parse(changePasswordBody, req.body);
    const user = await userWithPassword(res.locals.user!.id, body.currentPassword);
    await users.updateOne({ _id: user._id }, { $set: { passwordHash: await hashPassword(body.newPassword), updatedAt: new Date() } });
    // Sign out every other device; the session making the change stays valid.
    await sessions.deleteMany({ userId: user._id, _id: { $ne: res.locals.sessionId! } });
    res.status(204).end();
  });

  router.get('/me/export', requireUser, async (_req, res) => {
    const userId = res.locals.user!.id;
    const user = await users.findOne({ _id: userId });
    if (!user) throw new ApiError('RESOURCE_NOT_FOUND');
    const parts = await Promise.all(providers.map((p) => p.export(userId)));
    res.set('Content-Disposition', 'attachment; filename="finobix-export.json"');
    ok(res, Object.assign({ user: publicUser(user, adminEmails) }, ...parts));
  });

  router.delete('/me', requireUser, passwordLimiter, json, async (req, res) => {
    const body = parse(deleteAccountBody, req.body);
    const user = await userWithPassword(res.locals.user!.id, body.password);
    await users.updateOne({ _id: user._id }, { $set: { deletingAt: new Date() } });
    // Stop other devices from uploading while we delete. The current session stays
    // until the end, so a failed deletion can simply be retried.
    await sessions.deleteMany({ userId: user._id, _id: { $ne: res.locals.sessionId! } });
    for (const provider of [...providers].reverse()) await provider.delete(user._id);
    await masterLogins.deleteMany({ userId: user._id });
    await users.deleteOne({ _id: user._id });
    await sessions.deleteMany({ userId: user._id });
    res.status(204).end();
  });

  return {
    router,
    requireUser,
    requireAdmin,
    accountAccessPasswordOnly,
    canOpenAccounts(adminUserId) {
      return accountAccess?.adminUserId === adminUserId;
    },
    async accountAccessTarget(token, adminUserId, adminSessionId) {
      if (accountAccess?.adminUserId !== adminUserId) throw new ApiError('ACCESS_DENIED');
      const session = await sessions.findOne({
        _id: hashToken(token), expiresAt: { $gt: new Date() },
        'delegatedBy.userId': adminUserId, 'delegatedBy.sessionId': adminSessionId,
      });
      if (!session) throw new ApiError('ACCESS_DENIED', 'Open the Finobix account again to run this action.');
      return session.userId;
    },
    addUserDataProvider(provider) {
      providers.push(provider);
    },
  };
}
