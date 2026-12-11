import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { CryptoService } from './crypto.service.js';
import type { Collection } from 'mongodb';
import type { EmailAccount, EmailFolder } from '../models.js';
import { GMAIL_UNITS, GmailThrottle } from './gmail-throttle.js';
import { bodyText, decodeHtmlEntities, sanitizeEmailHtml } from './sanitize.service.js';

export type OAuthCredentials = {
  accessToken: string;
  refreshToken?: string;
  expiryDate: number;
  scope?: string;
  tokenType?: string;
};

export type OAuthClientConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
};

export type ParsedGmailAttachment = {
  gmailAttachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
};

export type ParsedGmailMessage = {
  gmailMessageId: string;
  threadId: string;
  historyId?: string;
  labelIds: string[];
  folders: EmailFolder[];
  isRead: boolean;
  isStarred: boolean;
  isArchived: boolean;
  isTrash: boolean;
  from: string;
  fromEmail: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  snippet: string;
  textBody: string;
  htmlBody?: string;
  messageIdHeader?: string;
  referencesHeader?: string;
  date: number;
  /** Gmail's estimate of the whole message size in bytes. */
  sizeEstimate?: number;
  attachments: ParsedGmailAttachment[];
};

/** One page of `history.list`: what changed in the mailbox since a history id. */
export type GmailHistoryPage = {
  history?: {
    messagesAdded?: { message: { id: string; labelIds?: string[] } }[];
    messagesDeleted?: { message: { id: string } }[];
    labelsAdded?: { message: { id: string }; labelIds?: string[] }[];
    labelsRemoved?: { message: { id: string }; labelIds?: string[] }[];
  }[];
  historyId?: string;
  nextPageToken?: string;
};

/** A Gmail API call that failed with an HTTP status (404: message gone, 400: bad page token, ...). */
export class GmailApiError extends Error {
  constructor(readonly status: number, detail: string) {
    super(`Gmail API ${status}: ${detail.slice(0, 240)}`);
    this.name = 'GmailApiError';
  }
}

export class GmailAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GmailAuthError';
  }
}

type GmailPart = {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: { name?: string; value?: string }[];
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
};

type GmailMessageRaw = {
  id: string;
  threadId: string;
  historyId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  sizeEstimate?: number;
  payload?: GmailPart;
};

function decodeBase64Url(input?: string): Buffer {
  if (!input) return Buffer.alloc(0);
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64');
}

function splitAddresses(value?: string): string[] {
  if (!value) return [];
  return value.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s => s.trim()).filter(Boolean);
}

function extractEmailAddress(header: string): string {
  const match = header.match(/<([^>]+)>/);
  return (match ? match[1] : header).trim().toLowerCase();
}

function computeFolders(labelIds: string[]): {
  folders: EmailFolder[];
  isRead: boolean;
  isStarred: boolean;
  isArchived: boolean;
  isTrash: boolean;
} {
  const set = new Set(labelIds);
  const isTrash = set.has('TRASH');
  const isStarred = set.has('STARRED');
  const isRead = !set.has('UNREAD');
  const isInbox = set.has('INBOX') && !isTrash;
  const isSent = set.has('SENT') && !isTrash;
  const isDraft = set.has('DRAFT') && !isTrash;
  const isArchived = !isTrash && !isInbox && !isSent && !isDraft;

  const folders: EmailFolder[] = [];
  if (isInbox) folders.push('inbox');
  if (isSent) folders.push('sent');
  if (isDraft) folders.push('drafts');
  if (isStarred && !isTrash) folders.push('starred');
  if (isTrash) folders.push('trash');
  if (isArchived) folders.push('archived');

  return { folders, isRead, isStarred, isArchived, isTrash };
}

function collectParts(part: GmailPart | undefined, state: { text: string[]; html: string[]; attachments: ParsedGmailAttachment[] }) {
  if (!part) return;
  const mime = (part.mimeType ?? '').toLowerCase();
  const filename = part.filename?.trim() ?? '';
  const attachmentId = part.body?.attachmentId;

  const inlineFile = filename && part.partId && part.body?.data ? `inline:${part.partId}` : undefined;
  if ((attachmentId || inlineFile) && (filename || !mime.startsWith('text/'))) {
    state.attachments.push({
      gmailAttachmentId: (attachmentId || inlineFile)!,
      filename: filename || 'attachment',
      mimeType: part.mimeType || 'application/octet-stream',
      size: part.body?.size ?? 0,
    });
  } else if (mime === 'text/plain' && part.body?.data) {
    state.text.push(decodeBase64Url(part.body.data).toString('utf8'));
  } else if (mime === 'text/html' && part.body?.data) {
    state.html.push(decodeBase64Url(part.body.data).toString('utf8'));
  }

  if (Array.isArray(part.parts)) {
    for (const child of part.parts) collectParts(child, state);
  }
}

