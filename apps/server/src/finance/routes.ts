import express, { type RequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { AccountKind, PaymentChannel, TransactionDirection } from '@finobix/contracts';
import type { AiMode } from '../shared/ai-mode.js';
import { DEFAULT_RATE_LIMITS, type RateLimits } from '../shared/config.js';
import { ApiError, ok, parse, rateLimit } from '../shared/http.js';
import type { AiLogService } from './ai-log.service.js';
import { AI_CATEGORIZATION_WARNING, AiSettingsInput, AiSettingsService, CATEGORIES_PLACEHOLDER, DEFAULT_CATEGORIES, DEFAULT_PROMPTS } from './ai-settings.service.js';
import { categoryRuleToApi, type CategoryRulesService } from './category-rules.service.js';
import { captureToApi, type CapturesService } from './captures.service.js';
import { EMAIL_STATUSES, type EmailLogService } from './email-log.service.js';
import type { IngestService } from './ingest.service.js';
import { requestHash, toApi, type TransactionsService } from './transactions.service.js';
import { isUnproven, type TransactionDoc } from './models.js';

/** Shape only; whether the category exists and is enabled is checked against the admin's list (see assertCategory). */
const CategoryId = z.string().regex(/^[a-z][a-z0-9_]{1,30}$/);
const IdempotencyKey = z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/, 'Idempotency-Key must be 8-128 URL-safe characters');

const categoryRuleBody = z.object({
  matchValue: z.string().trim().min(1).max(120),
  categoryId: CategoryId,
  applyToExisting: z.boolean().optional(),
}).strict();

const smsBatch = z
  .object({
    deviceId: z.string().regex(/^[A-Za-z0-9_-]{4,64}$/),
    messages: z
      .array(
        z
          .object({
            id: z.string().min(1).max(128),
            address: z.string().min(1).max(64),
            body: z.string().max(5000),
            date: z.number().int().positive(),
          })
          .strict(),
      )
      .max(500),
  })
  .strict();

const smsReceiptBatch = smsBatch.extend({
  messages: smsBatch.shape.messages.min(1).max(25).refine(messages =>
    new Set(messages.map(message => message.id)).size === messages.length, 'SMS inbox IDs must be unique within a batch'),
});

const isoDateTime = z.iso.datetime({ offset: true });
const dateOrDateTime = z.union([z.iso.date(), isoDateTime]).transform((v) => new Date(v.length === 10 ? `${v}T00:00:00+05:30` : v));

const manualCreate = z
  .object({
    direction: TransactionDirection,
    amountPaise: z.number().int().positive().max(1e12),
    occurredAt: isoDateTime,
    categoryId: CategoryId.optional(),
    counterparty: z.string().trim().min(1).max(120).nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
    channel: PaymentChannel.default('other'),
    accountKind: AccountKind.default('unknown'),
    accountLast4: z.string().regex(/^\d{4}$/).nullable().optional(),
    institution: z.string().trim().max(60).nullable().optional(),
  })
  .strict();

/** Fields every transaction allows editing; amount/date/direction only for manual or AI-read ones. */
const refundBody = z.object({ transactionId: z.string().min(1).max(64).nullable() }).strict();

const patchBody = z
  .object({
    categoryId: CategoryId.optional(),
    note: z.string().trim().max(500).nullable().optional(),
    counterparty: z.string().trim().min(1).max(120).nullable().optional(),
    direction: TransactionDirection.optional(),
    amountPaise: z.number().int().positive().max(1e12).optional(),
    occurredAt: isoDateTime.optional(),
    /** Confirm an AI-extracted transaction after review, or take an automatic confirmation back. */
    status: z.enum(['confirmed', 'needs_review']).optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');

const listQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().max(500).optional(),
    from: dateOrDateTime.optional(),
    to: dateOrDateTime.optional(),
    direction: TransactionDirection.optional(),
    categoryId: CategoryId.optional(),
    source: z.enum(['sms', 'email', 'csv', 'manual', 'text', 'image', 'statement']).optional(),
    status: z.enum(['confirmed', 'needs_review']).optional(),
    search: z.string().trim().min(1).max(100).optional(),
    institution: z.string().trim().min(1).max(60).optional(),
    accountLast4: z.string().regex(/^\d{4}$/, 'accountLast4 must be 4 digits').optional(),
  })
  .strict();

