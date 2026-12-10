import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { loadAccountAccess, verifyAccountAccessCode } from '../src/auth/account-access.js';
import { createApp } from '../src/app.js';
import type { Session, User } from '../src/auth/index.js';
import { createBrainer } from '../src/brainer/index.js';
import { createBlobStore } from '../src/shared/blob-store.js';
import { loadConfig } from '../src/shared/config.js';
import { connectDatabase } from '../src/shared/db.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;

test('account access accepts the RFC 6238 SHA-1 test code in its time window', () => {
  const config = loadAccountAccess('admin:GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(config?.totpKey.toString(), '12345678901234567890');
  assert.equal(verifyAccountAccessCode(config!.totpKey, '287082', new Date(59_000)), 1);
  assert.equal(verifyAccountAccessCode(config!.totpKey, '287082', new Date(120_000)), undefined);
});

test('only the enrolled admin can open an audited, expiring, read-only account session', {
  skip: !uri && 'set FINOBIX_TEST_MONGODB_URI to run API tests',
}, async (t) => {
  const adminId = 'admin-account-id';
  const adminEmail = 'admin@example.com';
  const targetEmail = 'target@example.com';
  const env = {
    MONGODB_URI: uri,
    ADMIN_EMAILS: `${adminEmail},${targetEmail}`,
    ADMIN_ACCOUNT_ACCESS: `${adminId}:GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ`,
    ADMIN_ACCOUNT_ACCESS_PASSWORD_ONLY: 'true',
    WEB_APP_URL: 'https://dashboard.example.com',
    MAIL_PIPELINE_ENABLED: 'true',
  };
  const config = loadConfig(env);
  const database = await connectDatabase(config.mongoUri, `finobix_account_access_${process.pid}_${Date.now()}`);
  t.after(async () => {
    await database.db.dropDatabase();
    await database.close();
  });
  const brainer = await createBrainer({ BRAINER_MODE: 'memory' });
  t.after(brainer.close);
  const blobs = createBlobStore(env, { production: false, localDir: '/tmp' });
  const finobix = await createApp({ config, env, database, brainer: brainer.brainer, blobs });
  const server = finobix.app.listen(0, '127.0.0.1');
  t.after(async () => {
    server.close();
    await finobix.close();
  });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const call = (path: string, method = 'GET', token?: string, body?: unknown) => fetch(base + path, {
    method,
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  const password = 'test account password';
  const users = database.db.collection<User>('users');
  const sessions = database.db.collection<Session>('sessions');
  const register = async (email: string) => {
    const response = await call('/auth/register', 'POST', undefined, { email, password });
    assert.equal(response.status, 201);
    return (await response.json()).data;
  };
  const original = await register(adminEmail);
  const admin = await users.findOneAndDelete({ _id: original.user.id });
  await users.insertOne({ ...admin!, _id: adminId });
  const login = await call('/auth/login', 'POST', undefined, { email: adminEmail, password });
  const { accessToken: adminToken } = (await login.json()).data;
  const target = await register(targetEmail);
  const outsider = await register('outsider@example.com');

  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac('sha1', '12345678901234567890').update(step).digest();
  const code = String((mac.readUInt32BE(mac[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
  const path = '/admin/account-access';
  const grant = { email: targetEmail, reason: 'Review company account', code };
  assert.equal((await call(path, 'POST', undefined, grant)).status, 401);
  assert.equal((await call(path, 'POST', outsider.accessToken, grant)).status, 403);
  assert.equal((await call(path, 'POST', target.accessToken, grant)).status, 403);
  const passwordGrant = { email: targetEmail, password };
  assert.equal((await call(path, 'POST', undefined, passwordGrant)).status, 401);
  assert.equal((await call(path, 'POST', target.accessToken, passwordGrant)).status, 403);
  assert.equal((await call(path, 'POST', adminToken, { ...passwordGrant, password: 'wrong admin password' })).status, 401);

  const parentId = createHash('sha256').update(adminToken).digest('base64url');
  await sessions.updateOne({ _id: parentId }, { $set: { createdAt: new Date(Date.now() - 360_000) } });
  assert.equal((await call(path, 'POST', adminToken, grant)).status, 401);
  const browserGrant = { ...grant, password };
  const attempts = await Promise.all([call(path, 'POST', adminToken, browserGrant), call(path, 'POST', adminToken, browserGrant)]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [201, 403]);
  const { user, accessToken, expiresAt, webAppUrl } = (await attempts.find(response => response.status === 201)!.json()).data;
  assert.equal(user.id, target.user.id);
  assert.equal(user.isAdmin, false);
  assert.equal(webAppUrl, env.WEB_APP_URL);
  assert.ok(Date.parse(expiresAt) > Date.now() && Date.parse(expiresAt) <= Date.now() + 900_000);

  const profile = await call('/me', 'GET', accessToken);
  assert.deepEqual((await profile.json()).data, user);
  assert.equal((await call('/transactions', 'GET', accessToken)).status, 200);
  assert.equal((await call('/email/accounts', 'GET', accessToken)).status, 200);
  assert.equal((await call('/transactions', 'POST', accessToken, {})).status, 403);
  assert.equal((await call('/admin/overview', 'GET', accessToken)).status, 403);
  assert.equal((await call('/me/export', 'GET', accessToken)).status, 403);
  assert.equal((await call('/email/accounts/oauth-url', 'POST', accessToken, {})).status, 403);
  assert.equal((await call(path, 'POST', accessToken, grant)).status, 403);

  const audit = await database.db.collection('admin_account_access_audit').find().toArray();
  assert.equal(audit.length, 1);
  assert.equal(audit[0]!.adminUserId, adminId);
  assert.equal(audit[0]!.targetUserId, target.user.id);
  assert.equal(audit[0]!.reason, grant.reason);
  assert.equal(audit[0]!.verification, 'authenticator');

  const passwordSession = await call(path, 'POST', adminToken, passwordGrant);
  assert.equal(passwordSession.status, 201);
  const passwordToken = (await passwordSession.json()).data.accessToken;
  assert.equal((await call('/me', 'GET', passwordToken)).status, 200);
  assert.equal((await call('/transactions', 'POST', passwordToken, {})).status, 403);
  const passwordAudit = await database.db.collection('admin_account_access_audit')
    .findOne({ verification: 'admin-password' });
  assert.equal(passwordAudit?.targetUserId, target.user.id);

  const overview = await call('/admin/overview', 'GET', adminToken);
  const adminOverview = (await overview.json()).data;
  assert.equal(adminOverview.accountAccess, true);
  assert.equal(adminOverview.accountAccessPasswordOnly, true);
  const targetOverview = await call('/admin/overview', 'GET', target.accessToken);
  assert.equal((await targetOverview.json()).data.accountAccess, false);

  const workPath = path + '/work';
  const sync = { action: 'sync', accountToken: accessToken };
  assert.equal((await call(workPath, 'POST', accessToken, sync)).status, 403);
  assert.equal((await call(workPath, 'POST', target.accessToken, sync)).status, 403);
  const secondLogin = await call('/auth/login', 'POST', undefined, { email: adminEmail, password });
  const secondToken = (await secondLogin.json()).data.accessToken;
  assert.equal((await call(workPath, 'POST', secondToken, sync)).status, 403);
  const startedSync = await call(workPath, 'POST', adminToken, sync);
  assert.equal(startedSync.status, 202);
  assert.deepEqual((await startedSync.json()).data, { started: 0 });
  const resumedAi = await call(workPath, 'POST', adminToken, { ...sync, action: 'resume-ai' });
  assert.equal(resumedAi.status, 202);
  assert.deepEqual((await resumedAi.json()).data, { requeued: 0, processing: true });
  const workAudit = await database.db.collection('admin_account_work_audit')
    .find({ adminUserId: adminId, targetUserId: target.user.id }).toArray();
  assert.deepEqual(workAudit.map(event => event.action).sort(), ['resume-ai', 'sync']);

  const delegatedId = createHash('sha256').update(accessToken).digest('base64url');
  await sessions.updateOne({ _id: delegatedId }, { $set: { lastUsedAt: new Date(0) } });
  assert.equal((await call('/me', 'GET', accessToken)).status, 200);
  assert.equal((await sessions.findOne({ _id: delegatedId }))?.expiresAt.toISOString(), expiresAt);
  assert.equal((await call('/auth/logout', 'POST', adminToken)).status, 204);
  assert.equal((await call('/me', 'GET', accessToken)).status, 401);
  assert.equal((await call('/me', 'GET', target.accessToken)).status, 200);
});