/** Mail dates before this are impossible for a Gmail message (Gmail launched in 2004). */
export const EARLIEST_MAIL_TIME = Date.UTC(2000, 0, 1);
/** A mail time Finobix can trust: after 2000 and not more than a day in the future (clock skew). */
export const isPlausibleMailTime = (time: number, now = Date.now()) =>
  Number.isFinite(time) && time >= EARLIEST_MAIL_TIME && time <= now + 86_400_000;

const MAX_DETACHED_BODY_BYTES = 4_000_000;

/** Body parts Gmail returns as a separate download (big bodies): text with an attachment id, no data and no file name. */
function detachedBodies(part: GmailPart | undefined, found: GmailPart[] = []): GmailPart[] {
  if (!part) return found;
  const mime = (part.mimeType ?? '').toLowerCase();
  if ((mime === 'text/plain' || mime === 'text/html') && !part.filename?.trim() && part.body?.attachmentId && !part.body.data
    && (part.body.size ?? 0) <= MAX_DETACHED_BODY_BYTES) found.push(part);
  for (const child of part.parts ?? []) detachedBodies(child, found);
  return found;
}

export function parseGmailMessage(raw: GmailMessageRaw): ParsedGmailMessage {
  const headers = new Map<string, string>();
  for (const header of raw.payload?.headers ?? []) {
    if (header.name && header.value !== undefined) {
      headers.set(header.name.toLowerCase(), header.value);
    }
  }

  const state = { text: [] as string[], html: [] as string[], attachments: [] as ParsedGmailAttachment[] };
  collectParts(raw.payload, state);

  const maxStoredChars = 4_000_000;
  const rawHtml = state.html.join('\n').trim();
  const sanitizedHtml = rawHtml ? sanitizeEmailHtml(rawHtml).slice(0, maxStoredChars) : undefined;
  const decodedSnippet = decodeHtmlEntities(raw.snippet ?? '');
  const textBody = (bodyText(state.text.join('\n'), sanitizedHtml) || decodedSnippet).slice(0, maxStoredChars);

  const labelIds = raw.labelIds ?? [];
  const folderInfo = computeFolders(labelIds);
  const from = headers.get('from') ?? '';
  const dateHeader = headers.get('date');
  // Gmail can send an impossible internalDate ("0", or a year like 2626 copied from a broken Date
  // header on imported mail): fall back to the Date header, then to the time it was fetched.
  const internalDate = Number(raw.internalDate);
  const headerDate = dateHeader ? Date.parse(dateHeader) : NaN;
  const parsedDate = isPlausibleMailTime(internalDate) ? internalDate : isPlausibleMailTime(headerDate) ? headerDate : Date.now();

  return {
    gmailMessageId: raw.id,
    threadId: raw.threadId,
    historyId: raw.historyId,
    labelIds,
    ...folderInfo,
    from,
    fromEmail: extractEmailAddress(from),
    to: splitAddresses(headers.get('to')),
    cc: splitAddresses(headers.get('cc')),
    bcc: splitAddresses(headers.get('bcc')),
    subject: decodeHtmlEntities(headers.get('subject') ?? '(No subject)'),
    snippet: decodedSnippet,
    textBody,
    htmlBody: sanitizedHtml,
    messageIdHeader: headers.get('message-id'),
    referencesHeader: headers.get('references'),
    date: parsedDate,
    sizeEstimate: raw.sizeEstimate,
    attachments: state.attachments,
  };
}

/**
 * Read-only Gmail client, adapted from the amailer email module.
 * Finobix only reads financial mail: it requests `gmail.readonly` and nothing
 * else, refuses tokens that carry any write scope, and only issues GET requests
 * to the Gmail API. There is no send, draft, label, modify or delete code.
 */
export const GMAIL_SCOPES = 'openid email https://www.googleapis.com/auth/gmail.readonly';

/** Scopes that would let us change or send mail. A token carrying any of them is refused. */
const WRITE_SCOPES = [
  'https://mail.google.com/',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.insert',
  'https://www.googleapis.com/auth/gmail.labels',
  'https://www.googleapis.com/auth/gmail.settings.basic',
  'https://www.googleapis.com/auth/gmail.settings.sharing',
];