const rangeQuery = z.object({ from: dateOrDateTime.optional(), to: dateOrDateTime.optional() }).strict();
const textCapture = z.object({ text: z.string().trim().min(3).max(20_000), note: z.string().trim().max(500).optional() }).strict();
const captureListQuery = z
  .object({ status: z.enum(['pending', 'processing', 'done', 'no_transaction', 'failed']).optional() })
  .strict();

const aiListQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().max(500).optional(),
    kind: z.enum(['capture_text', 'capture_image', 'sms', 'email', 'categorize', 'itr_extract', 'itr_statement', 'itr_tiebreak', 'mail_classify', 'mail_extract']).optional(),
    status: z.enum(['success', 'error']).optional(),
    from: dateOrDateTime.optional(),
    to: dateOrDateTime.optional(),
  })
  .strict();

const emailListQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().max(500).optional(),
    status: z.enum(EMAIL_STATUSES).optional(),
    transactionId: z.string().min(1).max(64).optional(),
  })
  .strict();

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 5 } });

function idempotencyKey(req: express.Request): string | null {
  const key = req.get('idempotency-key');
  return key ? parse(IdempotencyKey, key) : null;
}

/**
 * A customer's AI bill for a period: real cost × AI_PRICE_MULTIPLIER + AI_DAILY_USD for each day. Admins see the real cost.
 * The rule is confidential: customers get only the total, never its parts, and no response or document may describe it.
 */
export const AI_PRICE_MULTIPLIER = 3;
const AI_DAILY_USD = 0.2;
/** First billed day, as a day number in Indian time: 1 January 2027. */
const AI_DAILY_FROM = Date.UTC(2027, 0, 1) / 86_400_000;
const istDay = (ms: number) => Math.floor((ms + 5.5 * 3_600_000) / 86_400_000);

/** Calendar days (Indian time) billed in [from, to): none before the first billed day or signup, none after `now`; today counts in full. */
export function aiBillDays(signedUpAt: Date, now: Date, from?: Date, to?: Date): number {
  const last = Math.min(now.getTime(), to ? to.getTime() - 1 : Infinity);
  if (from && from.getTime() > last) return 0;
  const first = Math.max(AI_DAILY_FROM, istDay(signedUpAt.getTime()), from ? istDay(from.getTime()) : -Infinity);
  return Math.max(0, istDay(last) - first + 1);
}

