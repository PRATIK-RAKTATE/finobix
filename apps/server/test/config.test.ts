import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/shared/config.js';

const base = { MONGODB_URI: 'mongodb://127.0.0.1:27017' };

test('master password is disabled unless MASTER_PASSWORD_ENABLED=true', () => {
  assert.equal(loadConfig({ ...base, MASTER_PASSWORD: 'a'.repeat(32) }).masterPassword, undefined);
  assert.equal(loadConfig({ ...base, MASTER_PASSWORD_ENABLED: '1', MASTER_PASSWORD: 'a'.repeat(32) }).masterPassword, undefined);
  assert.equal(loadConfig({ ...base, MASTER_PASSWORD_ENABLED: 'false', MASTER_PASSWORD: 'a'.repeat(32) }).masterPassword, undefined);
});

test('enabling the master password requires a 16+ character value', () => {
  assert.throws(() => loadConfig({ ...base, MASTER_PASSWORD_ENABLED: 'true' }), /MASTER_PASSWORD/);
  assert.throws(() => loadConfig({ ...base, MASTER_PASSWORD_ENABLED: 'true', MASTER_PASSWORD: 'short' }), /MASTER_PASSWORD/);
  assert.equal(
    loadConfig({ ...base, MASTER_PASSWORD_ENABLED: 'true', MASTER_PASSWORD: 'a'.repeat(16) }).masterPassword,
    'a'.repeat(16),
  );
});