/** True when the granted scopes allow reading Gmail and nothing more. */
export function isReadOnlyGmailGrant(scope: string | undefined): boolean {
  const granted = (scope ?? '').split(/\s+/).filter(Boolean);
  return granted.includes('https://www.googleapis.com/auth/gmail.readonly') && !granted.some((s) => WRITE_SCOPES.includes(s));
}

/** Retries of one Gmail call after rate limits, Google-side errors, timeouts and dropped connections. */
const REQUEST_RETRIES = 5;

function intFromEnv(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(value);
  return value !== undefined && Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Waits from a Retry-After header (seconds or a date), if Gmail sent one. */
function retryAfterMs(res: Response): number | undefined {
  const value = res.headers.get('retry-after');
  if (!value) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 120_000) : undefined;
}

const backoffMs = (attempt: number) => Math.min(32_000, 1000 * 2 ** attempt) * (0.75 + Math.random() * 0.5);

export class GmailService {
  /** Every Gmail call of a mailbox, from any sync, shares its quota here. */
  readonly throttle: GmailThrottle;
  /** Access tokens in memory, and one refresh at a time per mailbox. */
  private readonly tokens = new Map<string, { token: string; expiry: number }>();
  private readonly refreshing = new Map<string, Promise<string>>();

  constructor(
    private readonly accounts: Collection<EmailAccount>,
    private readonly crypto: CryptoService,
    private readonly env: NodeJS.ProcessEnv
  ) {
    this.throttle = new GmailThrottle({
      unitsPerSecond: intFromEnv(env.GMAIL_UNITS_PER_SECOND, 200, 10, 250),
      maxInFlight: intFromEnv(env.GMAIL_MAX_IN_FLIGHT, 16, 1, 50),
    });
  }

  getOAuthConfig(): OAuthClientConfig | undefined {
    if (!this.env.GOOGLE_CLIENT_ID || !this.env.GOOGLE_CLIENT_SECRET) return undefined;
    return {
      clientId: this.env.GOOGLE_CLIENT_ID,
      clientSecret: this.env.GOOGLE_CLIENT_SECRET,
      redirectUri: this.env.GOOGLE_REDIRECT_URI || undefined,
    };
  }

  /** OAuth consent URL. The signed state binds the callback to the Finobix user who started it. */
  buildAuthUrl(userId: string, redirectUri: string, returnTo: string): string {
    const cfg = this.getOAuthConfig();
    if (!cfg) throw new GmailAuthError('Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.');
    const finalRedirect = cfg.redirectUri || redirectUri;
    const state = this.crypto.signState({
      iat: Date.now(),
      nonce: randomUUID(),
      userId,
      redirectUri: finalRedirect,
      returnTo,
    });
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: finalRedirect,
      response_type: 'code',
      scope: GMAIL_SCOPES,
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  async exchangeCode(code: string, redirectUri: string): Promise<{
    credentials: OAuthCredentials;
    email: string;
    displayName?: string;
    picture?: string;
  }> {
    const cfg = this.getOAuthConfig();
    if (!cfg) throw new Error('Google OAuth is not configured');

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!tokenRes.ok) {
      const detail = await tokenRes.text();
      throw new GmailAuthError(`Google OAuth token exchange failed (${tokenRes.status}): ${detail.slice(0, 200)}`);
    }

    const tokenData = await tokenRes.json() as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      token_type?: string;
    };

    const credentials: OAuthCredentials = {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiryDate: Date.now() + ((tokenData.expires_in ?? 3600) * 1000),
      scope: tokenData.scope,
      tokenType: tokenData.token_type,
    };

