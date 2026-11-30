import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { EncryptedSecret } from '../models.js';

export class CryptoService {
  private readonly key: Buffer;

  constructor(secret: string) {
    if (!secret || secret.length < 16) {
      throw new Error('EMAIL_ENCRYPTION_SECRET (>= 32 chars) is required to encrypt OAuth credentials');
    }
    this.key = createHash('sha256').update('finobix-email-credentials-v1:' + secret).digest();
  }

  encryptJson<T>(value: T): EncryptedSecret {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: encrypted.toString('base64'),
    };
  }

  decryptJson<T>(secret: EncryptedSecret): T {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key,
      Buffer.from(secret.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(secret.tag, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(secret.ciphertext, 'base64')),
      decipher.final(),
    ]);
    return JSON.parse(decrypted.toString('utf8')) as T;
  }

  signState(payload: Record<string, unknown>): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', this.key).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  verifyState<T extends Record<string, unknown>>(token: string, maxAgeMs = 15 * 60_000): T {
    const parts = token.split('.');
    if (parts.length !== 2) throw new Error('Invalid OAuth state');
    const [encoded, sig] = parts;
    const expected = createHmac('sha256', this.key).update(encoded).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new Error('Invalid OAuth state signature');
    }
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T & { iat?: number };
    if (typeof parsed.iat !== 'number' || Date.now() - parsed.iat > maxAgeMs) {
      throw new Error('Expired OAuth state');
    }
    return parsed;
  }
}
