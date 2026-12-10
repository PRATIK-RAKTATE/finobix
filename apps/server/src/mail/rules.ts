import type { MailMessage, MailType } from './models.js';

/**
 * Free first pass before the AI: mail that is plainly not about money is
 * sorted here without an AI call. It stays conservative: anything that names a
 * payment, bill or amount, or carries an attachment, still goes to the AI.
 */

const OTP_SUBJECT = /\b(?:otp|one[- ]time (?:password|passcode|pin|code)|verification code|security code|login code|sign[- ]in code|passcode|2fa|two[- ]factor)\b/i;
const SECURITY_SUBJECT = /\b(?:new (?:sign[- ]in|login|device)|password (?:reset|changed|change)|reset your password|verify your (?:email|account)|confirm your email|suspicious (?:sign[- ]in|activity|login))\b/i;
/** An OTP with its code near the start of the body, e.g. "Your OTP is 482913". */
const OTP_BODY = /\b(?:otp|one[- ]time password|verification code|security code)\b[^\n]{0,60}?\b\d{4,8}\b/i;
const MONEY_WORDS = /\b(?:invoice|receipt|statement|debited|credited|refund|payment (?:successful|received|confirmed|done|due)|paid|order (?:confirmed|placed)|bill|mandate|emi|premium|salary|transaction alert)\b/i;
const AMOUNT = /(?:₹|\brs\.?\s?\d|\binr\s?\d|\$\s?\d|€\s?\d|£\s?\d)/i;

export function ruleType(m: Pick<MailMessage, 'subject' | 'textHead' | 'labelIds' | 'attachments'>): MailType | null {
  if (m.attachments.length) return null;
  const head = m.textHead.slice(0, 600);
  if (MONEY_WORDS.test(`${m.subject}\n${head}`)) return null;
  if (OTP_SUBJECT.test(m.subject) || OTP_BODY.test(head.slice(0, 400))) return 'otp_security';
  if (SECURITY_SUBJECT.test(m.subject)) return 'otp_security';
  if (m.labelIds.includes('CATEGORY_SOCIAL') && !AMOUNT.test(`${m.subject}\n${head}`)) return 'social';
  return null;
}
