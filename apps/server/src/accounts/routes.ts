import express, { type RequestHandler } from 'express';
import { z } from 'zod';
import { ok, parse } from '../shared/http.js';
import type { AccountsService } from './service.js';

const last4 = z.string().regex(/^\d{4}$/, 'Enter only the last 4 digits.');
const fields = z.object({
  institution: z.string().trim().min(1).max(80).nullable(),
  kind: z.enum(['bank', 'credit_card', 'debit_card']),
  last4,
  name: z.string().trim().min(1).max(80).nullable(),
  parentAccountId: z.string().max(64).nullable(),
  olderLast4: z.array(last4).max(20),
  upiIds: z.array(z.string().trim().toLowerCase().regex(/^[\w.-]{2,}@[a-z][a-z0-9]+$/)).max(20),
}).strict();
const createBody = fields.partial().required({ institution: true, kind: true, last4: true });
const mergeBody = z.object({ fromId: z.string().min(1).max(64) }).strict();
const mailboxBody = z.object({ decision: z.enum(['confirmed', 'rejected']).nullable() }).strict();
const passwordBody = z.object({ password: z.string().min(1).max(200).nullable() }).strict();

/** `/v1/finance-accounts`: the user's own bank accounts and cards. */
export function createAccountsRouter(accounts: AccountsService, requireUser: RequestHandler) {
  const router = express.Router();
  router.use(requireUser, express.json({ limit: '16kb' }));
  const uid = (res: express.Response) => res.locals.user!.id;
  const one = async (res: express.Response, id: string) => (await accounts.listForApi(uid(res))).find((a) => a.id === id);

  router.get('/', async (_req, res) => ok(res, await accounts.listForApi(uid(res))));
  router.get('/suggestions', async (_req, res) => ok(res, await accounts.suggestions(uid(res))));
  router.get('/gaps', async (_req, res) => ok(res, await accounts.gaps(uid(res))));
  router.get('/balance-gaps', async (_req, res) => ok(res, await accounts.balanceGaps(uid(res))));
  router.post('/', async (req, res) => {
    const doc = await accounts.create(uid(res), { name: null, parentAccountId: null, olderLast4: [], upiIds: [], ...parse(createBody, req.body ?? {}) });
    ok(res, await one(res, doc._id), undefined, 201);
  });
  router.patch('/:id', async (req, res) => {
    const doc = await accounts.update(uid(res), req.params.id, parse(fields.partial(), req.body ?? {}));
    ok(res, await one(res, doc._id));
  });
  router.delete('/:id', async (req, res) => {
    await accounts.remove(uid(res), req.params.id);
    res.status(204).end();
  });
  router.post('/:id/merge', async (req, res) => {
    await accounts.merge(uid(res), req.params.id, parse(mergeBody, req.body ?? {}).fromId);
    ok(res, await one(res, req.params.id));
  });
  router.put('/:id/mailboxes/:mailboxId', async (req, res) => {
    await accounts.decideMailbox(uid(res), req.params.id, req.params.mailboxId, parse(mailboxBody, req.body ?? {}).decision);
    ok(res, await one(res, req.params.id));
  });
  router.put('/:id/statement-password', async (req, res) => {
    await accounts.setPassword(uid(res), req.params.id, parse(passwordBody, req.body ?? {}).password);
    ok(res, await one(res, req.params.id));
  });
  return router;
}
