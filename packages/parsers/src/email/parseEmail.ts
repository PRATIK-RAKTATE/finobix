import { INSTITUTIONS } from '@finobix/constants';
import { parseTransactionText, type ParsedSms } from '../sms/parseSms';

export interface EmailInput {
  /** Gmail message id. */
  id: string;
  /** Lower-case sender address, e.g. "alerts@hdfcbank.net". */
  fromEmail: string;
  subject: string;
  /** Plain-text body (HTML already converted). */
  text: string;
  /** Received time, epoch milliseconds. */
  date: number;
}

/** Subjects of receipts, bills and transaction alerts from any sender. */
const FINANCIAL_SUBJECT =
  /\b(debited|credited|transaction|txn|spent|payment (?:received|successful|done|confirmation)|paid|receipt|invoice|bill|statement of charges|order (?:confirmed|placed)|refund|e-?mandate|auto[- ]?debit|emi)\b/i;

const MAX_TEXT_CHARS = 4000;

function domainOf(email: string): string {
  return email.split('@')[1]?.toLowerCase() ?? '';
}

/** Bank code for a sender address, matching the domain or any parent domain. */
export function institutionForEmail(fromEmail: string): string | null {
  const domain = domainOf(fromEmail);
  if (!domain) return null;
  const match = INSTITUTIONS.find((inst) => inst.emailDomains.some((d) => domain === d || domain.endsWith('.' + d)));
  return match?.code ?? null;
}

/** True for bank alerts and for bills / receipts / payment emails from anyone. */
export function isFinancialEmail(email: Pick<EmailInput, 'fromEmail' | 'subject'>): boolean {
  return institutionForEmail(email.fromEmail) !== null || FINANCIAL_SUBJECT.test(email.subject);
}

/**
 * Gmail search query that narrows sync to likely financial mail, so personal
 * mail is never downloaded. Keep in sync with `isFinancialEmail`.
 */
export const FINANCIAL_EMAIL_QUERY = (() => {
  const domains = INSTITUTIONS.flatMap((i) => i.emailDomains);
  const from = `from:(${domains.join(' OR ')})`;
  const subject =
    'subject:(debited OR credited OR transaction OR txn OR spent OR payment OR paid OR receipt OR invoice OR bill OR order OR refund OR emi)';
  return `{${from} ${subject}} -in:spam -in:trash`;
})();

/**
 * Rule-based parse of a bank alert email. Returns null for non-bank senders
 * (merchant receipts, bills) — those need AI extraction instead.
 */
export function parseEmail(email: EmailInput): ParsedSms | null {
  const institution = institutionForEmail(email.fromEmail);
  if (!institution) return null;
  return parseTransactionText({
    source: 'email',
    sourceRef: email.id,
    text: `${email.subject}. ${email.text}`.slice(0, MAX_TEXT_CHARS),
    date: email.date,
    institution,
  });
}