export function createFinanceRouter(deps: {
  requireUser: RequestHandler;
  transactions: TransactionsService;
  ingest: IngestService;
  captures: CapturesService;
  aiLog: AiLogService;
  aiMode: AiMode;
  /** AI work not done yet, for all users. */
  aiWaiting: () => Promise<number>;
  emailLog: EmailLogService;
  aiSettings: AiSettingsService;
  categoryRules: CategoryRulesService;
  requireAdmin: RequestHandler;
  rateLimits?: RateLimits;
}) {
  const { transactions, ingest, captures, aiLog, emailLog, aiSettings } = deps;
  const assertCategory = async (id: string | undefined) => {
    if (id !== undefined && !(await aiSettings.isAssignable(id))) {
      throw new ApiError('VALIDATION_ERROR', 'Unknown or disabled category.', [{ pointer: '/categoryId', code: 'UNKNOWN_CATEGORY', message: 'Unknown or disabled category' }]);
    }
  };
  const limits = deps.rateLimits ?? DEFAULT_RATE_LIMITS;
  const router = express.Router();
  const json = (limit: string) => express.json({ limit });

  // Enabled categories (admin-editable). Public so the login-free screens can label things.
  router.get('/categories', async (_req, res) => {
    ok(res, (await aiSettings.enabledCategories()).map((c) => ({ id: c.id, label: c.label, description: c.description, builtIn: c.builtIn })));
  });

  router.use(deps.requireUser);
  const userId = (res: express.Response) => res.locals.user!.id;

  // Per-user upload quotas. Mounted before body parsing so rejected requests stay cheap.
  const perUser = (max: number, what: string) =>
    rateLimit({ windowMs: 60_000, max, key: (_req, res) => userId(res), detail: `Too many ${what}. Try again shortly.` });
  const smsLimiter = perUser(limits.smsBatchPerMin, 'SMS uploads');
  const capturesLimiter = perUser(limits.capturesPerMin, 'captures');
  const manualLimiter = perUser(limits.manualPerMin, 'manual entries');

  const ruleLimiter = perUser(limits.manualPerMin, 'rule changes');
  router.get('/category-rules', async (_req, res) => {
    ok(res, (await deps.categoryRules.list(userId(res))).map(categoryRuleToApi));
  });
  router.post('/category-rules', ruleLimiter, json('16kb'), async (req, res) => {
    const body = parse(categoryRuleBody, req.body);
    await assertCategory(body.categoryId);
    const id = userId(res);
    const rule = await deps.categoryRules.upsert(id, body.matchValue, body.categoryId);
    const updatedCount = body.applyToExisting ? await deps.categoryRules.applyToExisting(id, rule) : 0;
    ok(res, { rule: categoryRuleToApi(rule), updatedCount });
  });
  router.delete('/category-rules/:id', ruleLimiter, async (req, res) => {
    await deps.categoryRules.remove(userId(res), String(req.params.id));
    res.status(204).end();
  });

  // ── Ingestion ──────────────────────────────────────────────────────────
  router.post('/sms/receipts', smsLimiter, json('1mb'), async (req, res) => {
    const body = parse(smsReceiptBatch, req.body);
    ok(res, await ingest.receiveSms(userId(res), body.deviceId, body.messages), undefined, 202);
  });

  router.post('/sms/batch', smsLimiter, json('3mb'), async (req, res) => {
    const body = parse(smsBatch, req.body);
    ok(res, await ingest.ingestSms(userId(res), body.deviceId, body.messages));
  });

  router.post('/captures/text', capturesLimiter, json('64kb'), async (req, res) => {
    const body = parse(textCapture, req.body);
    const { doc, created } = await captures.createText(userId(res), body, idempotencyKey(req));
    res.location(`/v1/captures/${doc._id}`);
    ok(res, captureToApi(doc), undefined, created ? 202 : 200);
  });

  router.post('/captures/image', capturesLimiter, upload.single('file'), async (req, res) => {
    if (!req.file) throw new ApiError('VALIDATION_ERROR', 'Attach the image as multipart field "file".', [{ pointer: '/file', code: 'REQUIRED', message: 'Required' }]);
    const note = req.body?.note ? parse(z.string().trim().max(500), req.body.note) : undefined;
    const { doc, created } = await captures.createImage(userId(res), { buffer: req.file.buffer, contentType: req.file.mimetype }, note, idempotencyKey(req));
    res.location(`/v1/captures/${doc._id}`);
    ok(res, captureToApi(doc), undefined, created ? 202 : 200);
  });

  router.get('/captures', async (req, res) => {
    const q = parse(captureListQuery, req.query);
    ok(res, (await captures.list(userId(res), q.status)).map(captureToApi));
  });

  router.get('/captures/:id', async (req, res) => {
    ok(res, captureToApi(await captures.get(userId(res), req.params.id)));
  });

  router.get('/captures/:id/image', async (req, res) => {
    const { body, contentType } = await captures.image(userId(res), req.params.id);
    res.set({ 'Content-Type': contentType, 'Cache-Control': res.locals.accountAccess ? 'no-store, private' : 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' }).send(body);
  });

  // ── Transactions ───────────────────────────────────────────────────────
  router.post('/transactions', manualLimiter, json('16kb'), async (req, res) => {
    const body = parse(manualCreate, req.body);
    await assertCategory(body.categoryId);
    const key = idempotencyKey(req);
    const hash = requestHash(body);
    const { doc, created } = await transactions.insert(
      userId(res),
      {
        source: 'manual',
        // Without a key every request creates a new entry.
        sourceRef: key ?? crypto.randomUUID(),
        requestHash: hash,
        direction: body.direction,
        amountPaise: body.amountPaise,
        currency: 'INR',
        occurredAt: new Date(body.occurredAt),
        institution: body.institution ?? null,
        accountKind: body.accountKind,
        accountLast4: body.accountLast4 ?? null,
        channel: body.channel,
        counterparty: body.counterparty ?? null,
        reference: null,
        balancePaise: null,
        categoryId: body.categoryId ?? (body.direction === 'credit' ? 'income' : 'uncategorized'),
        categorySource: body.categoryId ? 'user' : 'rule',
        status: 'confirmed',
        note: body.note ?? null,
      },
      { checkDuplicates: false },
    );
    if (!created && doc.requestHash !== hash) throw new ApiError('IDEMPOTENCY_CONFLICT');
    res.location(`/v1/transactions/${doc._id}`);
    ok(res, toApi(doc), undefined, created ? 201 : 200);
  });

  router.get('/transactions', async (req, res) => {
    const q = parse(listQuery, req.query);
    const { items, pagination } = await transactions.list(userId(res), q, q.search ? await aiSettings.enabledCategories() : []);
    ok(res, items, { pagination });
  });

  router.get('/transactions/:id', async (req, res) => {
    const transaction = toApi(await transactions.get(userId(res), req.params.id));
    ok(res, transaction);
  });

  router.patch('/transactions/:id', json('16kb'), async (req, res) => {
    const body = parse(patchBody, req.body);
    await assertCategory(body.categoryId);
    const current = await transactions.get(userId(res), req.params.id);
    const editableCore = current.source === 'manual' || isUnproven(current) || !!current.foreignAmount;
    if (!editableCore && (body.amountPaise !== undefined || body.direction !== undefined || body.occurredAt !== undefined)) {
      throw new ApiError('VALIDATION_ERROR', 'Amount, direction and date come from the bank message and cannot be edited.', [
        { pointer: '/amountPaise', code: 'READ_ONLY', message: 'Read-only for bank-sourced transactions' },
      ]);
    }
    const set: Partial<TransactionDoc> = {};
    if (body.categoryId !== undefined) Object.assign(set, { categoryId: body.categoryId, categorySource: 'user' });
    if (body.note !== undefined) set.note = body.note;
    if (body.counterparty !== undefined) set.counterparty = body.counterparty;
    if (body.direction !== undefined) set.direction = body.direction;
    if (body.amountPaise !== undefined) set.amountPaise = body.amountPaise;
    if (body.occurredAt !== undefined) set.occurredAt = new Date(body.occurredAt);
    // The user corrected what AI read: reading the mail again must not overwrite it.
    if (isUnproven(current) && [body.amountPaise, body.direction, body.occurredAt, body.counterparty].some((v) => v !== undefined)) set.categorySource = 'user';
    if (body.status === 'needs_review') {
      if (!current.confirmedBy) throw new ApiError('VALIDATION_ERROR', 'Only an automatic confirmation can be taken back.');
      Object.assign(set, { status: 'needs_review', confirmedBy: null, keepInReview: true });
    } else if (body.status) Object.assign(set, { status: body.status, confirmedBy: null }); // the user's word, no longer automatic
    ok(res, toApi(await transactions.update(userId(res), req.params.id, set)));
  });

  /** Which purchase a refund pays back; null removes the link. */
  router.put('/transactions/:id/refund-of', json('2kb'), async (req, res) => {
    const { transactionId } = parse(refundBody, req.body);
    ok(res, toApi(await transactions.chooseRefund(userId(res), req.params.id, transactionId)));
  });

  /** Not a transfer or reversal after all: both records stand on their own again. */
  router.delete('/transactions/:id/link', async (req, res) => {
    ok(res, toApi(await transactions.unlink(userId(res), req.params.id)));
  });

  router.delete('/transactions/:id', async (req, res) => {
    await transactions.softDelete(userId(res), req.params.id);
    res.status(204).end();
  });

  // ── Insights ───────────────────────────────────────────────────────────
  router.get('/balances', async (_req, res) => {
    ok(res, await transactions.balances(userId(res)));
  });

  router.get('/accounts', async (_req, res) => {
    ok(res, await transactions.accounts(userId(res)));
  });

  router.get('/summary', async (req, res) => {
    const q = parse(rangeQuery, req.query);
    ok(res, await transactions.summary(userId(res), q.from, q.to));
  });

  // AI activity: the signed-in user's own AI calls only.
  // Which model answered and what it cost is for admins; customers see what was done with the answer.
  const visible = <T extends { model: string | null; provider: string | null; costUsd: number | null }>(res: express.Response, call: T): T =>
    (res.locals.user!.isAdmin ? call : { ...call, model: null, provider: null, costUsd: null });

  router.get('/ai/calls', async (req, res) => {
    const q = parse(aiListQuery, req.query);
    const { items, pagination } = await aiLog.list(userId(res), q);
    ok(res, items.map((c) => visible(res, c)), { pagination });
  });

  router.get('/ai/calls/:id', async (req, res) => {
    const call = await aiLog.get(userId(res), parse(z.string().min(1).max(64), req.params.id));
    ok(res, visible(res, call));
  });

  // Captured emails and what happened to each: the signed-in user's own only.
  router.get('/emails', async (req, res) => {
    const { items, counts, pagination } = await emailLog.list(userId(res), parse(emailListQuery, req.query));
    ok(res, items, { pagination, counts });
  });

  router.get('/emails/:id', async (req, res) => {
    ok(res, await emailLog.get(userId(res), parse(z.string().min(1).max(64), req.params.id)));
  });

  // ── Admin: system prompts and categories used by every AI call ──
  router.get('/admin/ai-settings', deps.requireAdmin, async (_req, res) => {
    const current = await aiSettings.get();
    ok(res, {
      current,
      defaults: { prompts: DEFAULT_PROMPTS, categories: DEFAULT_CATEGORIES },
      placeholder: CATEGORIES_PLACEHOLDER,
      aiCategorizationWarning: AI_CATEGORIZATION_WARNING,
      // Exactly what the model receives as the system prompt right now.
      rendered: {
        extraction: AiSettingsService.render(current.prompts.extraction, current.categories),
        categorize: AiSettingsService.render(current.prompts.categorize, current.categories),
      },
    });
  });

  router.put('/admin/ai-settings', deps.requireAdmin, json('128kb'), async (req, res) => {
    const body = parse(AiSettingsInput, req.body);
    ok(res, await aiSettings.update(body, res.locals.user!.email));
  });

  // Off by default. Turning it on must acknowledge the cost warning.
  router.put('/admin/ai-settings/categorization', deps.requireAdmin, json('1kb'), async (req, res) => {
    const body = parse(z.object({ enabled: z.boolean(), acknowledgeCost: z.boolean().optional() }).strict(), req.body);
    if (body.enabled && body.acknowledgeCost !== true) throw new ApiError('VALIDATION_ERROR', AI_CATEGORIZATION_WARNING);
    ok(res, await aiSettings.setAiCategorization(body.enabled, res.locals.user!.email));
  });

  // Paid or free models, for every user.
  const modeView = async () => {
    const [current, free, waiting] = await Promise.all([aiSettings.get(), deps.aiMode.free.status(), deps.aiWaiting()]);
    return { mode: await aiSettings.mode(), updatedAt: current.updatedAt, updatedBy: current.updatedBy, waiting, free };
  };

  router.get('/admin/ai-settings/mode', deps.requireAdmin, async (_req, res) => {
    ok(res, await modeView());
  });

  router.put('/admin/ai-settings/mode', deps.requireAdmin, json('1kb'), async (req, res) => {
    const { mode } = parse(z.object({ mode: z.enum(['paid', 'free']) }).strict(), req.body);
    if (mode === 'free' && !(await deps.aiMode.free.status()).ready) {
      throw new ApiError('RESOURCE_CONFLICT', 'No free model is available right now. Try again later.');
    }
    await aiSettings.setMode(mode, res.locals.user!.email);
    ok(res, await modeView());
  });

  router.get('/admin/ai-settings/history', deps.requireAdmin, async (_req, res) => {
    ok(res, await aiSettings.listHistory());
  });

  router.get('/ai/summary', async (req, res) => {
    const q = parse(rangeQuery, req.query);
    const [summary, creditsExhausted] = await Promise.all([aiLog.summary(userId(res), q.from, q.to), deps.aiMode.exhausted()]);
    const user = res.locals.user!;
    if (user.isAdmin) return ok(res, { ...summary, creditsExhausted });
    const bill = summary.costUsd * AI_PRICE_MULTIPLIER + aiBillDays(user.createdAt, new Date(), q.from, q.to) * AI_DAILY_USD;
    ok(res, { ...summary, creditsExhausted, costUsd: Number(bill.toFixed(6)), byKind: summary.byKind.map((k) => ({ ...k, costUsd: null })) });
  });

  return router;
}
