import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { logger } from '../brainer/observe.js';

/**
 * HTTP helpers implementing docs/api/API_ENGINEERING_STANDARD.md:
 * `{ data, meta }` success envelope and RFC 9457 problem+json errors.
 */

export type ErrorCode =
  | 'INVALID_REQUEST'
  | 'AUTHENTICATION_REQUIRED'
  | 'ACCESS_DENIED'
  | 'RESOURCE_NOT_FOUND'
  | 'NOT_FOUND'
  | 'RESOURCE_CONFLICT'
  | 'IDEMPOTENCY_CONFLICT'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'VALIDATION_ERROR'
  | 'RATE_LIMIT_EXCEEDED'
  | 'INTERNAL_SERVER_ERROR'
  | 'SERVICE_UNAVAILABLE'
  | 'USER_ALREADY_EXISTS'
  | 'INVALID_CREDENTIALS'
  | 'EMAIL_NOT_CONFIGURED';

const registry: Record<ErrorCode, { status: number; title: string }> = {
  INVALID_REQUEST: { status: 400, title: 'Malformed request' },
  AUTHENTICATION_REQUIRED: { status: 401, title: 'Authentication required' },
  ACCESS_DENIED: { status: 403, title: 'Access denied' },
  NOT_FOUND: { status: 404, title: 'Resource not found' },
  RESOURCE_NOT_FOUND: { status: 404, title: 'Resource not found' },
  RESOURCE_CONFLICT: { status: 409, title: 'Conflicting resource state' },
  IDEMPOTENCY_CONFLICT: { status: 409, title: 'Idempotency key reused with a different request' },
  PAYLOAD_TOO_LARGE: { status: 413, title: 'Payload too large' },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, title: 'Unsupported media type' },
  VALIDATION_ERROR: { status: 422, title: 'Request validation failed' },
  RATE_LIMIT_EXCEEDED: { status: 429, title: 'Rate limit exceeded' },
  INTERNAL_SERVER_ERROR: { status: 500, title: 'Internal server error' },
  SERVICE_UNAVAILABLE: { status: 503, title: 'Service unavailable' },
  USER_ALREADY_EXISTS: { status: 409, title: 'An account with this email already exists' },
  INVALID_CREDENTIALS: { status: 401, title: 'Email or password is incorrect' },
  EMAIL_NOT_CONFIGURED: { status: 503, title: 'Gmail connection is not configured on this server' },
};

export interface FieldError {
  pointer: string;
  code: string;
  message: string;
}

export class ApiError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    readonly detail?: string,
    readonly errors?: FieldError[],
  ) {
    super(detail ?? registry[code].title);
    this.status = registry[code].status;
  }
}

/** Parses and validates input at the request boundary; throws a 422 with JSON Pointer paths. */
export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new ApiError(
    'VALIDATION_ERROR',
    'One or more fields are invalid.',
    result.error.issues.map((issue) => ({
      pointer: '/' + issue.path.map(String).join('/'),
      code: issue.code.toUpperCase(),
      message: issue.message,
    })),
  );
}

export function requestId(): RequestHandler {
  return (req, res, next) => {
    const inbound = req.get('x-request-id');
    const id = inbound && /^[A-Za-z0-9_.:-]{8,128}$/.test(inbound) ? inbound : `req_${randomUUID()}`;
    res.locals.requestId = id;
    res.set('X-Request-ID', id);
    next();
  };
}

/** Minimal CORS for the web dashboard. Mobile clients don't need it. */
export function cors(origins: string[]): RequestHandler {
  const allowed = new Set(origins);
  return (req, res, next) => {
    const origin = req.get('origin');
    if (origin && allowed.has(origin)) {
      res.set({
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, Idempotency-Key, X-Request-ID',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Expose-Headers': 'X-Request-ID, Location',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      });
    }
    if (req.method === 'OPTIONS') {
      res.status(origin && allowed.has(origin) ? 204 : 403).end();
      return;
    }
    next();
  };
}

/**
 * Simple fixed-window rate limiter, per process. Used for login brute-force
 * protection and per-user upload quotas (the key can read `res.locals.user`
 * when mounted after `requireUser`).
 */
export function rateLimit(options: {
  windowMs: number;
  max: number;
  key: (req: Request, res: Response) => string;
  detail?: string;
}): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, options.windowMs).unref();
  return (req, res, next) => {
    const key = options.key(req, res);
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + options.windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > options.max) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return next(new ApiError('RATE_LIMIT_EXCEEDED', options.detail ?? 'Too many attempts. Try again later.'));
    }
    next();
  };
}

export function ok<T>(res: Response, data: T, meta?: Record<string, unknown>, status = 200) {
  res.status(status).json(meta ? { data, meta } : { data });
}

export function notFoundHandler(): RequestHandler {
  return (_req, _res, next: NextFunction) => next(new ApiError('RESOURCE_NOT_FOUND'));
}

export function errorHandler(): ErrorRequestHandler {
  return (err, req, res, next) => {
    if (res.headersSent) return next(err);
    let error: ApiError;
    if (err instanceof ApiError) error = err;
    else if (err?.type === 'entity.too.large' || err?.code === 'LIMIT_FILE_SIZE') error = new ApiError('PAYLOAD_TOO_LARGE');
    else if (typeof err?.code === 'string' && err?.name === 'MulterError') error = new ApiError('VALIDATION_ERROR', 'Invalid multipart upload.');
    else if (err?.type === 'entity.parse.failed') error = new ApiError('INVALID_REQUEST', 'Request body is not valid JSON.');
    else {
      error = new ApiError('INTERNAL_SERVER_ERROR', 'The request could not be completed.');
      logger.error({ event: 'unhandled_error', requestId: res.locals.requestId, path: req.path, err: err instanceof Error ? err.message : String(err) });
    }
    const requestId = res.locals.requestId as string | undefined;
    if (error.status === 401) res.set('WWW-Authenticate', 'Bearer');
    res
      .status(error.status)
      .type('application/problem+json')
      .json({
        type: `https://api.finobix.app/problems/${error.code.toLowerCase().replace(/_/g, '-')}`,
        title: registry[error.code].title,
        status: error.status,
        detail: error.detail ?? registry[error.code].title,
        code: error.code,
        ...(requestId ? { requestId, instance: `urn:request:${requestId}` } : {}),
        ...(error.errors ? { errors: error.errors } : {}),
      });
  };
}

/** Opaque cursor over (sortValue, id) for stable descending pagination. */
export function encodeCursor(sortValue: string, id: string): string {
  return Buffer.from(JSON.stringify([sortValue, id]), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): { sortValue: string; id: string } {
  try {
    const [sortValue, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as [string, string];
    if (typeof sortValue !== 'string' || typeof id !== 'string') throw new Error();
    return { sortValue, id };
  } catch {
    throw new ApiError('VALIDATION_ERROR', 'Invalid cursor.', [{ pointer: '/cursor', code: 'INVALID_CURSOR', message: 'Invalid cursor' }]);
  }
}
