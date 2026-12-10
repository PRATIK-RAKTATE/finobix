import { createHmac, timingSafeEqual } from 'node:crypto';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export interface AccountAccessConfig {
  adminUserId: string;
  totpKey: Buffer;
}

export function loadAccountAccess(value?: string): AccountAccessConfig | undefined {
  if (!value) return;
  const match = /^([A-Za-z0-9_-]{1,128}):([A-Z2-7]{32})$/.exec(value);
  if (!match) throw new Error('Set ADMIN_ACCOUNT_ACCESS to the existing admin user ID, a colon, and a 32-character Base32 TOTP secret.');
  const [, adminUserId, secret] = match;

  const totpKey = Buffer.alloc(20);
  let bits = 0;
  let buffer = 0;
  let offset = 0;
  for (const character of secret) {
    buffer = (buffer << 5) | alphabet.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      totpKey[offset++] = (buffer >> bits) & 255;
    }
  }
  return { adminUserId, totpKey };
}

/** A six-digit RFC 6238 code with a single 30-second step of clock tolerance. */
export function verifyAccountAccessCode(key: Buffer, code: string, now: Date): number | undefined {
  const current = Math.floor(now.getTime() / 30_000);
  const input = Buffer.alloc(8);
  const given = Buffer.from(code);
  for (const step of [current, current - 1, current + 1]) {
    input.writeBigUInt64BE(BigInt(step));
    const mac = createHmac('sha1', key).update(input).digest();
    const offset = mac[mac.length - 1]! & 15;
    const number = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
    if (timingSafeEqual(given, Buffer.from(String(number).padStart(6, '0')))) return step;
  }
}

const item = '[A-Za-z0-9_-]+';
const accountReads = [
  '/v1/me',
  '/v1/(?:accounts|balances|summary|category-rules|ai/(?:calls|summary))',
  `/v1/(?:transactions|emails|captures)(?:/${item})?`,
  `/v1/(?:captures/${item}/image|ai/calls/${item})`,
  '/v1/email/accounts',
  '/v1/mail/(?:stats|search|messages)',
  `/v1/mail/messages/${item}(?:/html|/attachments/${item})?`,
  '/v1/itr/(?:consent|scan/status|mailboxes/primary|settings|reconcile/summary|transactions)',
  '/v1/itr/(?:documents|bills|statements)',
  `/v1/itr/(?:documents|bills|statements)/${item}(?:/file)?`,
  `/v1/itr/statements/${item}/(?:rows|review)`,
  `/v1/itr/transactions/${item}/${item}`,
].map(path => new RegExp(`^${path}$`));

export function allowsAccountAccess(method: string, path: string): boolean {
  if (method === 'POST') return path === '/v1/auth/logout';
  return method === 'GET' && accountReads.some(pattern => pattern.test(path));
}
