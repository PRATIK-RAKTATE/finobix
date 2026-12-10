import { Writable } from 'node:stream';
import { createInterface } from 'node:readline/promises';
import { chromium } from 'playwright-core';

function trustedUrl(value) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error('Use an HTTPS Finobix URL, or HTTP on localhost for development.');
  }
  return url;
}

async function main() {
  const [apiUrl, targetEmail, ...extra] = process.argv.slice(2);
  if (!apiUrl || !targetEmail || extra.length || !process.stdin.isTTY) {
    throw new Error('Usage in a terminal: pnpm --filter @finobix/server admin:open-account <api-origin> <target-email>');
  }

  const api = trustedUrl(apiUrl).origin;
  let hideInput = false;
  const output = new Writable({
    write(chunk, encoding, callback) {
      if (hideInput) callback();
      else process.stdout.write(chunk, encoding, callback);
    },
  });
  const terminal = createInterface({ input: process.stdin, output, terminal: true });
  const interrupt = new AbortController();
  const abort = () => interrupt.abort();
  terminal.on('SIGINT', abort);
  process.on('SIGINT', abort);

  async function post(path, { body, token } = {}) {
    const response = await fetch(api + '/v1' + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body && JSON.stringify(body),
    });
    if (response.status === 204) return;
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.detail || payload.title || `Request failed (${response.status}).`);
    return payload.data;
  }

  let adminToken;
  let browser;
  let timeout;
  try {
    const email = (await terminal.question('Admin Finobix email: ', { signal: interrupt.signal })).trim();
    const reason = (await terminal.question(`Reason for opening ${targetEmail}: `, { signal: interrupt.signal })).trim();
    process.stdout.write('Admin Finobix password: ');
    hideInput = true;
    const password = await terminal.question('', { signal: interrupt.signal });
    hideInput = false;
    process.stdout.write('\n');
    const login = await post('/auth/login', { body: { email, password, client: 'other', deviceName: 'Admin account access' } });
    adminToken = login.accessToken;
    const code = (await terminal.question('Authenticator code: ', { signal: interrupt.signal })).trim();
    terminal.close();

    const session = await post('/admin/account-access', { token: adminToken, body: { email: targetEmail, reason, code } });
    const web = trustedUrl(session.webAppUrl);
    browser = await chromium.launch({ channel: 'chrome', headless: false, chromiumSandbox: true, handleSIGINT: false });
    const context = await browser.newContext({
      storageState: {
        cookies: [],
        origins: [{ origin: web.origin, localStorage: [{ name: 'finobix_access_token', value: session.accessToken }] }],
      },
    });
    const page = await context.newPage();
    const closed = new Promise(resolve => {
      if (interrupt.signal.aborted) resolve();
      else interrupt.signal.addEventListener('abort', resolve, { once: true });
      page.once('close', resolve);
      browser.once('disconnected', resolve);
      timeout = setTimeout(resolve, Math.max(0, Date.parse(session.expiresAt) - Date.now()));
    });
    await page.goto(web.href, { waitUntil: 'domcontentloaded' });
    console.log(`Opened ${session.user.email} in a separate Chrome session with read-only access. Close its tab when finished.`);
    await closed;
  } finally {
    terminal.close();
    if (hideInput) process.stdout.write('\n');
    process.removeListener('SIGINT', abort);
    clearTimeout(timeout);
    try {
      if (adminToken) await post('/auth/logout', { token: adminToken });
    } finally {
      await browser?.close();
    }
  }
}

main().catch(error => {
  // Browser launch and navigation errors can include internal details. Show the first line only.
  console.error(error.message.split('\n')[0]);
  process.exitCode = 1;
});
