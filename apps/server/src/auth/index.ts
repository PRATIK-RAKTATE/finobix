import { createHash, randomBytes, randomUUID } from 'node:crypto';
import express, { type Request, type RequestHandler, type Router } from 'express';
import type { Collection, Db } from 'mongodb';
import { z } from 'zod';
import { ApiError, ok, parse, rateLimit } from '../shared/http.js';
import type { UserDataProvider } from '../shared/user-data.js';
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
}

export interface AuthedUser {
  id: string;
  email: string;
  name: string | null;
  isAdmin: boolean;
}

declare module 'express-serve-static-core' {
  interface Locals {
    user?: AuthedUser;
    sessionId?: string;
  }
}

const TOKEN_PREFIX = 'fbx_';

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
  /**
   * Registers a module's per-user data for `GET /v1/me/export` and `DELETE /v1/me`.
   * Exports merge in registration order; deletion runs in reverse order.
   */
  addUserDataProvider(provider: UserDataProvider): void;
}

export async function createAuthModule(options: { db: Db; sessionTtlMs: number; adminEmails?: string[] }): Promise<AuthModule> {
  const adminEmails = options.adminEmails ?? [];
  const users: Collection<User> = options.db.collection('users');
  const sessions: Collection<Session> = options.db.collection('sessions');
  await Promise.all([
    users.createIndex({ email: 1 }, { unique: true }),
    sessions.createIndex({ userId: 1 }),
    sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
  ]);

  async function issueSession(userId: string, client: Session['client'], deviceName: string | null) {
    const token = TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + options.sessionTtlMs);
    await sessions.insertOne({ _id: hashToken(token), userId, client, deviceName, createdAt: now, lastUsedAt: now, expiresAt });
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
    // Sliding expiry, written at most once an hour.
    if (now.getTime() - session.lastUsedAt.getTime() > 3_600_000) {
      await sessions.updateOne({ _id: id }, { $set: { lastUsedAt: now, expiresAt: new Date(now.getTime() + options.sessionTtlMs) } });
    }
    res.locals.user = { id: user._id, email: user.email, name: user.name, isAdmin: adminEmails.includes(user.email) };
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
    if (!user || !valid || user.deletingAt) throw new ApiError('INVALID_CREDENTIALS');
    const session = await issueSession(user._id, body.client, body.deviceName ?? null);
    ok(res, { user: publicUser(user, adminEmails), ...session });
  });

  router.post('/auth/logout', requireUser, async (_req, res) => {
    await sessions.deleteOne({ _id: res.locals.sessionId });
    res.status(204).end();
  });

  router.get('/me', requireUser, async (_req, res) => {
    const user = await users.findOne({ _id: res.locals.user!.id });
    if (!user) throw new ApiError('RESOURCE_NOT_FOUND');
    ok(res, publicUser(user, adminEmails));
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
    await users.deleteOne({ _id: user._id });
    await sessions.deleteMany({ userId: user._id });
    res.status(204).end();
  });

  return {
    router,
    requireUser,
    requireAdmin,
    addUserDataProvider(provider) {
      providers.push(provider);
    },
  };
}