    const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${credentials.accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    let email = '';
    let displayName: string | undefined;
    let picture: string | undefined;
    if (userRes.ok) {
      const info = await userRes.json() as { email?: string; name?: string; picture?: string };
      email = (info.email ?? '').toLowerCase();
      displayName = info.name;
      picture = info.picture;
    }
    if (!email) {
      const profileRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
        headers: { Authorization: `Bearer ${credentials.accessToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!profileRes.ok) throw new GmailAuthError('Failed to fetch Google account profile');
      const profile = await profileRes.json() as { emailAddress: string };
      email = profile.emailAddress.toLowerCase();
    }

    return { credentials, email, displayName, picture };
  }


  async revokeAccountToken(account: EmailAccount): Promise<void> {
    if (!account.credentials) return;
    try {
      await this.revokeCredentials(this.crypto.decryptJson<OAuthCredentials>(account.credentials));
    } catch {
      // Best-effort revocation; account is still disconnected locally.
    }
  }

  /** Best-effort: tells Google to drop the grant. */
  async revokeCredentials(creds: OAuthCredentials): Promise<void> {
    const token = creds.refreshToken || creds.accessToken;
    if (!token) return;
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(8_000),
    }).catch(() => undefined);
  }


  private async getValidAccessToken(account: EmailAccount, forceRefresh = false, rejected?: string): Promise<string> {
    if (!account.credentials || account.status === 'disconnected') {
      throw new GmailAuthError(`Mailbox ${account.email} is disconnected`);
    }
    const cached = this.tokens.get(account._id);
    if (cached && cached.token !== rejected && (!forceRefresh || rejected) && cached.expiry > Date.now() + 60_000) return cached.token;
    // Many parallel requests may find the token expired at once: one refresh serves them all.
    const pending = this.refreshing.get(account._id);
    if (pending) return pending;
    const run = this.loadOrRefreshToken(account, forceRefresh).finally(() => this.refreshing.delete(account._id));
    this.refreshing.set(account._id, run);
    return run;
  }

  private async loadOrRefreshToken(account: EmailAccount, forceRefresh: boolean): Promise<string> {
    const creds = this.crypto.decryptJson<OAuthCredentials>(account.credentials!);
    if (!forceRefresh && creds.accessToken && creds.expiryDate > Date.now() + 60_000) {
      this.tokens.set(account._id, { token: creds.accessToken, expiry: creds.expiryDate });
      return creds.accessToken;
    }
    this.tokens.delete(account._id);
    if (!creds.refreshToken) {
      await this.accounts.updateOne(
        { _id: account._id },
        { $set: { status: 'error', lastSyncError: 'Missing refresh token; please reconnect Gmail', updatedAt: Date.now() } }
      );
      throw new GmailAuthError('Missing refresh token; please reconnect Gmail');
    }

    const cfg = this.getOAuthConfig();
    if (!cfg) throw new GmailAuthError('Google OAuth client config missing');

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        refresh_token: creds.refreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      const txt = await res.text();
      await this.accounts.updateOne(
        { _id: account._id },
        { $set: { status: 'error', lastSyncError: `Token refresh failed (${res.status})`, updatedAt: Date.now() } }
      );
      throw new GmailAuthError(`Token refresh failed: ${txt.slice(0, 160)}`);
    }

    const refreshed = await res.json() as { access_token: string; expires_in?: number; scope?: string };
    const updated: OAuthCredentials = {
      ...creds,
      accessToken: refreshed.access_token,
      expiryDate: Date.now() + ((refreshed.expires_in ?? 3600) * 1000),
      scope: refreshed.scope ?? creds.scope,
    };
    const encrypted = this.crypto.encryptJson(updated);
    account.credentials = encrypted;
    account.status = 'connected';
    this.tokens.set(account._id, { token: updated.accessToken, expiry: updated.expiryDate });
    await this.accounts.updateOne(
      { _id: account._id },
      { $set: { credentials: encrypted, status: 'connected', updatedAt: Date.now() } }
    );
    return updated.accessToken;
  }


  /**
   * GET-only: this client never changes anything in the mailbox. Each call
   * waits its turn in the mailbox's quota; rate limits pause the whole
   * mailbox, other temporary failures are retried with backoff.
   */
  private async gmailRequest<T>(account: EmailAccount, path: string, units: number = GMAIL_UNITS.message, timeoutMs = 30_000, signal?: AbortSignal): Promise<T> {
    const run = async (bearer: string) => fetch(`https://gmail.googleapis.com/gmail/v1/users/me${path}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${bearer}` },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    });
    const accessToken = async (refresh = false, rejected?: string) => {
      signal?.throwIfAborted();
      const token = this.getValidAccessToken(account, refresh, rejected);
      if (!signal) return token;

      // Refresh is shared by callers. Cancel this request's wait without interrupting the refresh.
      return new Promise<string>((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        void token.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
      });
    };
    for (let attempt = 0; ; attempt++) {
      const release = await this.throttle.acquire(account._id, units, signal);
      let status: number;
      let body: string;
      let wait: number | undefined;
      try {
        let token = await accessToken();
        let res = await run(token);
        if (res.status === 401) {
          await res.body?.cancel().catch(() => undefined);
          token = await accessToken(true, token);
          res = await run(token);
        }
        if (res.ok) return await res.json() as T;
        status = res.status;
        wait = retryAfterMs(res);
        body = await res.text().catch(() => '');
      } catch (error) {
        // A timeout or dropped connection: a GET is safe to repeat.
        signal?.throwIfAborted();
        if (error instanceof GmailAuthError || error instanceof SyntaxError || attempt >= REQUEST_RETRIES) throw error;
        release();
        await delay(backoffMs(attempt), undefined, { signal });
        continue;
      } finally {
        release();
      }
      const rateLimited = status === 429 || (status === 403 && /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|Too many concurrent/i.test(body));
      if ((rateLimited || status >= 500) && attempt < REQUEST_RETRIES) {
        const ms = wait ?? backoffMs(attempt);
        if (rateLimited) this.throttle.penalize(account._id, ms);
        else await delay(ms, undefined, { signal });
        continue;
      }
      throw new GmailApiError(status, body);
    }
  }

  async getProfile(account: EmailAccount): Promise<{ emailAddress: string; historyId: string; messagesTotal?: number }> {
    return this.gmailRequest(account, '/profile', GMAIL_UNITS.profile);
  }

  /** One page (up to 500) of message ids matching a Gmail search, newest first. */
  listMessagePage(account: EmailAccount, query: string | undefined, batch: number, pageToken?: string, signal?: AbortSignal) {
    const params = new URLSearchParams({ maxResults: String(batch), includeSpamTrash: 'false' });
    if (query) params.set('q', query);
    if (pageToken) params.set('pageToken', pageToken);
    return this.gmailRequest<{ messages?: { id: string }[]; nextPageToken?: string; resultSizeEstimate?: number }>(account, `/messages?${params}`, GMAIL_UNITS.list, undefined, signal);
  }

  /**
   * Changes since `startHistoryId`, oldest first (messages added or deleted, labels changed).
   * Gmail answers 404 when the id is too old (about a week); the caller then re-lists instead.
   */
  listHistory(account: EmailAccount, startHistoryId: string, pageToken?: string): Promise<GmailHistoryPage> {
    const params = new URLSearchParams({ startHistoryId, maxResults: '500' });
    for (const type of ['messageAdded', 'messageDeleted', 'labelAdded', 'labelRemoved']) params.append('historyTypes', type);
    if (pageToken) params.set('pageToken', pageToken);
    return this.gmailRequest<GmailHistoryPage>(account, `/history?${params}`, GMAIL_UNITS.history);
  }

  async getMessage(account: EmailAccount, gmailMessageId: string, signal?: AbortSignal): Promise<ParsedGmailMessage> {
    const raw = await this.gmailRequest<GmailMessageRaw>(account, `/messages/${encodeURIComponent(gmailMessageId)}?format=full`, GMAIL_UNITS.message, undefined, signal);
    for (const part of detachedBodies(raw.payload)) {
      const bytes = await this.getAttachmentBytes(account, gmailMessageId, part.body!.attachmentId!, signal);
      part.body = { size: bytes.length, data: bytes.toString('base64url') };
    }
    return parseGmailMessage(raw);
  }

  async *searchRemoteMessageIds(account: EmailAccount, query: string): AsyncGenerator<string> {
    let pageToken: string | undefined;
    do {
      if (!(await this.accounts.findOne({ userId: account.userId, _id: account._id, status: { $ne: 'disconnected' } }, { projection: { _id: 1 } }))) return;
      const page = await this.listMessagePage(account, query, 500, pageToken);
      for (const item of page.messages ?? []) yield item.id;
      if (pageToken && pageToken === page.nextPageToken) throw new Error('Gmail returned a repeated page token');
      pageToken = page.nextPageToken;
    } while (pageToken);
  }

  async getAttachmentBytes(account: EmailAccount, messageId: string, attachmentId: string, signal?: AbortSignal): Promise<Buffer> {
    if (attachmentId.startsWith('inline:')) {
      const raw = await this.gmailRequest<GmailMessageRaw>(account, `/messages/${encodeURIComponent(messageId)}?format=full`, GMAIL_UNITS.message, undefined, signal);
      const partId = attachmentId.slice('inline:'.length);
      const parts = raw.payload ? [raw.payload] : [];
      for (const part of parts) {
        if (part.partId === partId && part.filename) return decodeBase64Url(part.body?.data);
        parts.push(...(part.parts ?? []));
      }
      return Buffer.alloc(0);
    }
    const path = `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`;
    const attachment = await this.gmailRequest<{ data?: string }>(account, path, GMAIL_UNITS.attachment, 60_000, signal);
    return decodeBase64Url(attachment.data);
  }

}
